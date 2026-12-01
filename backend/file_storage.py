"""Where uploaded PDFs live: the local disk (development) or Supabase Storage (production).

STORAGE_BACKEND=local     files under STORAGE_DIR (default; a container's disk is ephemeral)
STORAGE_BACKEND=supabase  private bucket SUPABASE_BUCKET, through the Storage REST API with
                          the service-role key (server-side only; never sent to browsers)

Paths are relative and follow one scheme: {session_id}/{document_id}_{uuid}.pdf. Upload,
read, stream and delete all go through get_storage(), so the API, reingest.py and the
cleanup script behave the same on either backend.
"""
from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass
from pathlib import Path
from typing import AsyncIterator, Awaitable, Callable, Iterable, List, Optional, Protocol
from urllib.parse import quote

import httpx

logger = logging.getLogger(__name__)

STORAGE_PATH_RE = re.compile(r"^\d+/\d+_[0-9a-f]{32}\.pdf$")
SESSION_PREFIX_RE = re.compile(r"^\d+$")
STREAM_CHUNK = 64 * 1024


class StorageError(RuntimeError):
    """The storage backend refused or failed an operation (details are logged, not shown)."""


def check_path(path: str) -> str:
    path = path.replace("\\", "/")
    if not STORAGE_PATH_RE.match(path):
        raise ValueError(f"Not a storage path: {path!r}")
    return path


def check_session_prefix(session_id: int | str) -> str:
    prefix = str(session_id)
    if not SESSION_PREFIX_RE.match(prefix):
        raise ValueError(f"Not a session id: {session_id!r}")
    return prefix


@dataclass
class StoredFile:
    """An open stored file: iterate `chunks`, then (always) `close`."""

    size: Optional[int]
    chunks: AsyncIterator[bytes]
    close: Callable[[], Awaitable[None]]


class FileStorage(Protocol):
    name: str

    async def put(self, path: str, data: bytes) -> None: ...

    async def get(self, path: str) -> Optional[bytes]: ...

    async def open(self, path: str) -> Optional[StoredFile]: ...

    async def delete(self, paths: Iterable[str]) -> None: ...

    async def delete_session(self, session_id: int) -> None: ...

    async def aclose(self) -> None: ...


# ---------- local disk ----------


class LocalStorage:
    name = "local"

    def __init__(self, root: Path):
        self.root = Path(root)

    def local_path(self, path: str) -> Path:
        return self.root / check_path(path)

    async def put(self, path: str, data: bytes) -> None:
        target = self.local_path(path)

        def write() -> None:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)

        await asyncio.to_thread(write)

    async def get(self, path: str) -> Optional[bytes]:
        target = self.local_path(path)
        if not target.is_file():
            return None
        return await asyncio.to_thread(target.read_bytes)

    async def open(self, path: str) -> Optional[StoredFile]:
        target = self.local_path(path)
        if not target.is_file():
            return None
        handle = await asyncio.to_thread(target.open, "rb")

        async def chunks() -> AsyncIterator[bytes]:
            while True:
                block = await asyncio.to_thread(handle.read, STREAM_CHUNK)
                if not block:
                    break
                yield block

        async def close() -> None:
            await asyncio.to_thread(handle.close)

        return StoredFile(size=target.stat().st_size, chunks=chunks(), close=close)

    async def delete(self, paths: Iterable[str]) -> None:
        for path in paths:
            try:
                self.local_path(path).unlink(missing_ok=True)
            except OSError:
                logger.exception("Could not delete stored file %s", path)

    async def delete_session(self, session_id: int) -> None:
        import shutil

        folder = self.root / check_session_prefix(session_id)
        await asyncio.to_thread(shutil.rmtree, folder, True)

    async def aclose(self) -> None:
        return None


# ---------- Supabase Storage ----------


def _not_found(response: httpx.Response) -> bool:
    if response.status_code == 404:
        return True
    # Supabase Storage answers some missing objects with 400 and a "not_found" body.
    if response.status_code == 400:
        body = response.text.lower()
        return "not_found" in body or "not found" in body
    return False


class SupabaseStorage:
    """Supabase Storage REST API (https://supabase.com/docs/reference/storage)."""

    name = "supabase"
    LIST_PAGE = 1000
    DELETE_BATCH = 100

    def __init__(
        self,
        url: str,
        service_role_key: str,
        bucket: str = "documents",
        *,
        client: Optional[httpx.AsyncClient] = None,
        timeout: float = 60.0,
    ):
        if not url or not service_role_key:
            raise RuntimeError(
                "STORAGE_BACKEND=supabase needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."
            )
        self.bucket = bucket
        self._client = client
        self._base = f"{url.rstrip('/')}/storage/v1"
        # Legacy service_role keys are JWTs and go in both headers. The newer secret
        # keys (sb_secret_...) are not JWTs: Supabase wants them in `apikey` only.
        self._headers = {"apikey": service_role_key}
        if service_role_key.count(".") == 2:
            self._headers["Authorization"] = f"Bearer {service_role_key}"
        self._timeout = timeout

    @property
    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                base_url=self._base, headers=self._headers, timeout=self._timeout
            )
        return self._client

    def _object(self, path: str) -> str:
        return f"/object/{quote(self.bucket)}/{quote(check_path(path))}"

    @staticmethod
    def _fail(action: str, response: httpx.Response) -> StorageError:
        logger.error("Supabase Storage %s failed: HTTP %s %s", action, response.status_code, response.text[:300])
        return StorageError(f"Storage {action} failed (HTTP {response.status_code})")

    async def ensure_bucket(self) -> bool:
        """Create the bucket (private) if it doesn't exist. Returns True if it was created."""
        response = await self.client.get(f"/bucket/{quote(self.bucket)}")
        if response.status_code == 200:
            if response.json().get("public"):
                logger.warning("Storage bucket %r is public; make it private in Supabase.", self.bucket)
            return False
        if not _not_found(response):
            raise self._fail("bucket check", response)
        created = await self.client.post(
            "/bucket", json={"id": self.bucket, "name": self.bucket, "public": False}
        )
        if created.status_code not in (200, 201):
            raise self._fail("bucket create", created)
        return True

    async def put(self, path: str, data: bytes) -> None:
        response = await self.client.post(
            self._object(path),
            content=data,
            headers={"Content-Type": "application/pdf", "x-upsert": "true"},
        )
        if response.status_code not in (200, 201):
            raise self._fail("upload", response)

    async def get(self, path: str) -> Optional[bytes]:
        response = await self.client.get(f"/object/authenticated/{quote(self.bucket)}/{quote(check_path(path))}")
        if _not_found(response):
            return None
        if response.status_code != 200:
            raise self._fail("download", response)
        return response.content

    async def open(self, path: str) -> Optional[StoredFile]:
        request = self.client.build_request(
            "GET", f"/object/authenticated/{quote(self.bucket)}/{quote(check_path(path))}"
        )
        response = await self.client.send(request, stream=True)
        if response.status_code != 200:
            await response.aread()
            await response.aclose()
            if _not_found(response):
                return None
            raise self._fail("download", response)
        length = response.headers.get("content-length")
        return StoredFile(
            size=int(length) if length and length.isdigit() else None,
            chunks=response.aiter_bytes(STREAM_CHUNK),
            close=response.aclose,
        )

    async def delete(self, paths: Iterable[str]) -> None:
        names = [check_path(p) for p in paths]
        for start in range(0, len(names), self.DELETE_BATCH):
            batch = names[start : start + self.DELETE_BATCH]
            response = await self.client.request(
                "DELETE", f"/object/{quote(self.bucket)}", json={"prefixes": batch}
            )
            if response.status_code not in (200, 204):
                raise self._fail("delete", response)

    async def list_session(self, session_id: int) -> List[str]:
        prefix = check_session_prefix(session_id)
        names: List[str] = []
        offset = 0
        while True:
            response = await self.client.post(
                f"/object/list/{quote(self.bucket)}",
                json={"prefix": prefix, "limit": self.LIST_PAGE, "offset": offset},
            )
            if response.status_code != 200:
                raise self._fail("list", response)
            entries = response.json()
            names += [f"{prefix}/{e['name']}" for e in entries if e.get("name")]
            if len(entries) < self.LIST_PAGE:
                return names
            offset += self.LIST_PAGE

    async def delete_session(self, session_id: int) -> None:
        paths = [p for p in await self.list_session(session_id) if STORAGE_PATH_RE.match(p)]
        if paths:
            await self.delete(paths)

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None


# ---------- the configured backend ----------

_storage: Optional[FileStorage] = None


def create_storage() -> FileStorage:
    from config import (
        STORAGE_BACKEND,
        STORAGE_DIR,
        SUPABASE_BUCKET,
        SUPABASE_SERVICE_ROLE_KEY,
        SUPABASE_URL,
    )

    if STORAGE_BACKEND == "supabase":
        return SupabaseStorage(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_BUCKET)
    return LocalStorage(STORAGE_DIR)


def get_storage() -> FileStorage:
    global _storage
    if _storage is None:
        _storage = create_storage()
    return _storage


def set_storage(storage: Optional[FileStorage]) -> None:
    """Replace the configured backend (tests), or reset it with None."""
    global _storage
    _storage = storage
