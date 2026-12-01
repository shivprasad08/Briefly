from datetime import datetime
from enum import Enum
from typing import Optional, List
from uuid import UUID, uuid4
from pgvector.sqlalchemy import Vector
from sqlalchemy import Column, Computed, Enum as SAEnum, ForeignKey, JSON, Text
from sqlalchemy.dialects.postgresql import TSVECTOR
from sqlalchemy import false as sa_false
from sqlmodel import SQLModel, Field, Relationship

from embeddings import EMBEDDING_DIM


class User(SQLModel, table=True):
    """Represents a user in the system."""
    id: Optional[int] = Field(default=None, primary_key=True)
    email: str = Field(unique=True, index=True)
    hashed_password: Optional[str] = Field(default=None)
    oauth_provider: str = Field(default="local")
    is_active: bool = Field(default=True)
    created_at: datetime = Field(default_factory=datetime.utcnow)
    
    # Relationships
    sessions: List["Session"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    refresh_tokens: List["RefreshToken"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    password_reset_tokens: List["PasswordResetToken"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    conversations: List["Conversation"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )

class RefreshToken(SQLModel, table=True):
    """Represents a refresh token for maintaining user sessions."""
    id: Optional[int] = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="user.id", index=True)
    token_hash: str = Field(unique=True, index=True)
    expires_at: datetime
    revoked: bool = Field(default=False)
    created_at: datetime = Field(default_factory=datetime.utcnow)
    
    # Relationship
    user: Optional[User] = Relationship(back_populates="refresh_tokens")


class PasswordResetToken(SQLModel, table=True):
    """One-time token used to reset a local user's password."""

    id: Optional[int] = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="user.id", index=True)
    token_hash: str = Field(unique=True, index=True)
    expires_at: datetime
    used: bool = Field(default=False)
    created_at: datetime = Field(default_factory=datetime.utcnow)

    user: Optional[User] = Relationship(back_populates="password_reset_tokens")


class Session(SQLModel, table=True):
    """Represents a meeting session where users upload documents and chat."""
    id: Optional[int] = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="user.id", index=True)
    name: str = Field(index=True)
    current_summary: Optional[str] = Field(default=None)  # Evolving summary
    faiss_index_path: Optional[str] = Field(default=None)  # Legacy, no longer written
    created_at: datetime = Field(default_factory=datetime.utcnow)
    
    # Relationships
    user: Optional[User] = Relationship(back_populates="sessions")
    documents: List["Document"] = Relationship(
        back_populates="session",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    messages: List["ChatMessage"] = Relationship(
        back_populates="session",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    conversations: List["Conversation"] = Relationship(
        back_populates="session",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )


class Document(SQLModel, table=True):
    """Represents a PDF document uploaded to a session."""
    id: Optional[int] = Field(default=None, primary_key=True)
    session_id: int = Field(foreign_key="session.id", index=True)
    filename: str
    # Path relative to STORAGE_DIR: {session_id}/{document_id}_{uuid}.pdf. NULL for legacy rows.
    file_path: Optional[str] = Field(default=None)
    page_count: Optional[int] = Field(default=None)
    upload_timestamp: datetime = Field(default_factory=datetime.utcnow)
    # True while the notebook summary doesn't include this document yet (the LLM
    # was rate limited or failed at upload); the next successful summary call fills it.
    # The database default matches migrate_db.py, so inserts that omit it still work.
    summary_pending: bool = Field(default=False, sa_column_kwargs={"server_default": sa_false()})
    # "indexing" while a long upload is embedded in the background (the upload
    # returned 202), then "ready". Default and server default match migrate_db.py.
    status: str = Field(default="ready", sa_column_kwargs={"server_default": "ready"})
    # Relationship back to session already defined above
    session: Optional[Session] = Relationship(
        back_populates="documents",
    )
    # Relationship to chunks
    chunks: List["Chunk"] = Relationship(
        back_populates="document",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )


class Chunk(SQLModel, table=True):
    """Represents a chunk of text from a document."""
    id: Optional[int] = Field(default=None, primary_key=True)
    document_id: int = Field(foreign_key="document.id", index=True)
    content: str
    # 1-based PDF page this chunk came from.
    page_number: Optional[int] = Field(default=None)
    # Position of this chunk within its document (0-based, across all pages).
    chunk_index: Optional[int] = Field(default=None)
    # Character offsets of `content` within that page's extracted text.
    char_start: Optional[int] = Field(default=None)
    char_end: Optional[int] = Field(default=None)
    # Local fastembed vector (pgvector); size comes from EMBEDDING_MODEL.
    embedding: Optional[List[float]] = Field(
        default=None, sa_column=Column(Vector(EMBEDDING_DIM), nullable=True)
    )
    # Full-text search vector for sparse retrieval, generated by the database.
    # Text variant so the SQLite test database can create the table.
    tsv: Optional[str] = Field(
        default=None,
        sa_column=Column(
            TSVECTOR().with_variant(Text(), "sqlite"),
            Computed("to_tsvector('english', content)", persisted=True),
        ),
    )

    # Relationship
    document: Optional[Document] = Relationship(back_populates="chunks")


class ChatMessage(SQLModel, table=True):
    """Represents a chat message (user question or assistant response)."""
    id: Optional[int] = Field(default=None, primary_key=True)
    session_id: int = Field(foreign_key="session.id", index=True)
    role: str = Field(index=True)  # "user" or "assistant"
    content: str  # Text content of the message
    timestamp: datetime = Field(default_factory=datetime.utcnow)
    
    # Relationship
    session: Optional[Session] = Relationship(back_populates="messages")


class ConversationMessageRole(str, Enum):
    USER = "user"
    ASSISTANT = "assistant"


class Conversation(SQLModel, table=True):
    """A user-owned conversation containing an ordered message history."""

    __tablename__ = "conversations"

    id: UUID = Field(default_factory=uuid4, primary_key=True)
    user_id: int = Field(foreign_key="user.id", index=True)
    # The notebook (session) this chat belongs to. NULL for older, unlinked chats.
    session_id: Optional[int] = Field(
        default=None,
        sa_column=Column(
            ForeignKey("session.id", ondelete="CASCADE"), nullable=True, index=True
        ),
    )
    title: Optional[str] = Field(default=None)
    created_at: datetime = Field(default_factory=datetime.utcnow)
    updated_at: datetime = Field(
        default_factory=datetime.utcnow,
        sa_column_kwargs={"onupdate": datetime.utcnow},
    )

    user: Optional[User] = Relationship(back_populates="conversations")
    session: Optional[Session] = Relationship(back_populates="conversations")
    messages: List["ConversationMessage"] = Relationship(
        back_populates="conversation",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"},
    )


class ConversationMessage(SQLModel, table=True):
    """A persisted user or assistant message in a conversation."""

    __tablename__ = "messages"

    id: UUID = Field(default_factory=uuid4, primary_key=True)
    conversation_id: UUID = Field(
        sa_column=Column(
            ForeignKey("conversations.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        )
    )
    role: ConversationMessageRole = Field(
        sa_column=Column(
            SAEnum(ConversationMessageRole, name="conversation_message_role"),
            nullable=False,
        )
    )
    content: str = Field(nullable=False)
    sources: Optional[list] = Field(default=None, sa_column=Column(JSON, nullable=True))
    # [{n, document_id, filename, page, chunk_id, quote}] for assistant answers.
    citations: Optional[list] = Field(default=None, sa_column=Column(JSON, nullable=True))
    created_at: datetime = Field(default_factory=datetime.utcnow)

    conversation: Optional[Conversation] = Relationship(back_populates="messages")
