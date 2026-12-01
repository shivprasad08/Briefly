"""Delete test accounts and everything they own: notebooks, documents, chunks,
conversations, tokens and the stored PDFs (local disk or Supabase Storage).

    python scripts/cleanup_test_accounts.py                 # dry run: list what would go
    python scripts/cleanup_test_accounts.py --yes           # delete it
    python scripts/cleanup_test_accounts.py --pattern "*@test.local" --yes

Accounts are matched by email with a shell-style pattern (default "*@example.com",
case-insensitive). It uses the same DATABASE_URL and STORAGE_BACKEND settings as the
API, so point those at the environment you mean to clean.
"""
import argparse
import asyncio
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import List

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import delete, func, select  # noqa: E402

from models import (  # noqa: E402
    ChatMessage,
    Chunk,
    Conversation,
    ConversationMessage,
    Document,
    PasswordResetToken,
    RefreshToken,
    Session,
    User,
)

DEFAULT_PATTERN = "*@example.com"


def like_pattern(pattern: str) -> str:
    """Shell-style pattern (* and ?) as a SQL LIKE pattern, with % and _ escaped."""
    escaped = pattern.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return escaped.replace("*", "%").replace("?", "_")


@dataclass
class Account:
    id: int
    email: str
    session_ids: List[int] = field(default_factory=list)
    documents: List[Document] = field(default_factory=list)
    conversations: int = 0


async def find_accounts(db, pattern: str) -> List[Account]:
    users = (
        await db.execute(
            select(User.id, User.email)
            .where(func.lower(User.email).like(like_pattern(pattern), escape="\\"))
            .order_by(User.id)
        )
    ).all()
    accounts = []
    for user_id, email in users:
        account = Account(id=user_id, email=email)
        account.session_ids = list(
            (await db.execute(select(Session.id).where(Session.user_id == user_id))).scalars()
        )
        if account.session_ids:
            account.documents = list(
                (
                    await db.execute(select(Document).where(Document.session_id.in_(account.session_ids)))
                ).scalars()
            )
        account.conversations = (
            await db.execute(select(func.count(Conversation.id)).where(Conversation.user_id == user_id))
        ).scalar_one()
        accounts.append(account)
    return accounts


async def delete_account(db, account: Account) -> None:
    """Rows first (one transaction), then the stored files."""
    import service

    conversation_ids = select(Conversation.id).where(Conversation.user_id == account.id)
    await db.execute(delete(ConversationMessage).where(ConversationMessage.conversation_id.in_(conversation_ids)))
    await db.execute(delete(Conversation).where(Conversation.user_id == account.id))
    if account.session_ids:
        document_ids = [d.id for d in account.documents]
        if document_ids:
            await db.execute(delete(Chunk).where(Chunk.document_id.in_(document_ids)))
            await db.execute(delete(Document).where(Document.id.in_(document_ids)))
        await db.execute(delete(ChatMessage).where(ChatMessage.session_id.in_(account.session_ids)))
        await db.execute(delete(Session).where(Session.id.in_(account.session_ids)))
    await db.execute(delete(RefreshToken).where(RefreshToken.user_id == account.id))
    await db.execute(delete(PasswordResetToken).where(PasswordResetToken.user_id == account.id))
    await db.execute(delete(User).where(User.id == account.id))
    await db.commit()

    for session_id in account.session_ids:
        await service.delete_session_files(session_id)
    for document in account.documents:
        if service.stored_path(document) is None:  # legacy local file outside {session}/
            await service.delete_document_file(document)


async def cleanup(pattern: str, apply: bool, session_factory=None) -> List[Account]:
    """Find (and with apply=True delete) matching accounts. Returns the accounts found."""
    if session_factory is None:
        from database import async_session as session_factory

    async with session_factory() as db:
        accounts = await find_accounts(db, pattern)
        for account in accounts:
            print(
                f"{'deleting' if apply else 'would delete'} {account.email} (user {account.id}): "
                f"{len(account.session_ids)} notebook(s), {len(account.documents)} document(s), "
                f"{account.conversations} conversation(s)"
            )
            if apply:
                await delete_account(db, account)

    documents = sum(len(a.documents) for a in accounts)
    if not accounts:
        print(f"No accounts match {pattern!r}.")
    elif apply:
        print(f"Deleted {len(accounts)} account(s) and {documents} document(s).")
    else:
        print(f"Dry run: {len(accounts)} account(s), {documents} document(s). Run again with --yes to delete.")
    return accounts


def check_pattern(pattern: str) -> str:
    """Refuse patterns that could match real accounts wholesale (no literal domain)."""
    pattern = pattern.strip()
    local, at, domain = pattern.rpartition("@")
    if not at or not domain.strip("*?.") or "*" in domain or "?" in domain:
        raise ValueError(f"pattern must end in a literal domain, like '*@example.com' (got {pattern!r})")
    return pattern


async def run(pattern: str, apply: bool) -> None:
    from file_storage import get_storage

    try:
        await cleanup(pattern, apply)
    finally:
        await get_storage().aclose()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--pattern", default=DEFAULT_PATTERN, help=f"email pattern (default {DEFAULT_PATTERN!r})")
    parser.add_argument("--yes", action="store_true", help="delete (without it, only list what would be deleted)")
    args = parser.parse_args()
    try:
        pattern = check_pattern(args.pattern)
    except ValueError as exc:
        parser.error(str(exc))
    asyncio.run(run(pattern, apply=args.yes))


if __name__ == "__main__":
    main()
