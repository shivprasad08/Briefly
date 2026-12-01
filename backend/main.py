import asyncio
import hashlib
import logging
import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).parent))

from fastapi import BackgroundTasks, FastAPI, Depends, UploadFile, File, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select
from sqlalchemy import delete, func, update
from models import (
    User,
    Session as DBSession,
    Document,
    Chunk,
    ChatMessage,
    RefreshToken,
    Conversation,
    ConversationMessage,
    ConversationMessageRole,
    PasswordResetToken,
)
from database import async_session, check_db, init_db, get_session, close_db, require_postgres
import embeddings
import reranker
from config import ALLOWED_ORIGINS, INDEX_SYNC_TIMEOUT, RERANKER, STORAGE_BACKEND
from embeddings import EmbeddingUnavailableError
from file_storage import LocalStorage, SupabaseStorage, get_storage
import service
from service import UnreadablePDFError
from service import (
    chat_with_documents,
    ingest_pdf,
    new_document_file_path,
    resolve_document_path,
    safe_filename,
)
from auth import (
    verify_password, get_password_hash, create_access_token, verify_token,
    create_refresh_token, hash_refresh_token, verify_refresh_token
)
from jose import ExpiredSignatureError, JWTError
from pydantic import BaseModel, EmailStr
from datetime import datetime, timezone, timedelta
from uuid import UUID
from google.oauth2 import id_token
from google.auth.transport import requests as google_requests


# Lifespan startup
logger = logging.getLogger("briefly.api")

# Briefly's own INFO logs (LLM token usage per call, retrieval timings) next to
# uvicorn's. Third-party request logs stay at WARNING.
if not logging.getLogger().handlers:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(name)s: %(message)s")
for _noisy in ("httpx", "httpcore", "groq", "urllib3", "huggingface_hub"):
    logging.getLogger(_noisy).setLevel(logging.WARNING)


def llm_busy_response(exc: "service.LLMBusyError") -> JSONResponse:
    """HTTP 429 with a readable message and the wait, in the body and the header."""
    return JSONResponse(
        status_code=429,
        content={"detail": service.busy_message(exc.retry_after), "retry_after": exc.retry_after},
        headers={"Retry-After": str(exc.retry_after)},
    )

UPLOAD_FAILED_MESSAGE = "Couldn't process this PDF. Please try again or use another file."
CHAT_FAILED_MESSAGE = "Something went wrong answering this question."


async def discard_failed_upload(session: AsyncSession, document_id: int, file_path: str) -> None:
    """Remove every trace of a failed upload: chunks, Document row and stored file.

    The session may be in a failed transaction (e.g. a DB error during flush), so
    roll back first. Cleanup problems are logged, never raised over the real error.
    """
    try:
        await session.rollback()
        await session.execute(delete(Chunk).where(Chunk.document_id == document_id))
        await session.execute(delete(Document).where(Document.id == document_id))
        await session.commit()
    except Exception:
        logger.exception("Could not delete rows for failed upload %s", document_id)
        await session.rollback()
    finally:
        try:
            await get_storage().delete([file_path])
        except Exception:
            logger.exception("Could not delete file for failed upload %s", document_id)


# An upload still "indexing" this long after it was created lost its background task
# (the server restarted or redeployed mid-upload). Younger ones are left alone: during a
# deploy the previous instance may still be finishing them.
STALE_INDEXING_AFTER = timedelta(minutes=10)
STALE_SWEEP_INTERVAL = 300  # seconds between checks while the server runs


async def discard_stale_uploads(now: datetime | None = None) -> list[int]:
    """Treat stale "indexing" uploads as failed: remove their chunks, row and stored
    file exactly like a failed background upload (discard_failed_upload), so the UI
    never shows "Indexing…" forever. Uploads this process is indexing are skipped.
    Returns the ids removed; problems are logged, never raised."""
    cutoff = (now or datetime.utcnow()) - STALE_INDEXING_AFTER
    removed: list[int] = []
    try:
        async with async_session() as session:
            rows = (
                await session.execute(
                    select(Document.id, Document.file_path).where(
                        (Document.status == "indexing") & (Document.upload_timestamp < cutoff)
                    )
                )
            ).all()
            for document_id, file_path in rows:
                if document_id in _indexing_documents:
                    continue
                logger.warning(
                    "Upload %s was still indexing after %s (interrupted by a restart); marking it failed",
                    document_id,
                    STALE_INDEXING_AFTER,
                )
                await discard_failed_upload(session, document_id, file_path)
                removed.append(document_id)
    except Exception:
        logger.exception("Could not check for interrupted uploads")
    return removed


async def sweep_stale_uploads_periodically() -> None:
    """Catch uploads that were too young to judge at startup once they go stale."""
    while True:
        await asyncio.sleep(STALE_SWEEP_INTERVAL)
        await discard_stale_uploads()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize database on startup."""
    try:
        print("[*] FastAPI startup...")
        require_postgres()
        await init_db()  # migrate_db.run_migration: idempotent, enables pgvector
        storage = get_storage()
        if isinstance(storage, SupabaseStorage):
            if await storage.ensure_bucket():
                print(f"[OK] Created private storage bucket {storage.bucket!r}")
        await discard_stale_uploads()
        sweeper = asyncio.create_task(sweep_stale_uploads_periodically())
        # Models load on first use (upload or question), not here: startup stays
        # fast and small, and /health never loads them.
        print(f"[OK] Startup complete (storage: {storage.name}), server ready!")
    except Exception as e:
        print(f"[!] Startup failed: {e}")
        raise
    yield
    print("[*] FastAPI shutdown...")
    sweeper.cancel()
    # Let background indexing finish its current step rather than stop mid-write.
    if _indexing_tasks:
        await asyncio.wait(set(_indexing_tasks), timeout=10)
    await get_storage().aclose()
    await close_db()


app = FastAPI(
    title="Briefly",
    description=(
        "Briefly is a RAG document assistant: upload PDFs to a notebook, ask questions, "
        "and get answers with [n] citations that point to the source page."
    ),
    version="0.2.0",
    lifespan=lifespan,
)

# CORS: the browser origins in ALLOWED_ORIGINS (comma-separated). Auth uses bearer
# tokens, not cookies; credentials are allowed only with explicit origins, never "*".
_any_origin = "*" in ALLOWED_ORIGINS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"] if _any_origin else ALLOWED_ORIGINS,
    allow_credentials=not _any_origin,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Security
security = HTTPBearer()


async def get_current_user(credentials: HTTPAuthorizationCredentials = Depends(security), session: AsyncSession = Depends(get_session)) -> User:
    """Dependency to get current authenticated user from JWT token."""
    token = credentials.credentials
    try:
        payload = verify_token(token)
    except ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token has expired",
            headers={"WWW-Authenticate": "Bearer"},
        )
    except JWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    
    email: str = payload.get("email")
    
    # Fetch user from database
    query = select(User).where(User.email == email)
    result = await session.execute(query)
    user = result.scalar_one_or_none()
    
    if user is None or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found or inactive",
        )
    
    return user


# Request/Response models
class SignupRequest(BaseModel):
    email: str
    password: str


class LoginRequest(BaseModel):
    email: str
    password: str

class RefreshRequest(BaseModel):
    refresh_token: str

class GoogleAuthRequest(BaseModel):
    id_token: str


class PasswordResetRequest(BaseModel):
    email: str


class PasswordResetConfirm(BaseModel):
    token: str
    new_password: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    refresh_token: str
    user_id: int
    email: str


class PasswordResetResponse(BaseModel):
    message: str
    reset_token: str | None = None


class UserResponse(BaseModel):
    id: int
    email: str
    created_at: datetime

    class Config:
        from_attributes = True


class SessionCreate(BaseModel):
    name: str


class SessionResponse(BaseModel):
    id: int
    name: str
    current_summary: str | None
    created_at: datetime
    # Latest activity: creation, an upload, or a chat message.
    updated_at: datetime
    document_count: int = 0
    last_question: str | None = None
    # A document's summary couldn't be written yet (LLM busy); it fills in later.
    summary_pending: bool = False


class ChatRequest(BaseModel):
    query: str
    conversation_id: str | None = None


class Citation(BaseModel):
    n: int
    document_id: int
    filename: str
    page: int | None
    chunk_id: int
    quote: str


class ChatResponse(BaseModel):
    response: str
    conversation_id: str
    citations: list[Citation] = []


class UploadResponse(BaseModel):
    document_id: int
    filename: str
    page_count: int | None
    status: str
    summary_updated: bool
    summary_pending: bool = False


class DocumentResponse(BaseModel):
    id: int
    filename: str
    page_count: int | None = None
    upload_timestamp: datetime
    # "indexing" while a long upload is embedded in the background, then "ready".
    status: str = "ready"

    class Config:
        from_attributes = True


class MessageResponse(BaseModel):
    id: int
    role: str
    content: str
    timestamp: datetime
    # Legacy session messages never carry citations; kept for a uniform shape.
    citations: list[Citation] | None = None

    class Config:
        from_attributes = True


class ConversationCreate(BaseModel):
    title: str | None = None


class ConversationResponse(BaseModel):
    id: str
    title: str | None
    created_at: datetime
    updated_at: datetime


class ConversationMessageCreate(BaseModel):
    role: ConversationMessageRole
    content: str
    sources: list[dict] | None = None
    citations: list[Citation] | None = None


class ConversationMessageResponse(BaseModel):
    id: str
    conversation_id: str
    role: ConversationMessageRole
    content: str
    sources: list[dict] | None
    citations: list[Citation] | None = None
    created_at: datetime


class ConversationDetailResponse(ConversationResponse):
    messages: list[ConversationMessageResponse]


def conversation_response(conversation: Conversation) -> ConversationResponse:
    return ConversationResponse(
        id=str(conversation.id),
        title=conversation.title,
        created_at=conversation.created_at,
        updated_at=conversation.updated_at,
    )


async def get_owned_conversation(
    conversation_id: str,
    current_user: User,
    session: AsyncSession,
) -> Conversation:
    """Load a conversation and distinguish missing resources from ownership failures."""
    try:
        conversation_uuid = UUID(conversation_id)
    except ValueError:
        raise HTTPException(status_code=404, detail="Conversation not found")

    result = await session.execute(
        select(Conversation).where(Conversation.id == conversation_uuid)
    )
    conversation = result.scalar_one_or_none()
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    if conversation.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Conversation access denied")
    return conversation


def message_response(message: ConversationMessage) -> dict:
    return {
        "id": str(message.id),
        "conversation_id": str(message.conversation_id),
        "role": message.role,
        "content": message.content,
        "sources": message.sources,
        "citations": message.citations,
        "created_at": message.created_at,
    }


async def session_responses(db: AsyncSession, sessions: list[DBSession]) -> list[SessionResponse]:
    """Attach document counts, the latest question and last activity to sessions."""
    ids = [s.id for s in sessions]
    if not ids:
        return []
    doc_stats = {
        sid: (count, latest)
        for sid, count, latest in (
            await db.execute(
                select(Document.session_id, func.count(Document.id), func.max(Document.upload_timestamp))
                .where(Document.session_id.in_(ids))
                .group_by(Document.session_id)
            )
        ).all()
    }
    chat_activity = dict(
        (
            await db.execute(
                select(Conversation.session_id, func.max(Conversation.updated_at))
                .where(Conversation.session_id.in_(ids))
                .group_by(Conversation.session_id)
            )
        ).all()
    )
    last_questions: dict[int, str] = {}
    rows = await db.execute(
        select(Conversation.session_id, ConversationMessage.content)
        .join(ConversationMessage, ConversationMessage.conversation_id == Conversation.id)
        .where(
            Conversation.session_id.in_(ids)
            & (ConversationMessage.role == ConversationMessageRole.USER)
        )
        .order_by(ConversationMessage.created_at.desc())
    )
    for sid, content in rows.all():
        last_questions.setdefault(sid, content)

    pending_ids = set(
        (
            await db.execute(
                select(Document.session_id)
                .where(Document.session_id.in_(ids) & (Document.summary_pending == True))  # noqa: E712
                .distinct()
            )
        ).scalars().all()
    )

    responses = []
    for s in sessions:
        count, latest_upload = doc_stats.get(s.id, (0, None))
        activity = [t for t in (s.created_at, latest_upload, chat_activity.get(s.id)) if t is not None]
        responses.append(
            SessionResponse(
                id=s.id,
                name=s.name,
                current_summary=s.current_summary,
                created_at=s.created_at,
                updated_at=max(activity),
                document_count=count,
                last_question=last_questions.get(s.id),
                summary_pending=s.id in pending_ids,
            )
        )
    return responses


async def get_owned_session(db: AsyncSession, session_id: int, user: User) -> DBSession:
    result = await db.execute(
        select(DBSession).where((DBSession.id == session_id) & (DBSession.user_id == user.id))
    )
    db_session = result.scalar_one_or_none()
    if db_session is None:
        raise HTTPException(status_code=404, detail="Session not found")
    return db_session


def conversation_title(content: str) -> str:
    words = content.split()
    title = " ".join(words[:6]).strip()
    return title[:80] or "New conversation"


from fastapi import Request

# Basic Rate Limiting for Auth
auth_rate_limits = {}

def rate_limit(request: Request):
    """Simple in-memory rate limiter for auth endpoints (max 5 requests per minute per IP)."""
    ip = request.client.host
    now = datetime.now()
    if ip not in auth_rate_limits:
        auth_rate_limits[ip] = []
        
    # Clean up old requests (older than 1 minute)
    auth_rate_limits[ip] = [t for t in auth_rate_limits[ip] if now - t < timedelta(minutes=1)]
    
    if len(auth_rate_limits[ip]) >= 5:
        raise HTTPException(status_code=429, detail="Too many requests. Please try again later.")
        
    auth_rate_limits[ip].append(now)

# Routes
@app.get("/health")
async def health_check():
    """Liveness plus a database round trip (SELECT 1). Cheap: never loads the models.

    200 when the database answers, 503 when it doesn't. The keep-alive workflow calls
    it so the database sees activity.
    """
    database_ok = await check_db()
    body = {
        "status": "ok" if database_ok else "degraded",
        "database": "ok" if database_ok else "unreachable",
        "storage": STORAGE_BACKEND,
        "models": {
            "embedding": "loaded" if embeddings.is_loaded() else "not loaded",
            "reranker": "disabled"
            if RERANKER == "none"
            else ("loaded" if reranker.is_loaded() else "not loaded"),
        },
    }
    return JSONResponse(body, status_code=200 if database_ok else 503)


@app.post("/auth/signup", response_model=TokenResponse, dependencies=[Depends(rate_limit)])
async def signup(
    request: SignupRequest,
    session: AsyncSession = Depends(get_session),
):
    """Register a new user."""
    # Validate password length
    if len(request.password) < 8:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Password must be at least 8 characters long"
        )
        
    # Check if user already exists
    query = select(User).where(User.email == request.email)
    result = await session.execute(query)
    existing_user = result.scalar_one_or_none()
    
    if existing_user:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email already registered"
        )
    
    # Create new user
    hashed_password = get_password_hash(request.password)
    user = User(email=request.email, hashed_password=hashed_password, oauth_provider="local")
    session.add(user)
    await session.commit()
    await session.refresh(user)
    
    # Generate tokens
    access_token = create_access_token(data={"sub": user.email})
    refresh_token = create_refresh_token()
    
    # Store refresh token
    expires_at = datetime.utcnow() + timedelta(days=7)
    db_refresh_token = RefreshToken(
        user_id=user.id,
        token_hash=hash_refresh_token(refresh_token),
        expires_at=expires_at
    )
    session.add(db_refresh_token)
    await session.commit()
    
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "refresh_token": refresh_token,
        "user_id": user.id,
        "email": user.email,
    }


@app.post("/auth/login", response_model=TokenResponse, dependencies=[Depends(rate_limit)])
async def login(
    request: LoginRequest,
    session: AsyncSession = Depends(get_session),
):
    """Login user and get access and refresh tokens."""
    # Find user
    query = select(User).where(User.email == request.email)
    result = await session.execute(query)
    user = result.scalar_one_or_none()
    
    if not user or not verify_password(request.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password"
        )
    
    # Generate tokens
    access_token = create_access_token(data={"sub": user.email})
    refresh_token = create_refresh_token()
    
    # Store refresh token
    expires_at = datetime.utcnow() + timedelta(days=7)
    db_refresh_token = RefreshToken(
        user_id=user.id,
        token_hash=hash_refresh_token(refresh_token),
        expires_at=expires_at
    )
    session.add(db_refresh_token)
    await session.commit()
    
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "refresh_token": refresh_token,
        "user_id": user.id,
        "email": user.email,
    }


@app.post("/auth/password-reset/request", response_model=PasswordResetResponse, dependencies=[Depends(rate_limit)])
async def request_password_reset(
    request: PasswordResetRequest,
    session: AsyncSession = Depends(get_session),
):
    """Create a local password reset token without revealing whether an email exists."""
    result = await session.execute(select(User).where(User.email == request.email))
    user = result.scalar_one_or_none()
    response = {
        "message": "If an account exists for that email, a reset token has been created.",
        "reset_token": None,
    }
    if user is None or user.oauth_provider != "local":
        return response

    await session.execute(
        update(PasswordResetToken)
        .where(
            (PasswordResetToken.user_id == user.id)
            & (PasswordResetToken.used == False)
        )
        .values(used=True)
    )
    raw_token = secrets.token_urlsafe(32)
    session.add(
        PasswordResetToken(
            user_id=user.id,
            token_hash=hashlib.sha256(raw_token.encode()).hexdigest(),
            expires_at=datetime.utcnow() + timedelta(minutes=30),
        )
    )
    await session.commit()
    response["reset_token"] = raw_token
    return response


@app.post("/auth/password-reset/confirm")
async def confirm_password_reset(
    request: PasswordResetConfirm,
    session: AsyncSession = Depends(get_session),
):
    """Set a new password using a valid, unused reset token."""
    if len(request.new_password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters long")

    token_hash = hashlib.sha256(request.token.encode()).hexdigest()
    result = await session.execute(
        select(PasswordResetToken).where(
            PasswordResetToken.token_hash == token_hash
        )
    )
    reset_token = result.scalar_one_or_none()
    if (
        reset_token is None
        or reset_token.used
        or reset_token.expires_at < datetime.utcnow()
    ):
        raise HTTPException(status_code=400, detail="Invalid or expired reset token")

    user_result = await session.execute(select(User).where(User.id == reset_token.user_id))
    user = user_result.scalar_one_or_none()
    if user is None or user.oauth_provider != "local":
        raise HTTPException(status_code=400, detail="Invalid or expired reset token")

    user.hashed_password = get_password_hash(request.new_password)
    reset_token.used = True
    await session.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user.id)
        .values(revoked=True)
    )
    session.add(user)
    session.add(reset_token)
    await session.commit()
    return {"message": "Password reset successfully"}


@app.post("/auth/refresh", response_model=TokenResponse)
async def refresh_token_route(
    request: RefreshRequest,
    session: AsyncSession = Depends(get_session),
):
    """Refresh access token and rotate refresh token."""
    # Hash the provided token to look it up
    hashed = hash_refresh_token(request.refresh_token)
    
    query = select(RefreshToken).where(RefreshToken.token_hash == hashed)
    result = await session.execute(query)
    db_token = result.scalar_one_or_none()
    
    if not db_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid refresh token")
    if db_token.revoked:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token has been revoked")
    if db_token.expires_at < datetime.utcnow():
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token expired")
        
    # Get user
    query_user = select(User).where(User.id == db_token.user_id)
    result_user = await session.execute(query_user)
    user = result_user.scalar_one_or_none()
    
    if not user or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found or inactive")
        
    # Revoke old token
    db_token.revoked = True
    session.add(db_token)
    
    # Issue new tokens
    new_access = create_access_token(data={"sub": user.email})
    new_refresh = create_refresh_token()
    
    expires_at = datetime.utcnow() + timedelta(days=7)
    new_db_token = RefreshToken(
        user_id=user.id,
        token_hash=hash_refresh_token(new_refresh),
        expires_at=expires_at
    )
    session.add(new_db_token)
    await session.commit()
    
    return {
        "access_token": new_access,
        "token_type": "bearer",
        "refresh_token": new_refresh,
        "user_id": user.id,
        "email": user.email,
    }


@app.post("/auth/logout")
async def logout(
    request: RefreshRequest,
    session: AsyncSession = Depends(get_session),
):
    """Logout user by revoking refresh token."""
    hashed = hash_refresh_token(request.refresh_token)
    query = select(RefreshToken).where(RefreshToken.token_hash == hashed)
    result = await session.execute(query)
    db_token = result.scalar_one_or_none()
    
    if db_token and not db_token.revoked:
        db_token.revoked = True
        session.add(db_token)
        await session.commit()
        
    return {"status": "logged out"}


@app.post("/auth/google", response_model=TokenResponse)
async def google_auth(
    request: GoogleAuthRequest,
    session: AsyncSession = Depends(get_session),
):
    """Authenticate with Google ID token."""
    client_id = os.getenv("GOOGLE_CLIENT_ID")
    if not client_id:
        raise HTTPException(status_code=500, detail="Google Auth not configured")
        
    try:
        idinfo = id_token.verify_oauth2_token(
            request.id_token, google_requests.Request(), client_id
        )
        email = idinfo.get("email")
        if not email:
            raise ValueError("No email in token")
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=f"Invalid Google token: {e}")
        
    # Find user or create
    query = select(User).where(User.email == email)
    result = await session.execute(query)
    user = result.scalar_one_or_none()
    
    if not user:
        # Create new google user
        user = User(email=email, oauth_provider="google")
        session.add(user)
        await session.commit()
        await session.refresh(user)
        
    # Issue tokens
    access_token = create_access_token(data={"sub": user.email})
    refresh_token = create_refresh_token()
    
    expires_at = datetime.utcnow() + timedelta(days=7)
    db_refresh_token = RefreshToken(
        user_id=user.id,
        token_hash=hash_refresh_token(refresh_token),
        expires_at=expires_at
    )
    session.add(db_refresh_token)
    await session.commit()
    
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "refresh_token": refresh_token,
        "user_id": user.id,
        "email": user.email,
    }

@app.get("/auth/me", response_model=UserResponse)
async def get_current_user_info(current_user: User = Depends(get_current_user)):
    """Get current user information."""
    return current_user


@app.post("/conversations", response_model=ConversationResponse)
async def create_conversation(
    request: ConversationCreate,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    conversation = Conversation(user_id=current_user.id, title=request.title)
    session.add(conversation)
    await session.commit()
    await session.refresh(conversation)
    return conversation_response(conversation)


@app.get("/conversations", response_model=list[ConversationResponse])
async def list_conversations(
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    result = await session.execute(
        select(Conversation)
        .where(Conversation.user_id == current_user.id)
        .order_by(Conversation.updated_at.desc())
    )
    return [conversation_response(item) for item in result.scalars().all()]


@app.get("/conversations/{conversation_id}", response_model=ConversationDetailResponse)
async def get_conversation(
    conversation_id: str,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    conversation = await get_owned_conversation(conversation_id, current_user, session)
    messages_result = await session.execute(
        select(ConversationMessage)
        .where(ConversationMessage.conversation_id == conversation.id)
        .order_by(ConversationMessage.created_at.asc(), ConversationMessage.id.asc())
    )
    return {
        "id": str(conversation.id),
        "title": conversation.title,
        "created_at": conversation.created_at,
        "updated_at": conversation.updated_at,
        "messages": [message_response(message) for message in messages_result.scalars().all()],
    }


@app.patch("/conversations/{conversation_id}", response_model=ConversationResponse)
async def rename_conversation(
    conversation_id: str,
    request: ConversationCreate,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    conversation = await get_owned_conversation(conversation_id, current_user, session)
    conversation.title = request.title.strip() if request.title else None
    conversation.updated_at = datetime.utcnow()
    await session.commit()
    await session.refresh(conversation)
    return conversation_response(conversation)


@app.post("/conversations/{conversation_id}/messages", response_model=ConversationMessageResponse)
async def append_conversation_message(
    conversation_id: str,
    request: ConversationMessageCreate,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    conversation = await get_owned_conversation(conversation_id, current_user, session)
    message = ConversationMessage(
        conversation_id=conversation.id,
        role=request.role,
        content=request.content,
        sources=request.sources,
        citations=[c.model_dump() for c in request.citations] if request.citations is not None else None,
    )
    session.add(message)
    if conversation.title is None and request.role == ConversationMessageRole.USER:
        conversation.title = conversation_title(request.content)
    conversation.updated_at = datetime.utcnow()
    await session.commit()
    await session.refresh(message)
    return message_response(message)


@app.delete("/conversations/{conversation_id}")
async def delete_conversation(
    conversation_id: str,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    conversation = await get_owned_conversation(conversation_id, current_user, session)
    await session.delete(conversation)
    await session.commit()
    return {"status": "deleted"}


@app.post("/sessions", response_model=SessionResponse)
async def create_session(
    request: SessionCreate,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Create a new session."""
    db_session = DBSession(name=request.name, user_id=current_user.id)
    session.add(db_session)
    await session.commit()
    await session.refresh(db_session)
    return (await session_responses(session, [db_session]))[0]


@app.get("/sessions", response_model=list[SessionResponse])
async def list_sessions(
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session)
):
    """Get all sessions for current user."""
    query = select(DBSession).where(DBSession.user_id == current_user.id)
    result = await session.execute(query)
    responses = await session_responses(session, list(result.scalars().all()))
    return sorted(responses, key=lambda r: r.updated_at, reverse=True)


@app.get("/sessions/{session_id}", response_model=SessionResponse)
async def get_session_detail(
    session_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Get a specific session."""
    db_session = await get_owned_session(session, session_id, current_user)
    return (await session_responses(session, [db_session]))[0]


@app.patch("/sessions/{session_id}", response_model=SessionResponse)
async def update_session(
    session_id: int,
    request: SessionCreate,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Update a session's name."""
    query = select(DBSession).where(
        (DBSession.id == session_id) & (DBSession.user_id == current_user.id)
    )
    result = await session.execute(query)
    db_session = result.scalar_one_or_none()
    
    if not db_session:
        raise HTTPException(status_code=404, detail="Session not found")
    
    db_session.name = request.name
    await session.commit()
    await session.refresh(db_session)
    return (await session_responses(session, [db_session]))[0]


@app.delete("/sessions/{session_id}")
async def delete_session(
    session_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Delete a session."""
    query = select(DBSession).where(
        (DBSession.id == session_id) & (DBSession.user_id == current_user.id)
    )
    result = await session.execute(query)
    db_session = result.scalar_one_or_none()
    
    if not db_session:
        raise HTTPException(status_code=404, detail="Session not found")
    
    documents = (
        await session.execute(select(Document).where(Document.session_id == session_id))
    ).scalars().all()
    await session.delete(db_session)
    await session.commit()
    # Stored PDFs live under {session_id}/; legacy local files are removed one by one.
    await service.delete_session_files(session_id)
    for document in documents:
        if service.stored_path(document) is None:
            await service.delete_document_file(document)
    return {"status": "deleted"}


@app.get("/sessions/{session_id}/conversations", response_model=list[ConversationResponse])
async def list_session_conversations(
    session_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Chats that belong to this notebook, most recent first."""
    await get_owned_session(session, session_id, current_user)
    result = await session.execute(
        select(Conversation)
        .where(
            (Conversation.session_id == session_id)
            & (Conversation.user_id == current_user.id)
        )
        .order_by(Conversation.updated_at.desc())
    )
    return [conversation_response(c) for c in result.scalars().all()]


# Background indexing tasks (strong references, so they aren't garbage collected).
_indexing_tasks: set[asyncio.Task] = set()
# Documents this process is indexing right now (never treated as stale).
_indexing_documents: set[int] = set()


async def index_upload(session_id: int, document_id: int, file_path: str, content: bytes) -> bool:
    """Chunks, embeddings and the notebook summary for a stored upload, in its own DB
    session so it can outlive the request. On failure the upload is removed and the
    error re-raised. Returns True when the notebook summary was updated."""
    _indexing_documents.add(document_id)
    try:
        async with async_session() as db:
            try:
                return await ingest_pdf(session_id, content, db, document_id)
            except BaseException:
                await discard_failed_upload(db, document_id, file_path)
                raise
    finally:
        _indexing_documents.discard(document_id)


def _log_background_result(task: asyncio.Task) -> None:
    _indexing_tasks.discard(task)
    if task.cancelled():
        return
    exc = task.exception()
    if exc is not None:
        logger.error("Indexing failed: %s: %s", type(exc).__name__, exc)


@app.post(
    "/sessions/{session_id}/upload",
    response_model=UploadResponse,
    responses={202: {"model": UploadResponse, "description": "Stored; indexing continues in the background."}},
)
async def upload_document(
    session_id: int,
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Upload a PDF to a session.

    200: indexed (searchable) within INDEX_SYNC_TIMEOUT seconds.
    202: stored and still indexing in the background. The document is listed with
         status "indexing" and becomes "ready", or disappears if indexing fails.
    """
    await get_owned_session(session, session_id, current_user)

    # Validate file type
    if not file.filename.endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files are allowed")

    # The original filename is display-only; the file is stored under a unique
    # {session_id}/{document_id}_{uuid}.pdf path.
    filename = safe_filename(file.filename)
    content = await file.read()

    document = Document(session_id=session_id, filename=filename, status="indexing")
    session.add(document)
    await session.flush()
    document_id = document.id
    document.file_path = new_document_file_path(session_id, document_id)
    file_path = document.file_path
    try:
        await get_storage().put(file_path, content)
        await session.commit()
    except Exception:
        await session.rollback()
        try:
            await get_storage().delete([file_path])
        except Exception:
            logger.exception("Could not delete file for failed upload %s", document_id)
        logger.exception("Storing upload %s failed", document_id)
        raise HTTPException(status_code=500, detail=UPLOAD_FAILED_MESSAGE)

    # Ingest PDF (chunks + embeddings, then summary), answering within the time budget.
    task = asyncio.create_task(index_upload(session_id, document_id, file_path, content))
    _indexing_tasks.add(task)
    task.add_done_callback(_log_background_result)
    done, _ = await asyncio.wait({task}, timeout=INDEX_SYNC_TIMEOUT)

    if task not in done:
        logger.info(
            "Upload %s still indexing after %.0fs; continuing in the background",
            document_id,
            INDEX_SYNC_TIMEOUT,
        )
        return JSONResponse(
            status_code=202,
            content=UploadResponse(
                document_id=document_id,
                filename=filename,
                page_count=None,
                status="indexing",
                summary_updated=False,
                summary_pending=False,
            ).model_dump(),
        )

    exc = task.exception()
    if exc is not None:
        if isinstance(exc, EmbeddingUnavailableError):
            logger.warning("Upload failed for document %s: %s", document_id, exc)
            raise HTTPException(status_code=503, detail=str(exc))
        if isinstance(exc, UnreadablePDFError):
            raise HTTPException(status_code=400, detail=str(exc))
        # Never echo exception text: DB errors include SQL, document text and vectors.
        logger.error("Upload failed for document %s", document_id, exc_info=exc)
        raise HTTPException(status_code=500, detail=UPLOAD_FAILED_MESSAGE)

    summary_updated = task.result()
    page_count = (
        await session.execute(select(Document.page_count).where(Document.id == document_id))
    ).scalar_one_or_none()
    return UploadResponse(
        document_id=document_id,
        filename=filename,
        page_count=page_count,
        status="uploaded",
        summary_updated=summary_updated,
        summary_pending=not summary_updated,
    )


@app.get("/sessions/{session_id}/documents", response_model=list[DocumentResponse])
async def get_documents(
    session_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Get all documents for a session."""
    # Verify session belongs to user
    query = select(DBSession).where(
        (DBSession.id == session_id) & (DBSession.user_id == current_user.id)
    )
    result = await session.execute(query)
    db_session = result.scalar_one_or_none()
    
    if not db_session:
        raise HTTPException(status_code=404, detail="Session not found")
    
    doc_query = select(Document).where(Document.session_id == session_id).order_by(Document.upload_timestamp.desc())
    doc_result = await session.execute(doc_query)
    documents = doc_result.scalars().all()
    return documents


@app.delete("/sessions/{session_id}/documents/{document_id}")
async def delete_document(
    session_id: int,
    document_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Remove a source: its chunks, its row and its stored PDF."""
    await get_owned_session(session, session_id, current_user)
    document = (
        await session.execute(
            select(Document).where(
                (Document.id == document_id) & (Document.session_id == session_id)
            )
        )
    ).scalar_one_or_none()
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")
    await session.execute(delete(Chunk).where(Chunk.document_id == document_id))
    await session.delete(document)
    await session.commit()
    await service.delete_document_file(document)
    return {"status": "deleted"}


def inline_disposition(filename: str) -> str:
    """Content-Disposition for an inline PDF, as FileResponse writes it (RFC 5987 for non-ASCII)."""
    from urllib.parse import quote

    quoted = quote(filename)
    if quoted != filename:
        return f"inline; filename*=utf-8''{quoted}"
    return f'inline; filename="{filename}"'


@app.get(
    "/sessions/{session_id}/documents/{document_id}/file",
    response_class=FileResponse,
    responses={
        200: {
            "description": "The stored PDF (served inline).",
            "content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}},
        },
        404: {"description": "No such document in one of your sessions."},
    },
)
async def get_document_file(
    session_id: int,
    document_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Stream a document's PDF. 404 unless the session belongs to the current user."""
    result = await session.execute(
        select(Document)
        .join(DBSession, Document.session_id == DBSession.id)
        .where(
            (Document.id == document_id)
            & (Document.session_id == session_id)
            & (DBSession.user_id == current_user.id)
        )
    )
    document = result.scalar_one_or_none()
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")

    storage = get_storage()
    if isinstance(storage, LocalStorage):
        path = resolve_document_path(document)  # also finds legacy local files
        if path is None:
            raise HTTPException(status_code=404, detail="Document file not found")
        return FileResponse(
            path,
            media_type="application/pdf",
            filename=document.filename,
            content_disposition_type="inline",
        )

    path = service.stored_path(document)
    stored = await storage.open(path) if path else None
    if stored is None:
        raise HTTPException(status_code=404, detail="Document file not found")

    async def body():
        try:
            async for chunk in stored.chunks:
                yield chunk
        finally:
            await stored.close()

    headers = {"Content-Disposition": inline_disposition(document.filename)}
    if stored.size is not None:
        headers["Content-Length"] = str(stored.size)
    return StreamingResponse(body(), media_type="application/pdf", headers=headers)


@app.post("/sessions/{session_id}/chat", response_model=ChatResponse)
async def chat(
    session_id: int,
    request: ChatRequest,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Chat with documents in a session."""
    logger.info("Chat request for session %s", session_id)
    
    # Validate session exists and belongs to user
    query = select(DBSession).where(
        (DBSession.id == session_id) & (DBSession.user_id == current_user.id)
    )
    result = await session.execute(query)
    db_session = result.scalar_one_or_none()
    
    if not db_session:
        raise HTTPException(status_code=404, detail="Session not found")
    
    try:
        conversation_uuid = None
        if request.conversation_id:
            conversation = await get_owned_conversation(
                request.conversation_id, current_user, session
            )
            if conversation.session_id not in (None, session_id):
                raise HTTPException(status_code=404, detail="Conversation not found")
            conversation_uuid = conversation.id
        response, conversation_id, citations = await chat_with_documents(
            session_id,
            request.query,
            session,
            current_user.id,
            conversation_uuid,
        )
        # The LLM just answered: a good moment to fill a summary that was rate limited.
        if await service.summary_is_pending(session, session_id):
            background_tasks.add_task(service.fill_pending_summary, session_id)
        return {
            "response": response,
            "conversation_id": str(conversation_id),
            "citations": citations,
        }
    except HTTPException:
        raise
    except service.LLMBusyError as e:
        # Nothing is saved: the question can be asked again once the limit resets.
        await session.rollback()
        logger.warning("Chat for session %s rate limited: retry after %ss", session_id, e.retry_after)
        return llm_busy_response(e)
    except EmbeddingUnavailableError as e:
        await session.rollback()
        logger.warning("Chat failed for session %s: %s", session_id, e)
        raise HTTPException(status_code=503, detail=str(e))
    except Exception:
        await session.rollback()
        logger.exception("Chat failed for session %s", session_id)
        raise HTTPException(status_code=500, detail=CHAT_FAILED_MESSAGE)


@app.get("/sessions/{session_id}/messages", response_model=list[MessageResponse])
async def get_messages(
    session_id: int,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Get chat messages for a session."""
    # Verify session belongs to user
    query = select(DBSession).where(
        (DBSession.id == session_id) & (DBSession.user_id == current_user.id)
    )
    result = await session.execute(query)
    db_session = result.scalar_one_or_none()
    
    if not db_session:
        raise HTTPException(status_code=404, detail="Session not found")
    
    msg_query = select(ChatMessage).where(ChatMessage.session_id == session_id).order_by(ChatMessage.timestamp.asc())
    msg_result = await session.execute(msg_query)
    messages = msg_result.scalars().all()
    return messages


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
