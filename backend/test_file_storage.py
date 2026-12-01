"""Storage abstraction: local disk, the Supabase Storage client (against a mocked
HTTP server), and the API's upload / read / delete paths with storage mocked."""
import asyncio
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Dict, Iterable, Optional
from urllib.parse import unquote

import pytest

import embeddings
import file_storage
import reingest
import service
from file_storage import LocalStorage, StoredFile, SupabaseStorage
from test_rag_pipeline import FakeLLM, create_user, make_pdf, run

PATH = "7/3_" + "a" * 32 + ".pdf"
OTHER = "7/4_" + "b" * 32 + ".pdf"
ELSEWHERE = "8/5_" + "c" * 32 + ".pdf"


# ---------- an in-memory storage for API tests ----------


class MemoryStorage:
    """Behaves like a remote backend (not LocalStorage), so the API streams from it."""

    name = "memory"

    def __init__(self):
        self.files: Dict[str, bytes] = {}

    async def put(self, path: str, data: bytes) -> None:
        self.files[file_storage.check_path(path)] = bytes(data)

    async def get(self, path: str) -> Optional[bytes]:
        return self.files.get(file_storage.check_path(path))

    async def open(self, path: str) -> Optional[StoredFile]:
        data = await self.get(path)
        if data is None:
            return None

        async def chunks():
            for start in range(0, len(data), 7):  # several chunks
                yield data[start : start + 7]

        async def close():
            return None

        return StoredFile(size=len(data), chunks=chunks(), close=close)

    async def delete(self, paths: Iterable[str]) -> None:
        for path in paths:
            self.files.pop(file_storage.check_path(path), None)

    async def delete_session(self, session_id: int) -> None:
        prefix = f"{file_storage.check_session_prefix(session_id)}/"
        for path in [p for p in self.files if p.startswith(prefix)]:
            del self.files[path]

    async def aclose(self) -> None:
        return None


@pytest.fixture
def memory_storage(monkeypatch):
    storage = MemoryStorage()
    file_storage.set_storage(storage)
    monkeypatch.setattr(service, "get_llm", lambda **_: FakeLLM("Summary."))
    return storage


def new_notebook(client, owner, name="Docs") -> int:
    return client.post("/sessions", json={"name": name}, headers=owner.headers).json()["id"]


def upload(client, owner, session_id, pdf, name="report.pdf"):
    return client.post(
        f"/sessions/{session_id}/upload",
        files={"file": (name, pdf, "application/pdf")},
        headers=owner.headers,
    )


# ---------- local disk ----------


def test_local_storage_put_get_open_delete(tmp_path):
    storage = LocalStorage(tmp_path)

    async def scenario():
        await storage.put(PATH, b"%PDF one")
        await storage.put(OTHER, b"%PDF two")
        await storage.put(ELSEWHERE, b"%PDF three")
        assert await storage.get(PATH) == b"%PDF one"
        stored = await storage.open(OTHER)
        body = b"".join([chunk async for chunk in stored.chunks])
        await stored.close()
        assert (stored.size, body) == (8, b"%PDF two")
        assert await storage.get("7/9_" + "d" * 32 + ".pdf") is None
        assert await storage.open("7/9_" + "d" * 32 + ".pdf") is None
        await storage.delete([PATH])
        assert await storage.get(PATH) is None
        await storage.delete_session(7)
        assert not (tmp_path / "7").exists()
        assert await storage.get(ELSEWHERE) == b"%PDF three"

    asyncio.run(scenario())


@pytest.mark.parametrize("bad", ["../etc/passwd", "7/../../x.pdf", "/abs/1_" + "a" * 32 + ".pdf", "7/report.pdf"])
def test_paths_outside_the_scheme_are_refused(tmp_path, bad):
    with pytest.raises(ValueError):
        asyncio.run(LocalStorage(tmp_path).put(bad, b"x"))


# ---------- Supabase Storage client against a mocked HTTP server ----------


class FakeSupabase(BaseHTTPRequestHandler):
    """Just enough of the Storage API: buckets, upload, authenticated download, list, delete."""

    key = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2lnbmF0dXJl"  # JWT-shaped
    secret_key = "sb_secret_test0123456789"
    buckets: Dict[str, dict] = {}
    objects: Dict[str, bytes] = {}
    requests: list = []

    def log_message(self, *args):
        return None

    def _send(self, status: int, body, content_type="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _authorised(self) -> bool:
        self.requests.append((self.command, self.path, dict(self.headers)))
        auth, apikey = self.headers.get("Authorization"), self.headers.get("apikey")
        # Legacy JWT keys: both headers. New secret keys: apikey only (not a JWT).
        ok = (auth == f"Bearer {self.key}" and apikey == self.key) or (auth is None and apikey == self.secret_key)
        if not ok:
            self._send(401, {"statusCode": "401", "error": "Unauthorized"})
        return ok

    def _body(self) -> bytes:
        return self.rfile.read(int(self.headers.get("Content-Length") or 0))

    def _not_found(self):
        # What Supabase actually returns for a missing object.
        self._send(400, {"statusCode": "404", "error": "not_found", "message": "Object not found"})

    def do_GET(self):
        if not self._authorised():
            return
        path = unquote(self.path)
        if path.startswith("/storage/v1/bucket/"):
            name = path.rsplit("/", 1)[1]
            if name in self.buckets:
                return self._send(200, self.buckets[name])
            return self._send(400, {"statusCode": "404", "error": "Bucket not found"})
        prefix = "/storage/v1/object/authenticated/"
        if path.startswith(prefix):
            key = path[len(prefix):]
            if key in self.objects:
                return self._send(200, self.objects[key], "application/pdf")
            return self._not_found()
        self._send(404, {"error": "no route"})

    def do_POST(self):
        if not self._authorised():
            return
        path = unquote(self.path)
        body = self._body()
        if path == "/storage/v1/bucket":
            bucket = json.loads(body)
            self.buckets[bucket["id"]] = bucket
            return self._send(200, {"name": bucket["id"]})
        if path.startswith("/storage/v1/object/list/"):
            bucket = path.rsplit("/", 1)[1]
            query = json.loads(body)
            folder = f"{bucket}/{query['prefix']}/"
            names = sorted(k[len(folder):] for k in self.objects if k.startswith(folder))
            page = names[query["offset"] : query["offset"] + query["limit"]]
            return self._send(200, [{"name": n} for n in page])
        if path.startswith("/storage/v1/object/"):
            assert self.headers.get("x-upsert") == "true"
            assert self.headers.get("Content-Type") == "application/pdf"
            self.objects[path[len("/storage/v1/object/"):]] = body
            return self._send(200, {"Key": path})
        self._send(404, {"error": "no route"})

    def do_DELETE(self):
        if not self._authorised():
            return
        bucket = unquote(self.path).rsplit("/", 1)[1]
        prefixes = json.loads(self._body())["prefixes"]
        for name in prefixes:
            self.objects.pop(f"{bucket}/{name}", None)
        self._send(200, [{"name": n} for n in prefixes])


@pytest.fixture
def supabase_server():
    FakeSupabase.buckets, FakeSupabase.objects, FakeSupabase.requests = {}, {}, []
    server = ThreadingHTTPServer(("127.0.0.1", 0), FakeSupabase)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()


def test_supabase_client_round_trip_against_mocked_server(supabase_server):
    storage = SupabaseStorage(supabase_server, FakeSupabase.key, "documents")
    storage.LIST_PAGE = 2  # exercise list pagination

    async def scenario():
        try:
            assert await storage.ensure_bucket() is True  # created, private
            assert FakeSupabase.buckets["documents"]["public"] is False
            assert await storage.ensure_bucket() is False  # already there

            await storage.put(PATH, b"%PDF-1.4 first")
            await storage.put(OTHER, b"%PDF-1.4 second")
            await storage.put("7/6_" + "e" * 32 + ".pdf", b"%PDF-1.4 third")
            await storage.put(ELSEWHERE, b"%PDF-1.4 other notebook")
            assert set(FakeSupabase.objects) == {
                f"documents/{p}" for p in (PATH, OTHER, "7/6_" + "e" * 32 + ".pdf", ELSEWHERE)
            }

            assert await storage.get(PATH) == b"%PDF-1.4 first"
            assert await storage.get("7/9_" + "d" * 32 + ".pdf") is None  # 400 + not_found

            stored = await storage.open(OTHER)
            body = b"".join([chunk async for chunk in stored.chunks])
            await stored.close()
            assert (stored.size, body) == (len(b"%PDF-1.4 second"), b"%PDF-1.4 second")
            assert await storage.open("7/9_" + "d" * 32 + ".pdf") is None

            assert sorted(await storage.list_session(7)) == sorted(
                [PATH, OTHER, "7/6_" + "e" * 32 + ".pdf"]
            )
            await storage.delete([PATH])
            assert await storage.get(PATH) is None
            await storage.delete_session(7)
            assert set(FakeSupabase.objects) == {f"documents/{ELSEWHERE}"}
        finally:
            await storage.aclose()

    asyncio.run(scenario())
    # Every call carried the service-role key; nothing went unauthenticated.
    assert FakeSupabase.requests and all(
        headers.get("apikey") == FakeSupabase.key for _, _, headers in FakeSupabase.requests
    )


def test_supabase_client_accepts_new_secret_keys(supabase_server):
    storage = SupabaseStorage(supabase_server, FakeSupabase.secret_key, "documents")

    async def scenario():
        try:
            await storage.put(PATH, b"%PDF secret-key upload")
            assert await storage.get(PATH) == b"%PDF secret-key upload"
        finally:
            await storage.aclose()

    asyncio.run(scenario())
    assert all("Authorization" not in headers for _, _, headers in FakeSupabase.requests)


def test_supabase_client_raises_on_auth_failure(supabase_server):
    storage = SupabaseStorage(supabase_server, "wrong-key", "documents")

    async def scenario():
        try:
            with pytest.raises(file_storage.StorageError):
                await storage.put(PATH, b"%PDF")
        finally:
            await storage.aclose()

    asyncio.run(scenario())


def test_supabase_backend_needs_url_and_key():
    with pytest.raises(RuntimeError, match="SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY"):
        SupabaseStorage("", "", "documents")


# ---------- the API through the storage abstraction ----------


def test_upload_read_and_delete_go_through_storage(client, memory_storage):
    owner = create_user("owner@example.com")
    session_id = new_notebook(client, owner)
    pdf = make_pdf([["Stored remotely, not on this disk."]])

    response = upload(client, owner, session_id, pdf, "Réport.pdf")
    assert response.status_code == 200, response.text
    document_id = response.json()["document_id"]
    (path,) = memory_storage.files
    assert path.startswith(f"{session_id}/{document_id}_") and memory_storage.files[path] == pdf

    served = client.get(f"/sessions/{session_id}/documents/{document_id}/file", headers=owner.headers)
    assert served.status_code == 200
    assert served.content == pdf
    assert served.headers["content-type"] == "application/pdf"
    assert served.headers["content-length"] == str(len(pdf))
    assert served.headers["content-disposition"].startswith("inline;")

    deleted = client.delete(f"/sessions/{session_id}/documents/{document_id}", headers=owner.headers)
    assert deleted.status_code == 200
    assert memory_storage.files == {}
    missing = client.get(f"/sessions/{session_id}/documents/{document_id}/file", headers=owner.headers)
    assert missing.status_code == 404


def test_deleting_a_notebook_deletes_its_stored_files_only(client, memory_storage):
    owner = create_user("owner@example.com")
    doomed, kept = new_notebook(client, owner, "Doomed"), new_notebook(client, owner, "Kept")
    for session_id in (doomed, doomed, kept):
        assert upload(client, owner, session_id, make_pdf([["Some text."]])).status_code == 200
    assert len(memory_storage.files) == 3

    assert client.delete(f"/sessions/{doomed}", headers=owner.headers).status_code == 200
    assert [p.split("/")[0] for p in memory_storage.files] == [str(kept)]


def test_missing_stored_file_is_a_404(client, memory_storage):
    owner = create_user("owner@example.com")
    session_id = new_notebook(client, owner)
    document_id = upload(client, owner, session_id, make_pdf([["Text."]])).json()["document_id"]
    memory_storage.files.clear()

    response = client.get(f"/sessions/{session_id}/documents/{document_id}/file", headers=owner.headers)
    assert response.status_code == 404


def test_failed_indexing_removes_the_stored_file(client, memory_storage, monkeypatch):
    def offline(*args, **kwargs):
        raise embeddings.EmbeddingUnavailableError("ConnectionError: offline")

    monkeypatch.setattr(embeddings, "embed_texts", offline)
    owner = create_user("owner@example.com")
    session_id = new_notebook(client, owner)

    response = upload(client, owner, session_id, make_pdf([["Text."]]))

    assert response.status_code == 503
    assert memory_storage.files == {}


def test_storage_failure_on_upload_is_a_500_and_leaves_no_row(client, memory_storage, monkeypatch):
    async def refuse(path, data):
        raise file_storage.StorageError("Storage upload failed (HTTP 500)")

    monkeypatch.setattr(memory_storage, "put", refuse)
    owner = create_user("owner@example.com")
    session_id = new_notebook(client, owner)

    response = upload(client, owner, session_id, make_pdf([["Text."]]))

    assert response.status_code == 500
    assert response.json() == {"detail": "Couldn't process this PDF. Please try again or use another file."}
    listed = client.get(f"/sessions/{session_id}/documents", headers=owner.headers).json()
    assert listed == []


def test_reingest_reads_pdfs_through_storage(client, memory_storage):
    owner = create_user("owner@example.com")
    session_id = new_notebook(client, owner)
    document_id = upload(client, owner, session_id, make_pdf([["Page one."], ["Page two."]])).json()["document_id"]
    assert run(reingest._reingest(session_id)) == 0

    memory_storage.files.clear()
    assert run(reingest._reingest(session_id)) == 1  # PDF gone from storage: reported, chunks kept
    served = client.get(f"/sessions/{session_id}/documents", headers=owner.headers).json()
    assert [d["id"] for d in served] == [document_id]


# ---------- long uploads: 202 and background indexing ----------


def wait_for(predicate, timeout=10.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.05)
    raise AssertionError("condition not met in time")


def test_slow_upload_returns_202_and_finishes_in_the_background(client, memory_storage, monkeypatch):
    import main

    monkeypatch.setattr(main, "INDEX_SYNC_TIMEOUT", 0)
    owner = create_user("owner@example.com")
    session_id = new_notebook(client, owner)

    response = upload(client, owner, session_id, make_pdf([["Long report."], ["Page two."]]))

    assert response.status_code == 202, response.text
    body = response.json()
    assert body["status"] == "indexing" and body["page_count"] is None
    document_id = body["document_id"]

    def listed():
        return client.get(f"/sessions/{session_id}/documents", headers=owner.headers).json()

    first = listed()
    assert [d["id"] for d in first] == [document_id]
    ready = wait_for(lambda: [d for d in listed() if d["status"] == "ready"])
    assert ready[0]["page_count"] == 2


def test_background_indexing_failure_removes_the_upload(client, memory_storage, monkeypatch):
    import main

    def offline(*args, **kwargs):
        raise embeddings.EmbeddingUnavailableError("ConnectionError: offline")

    monkeypatch.setattr(main, "INDEX_SYNC_TIMEOUT", 0)
    monkeypatch.setattr(embeddings, "embed_texts", offline)
    owner = create_user("owner@example.com")
    session_id = new_notebook(client, owner)

    assert upload(client, owner, session_id, make_pdf([["Text."]])).status_code == 202
    wait_for(lambda: client.get(f"/sessions/{session_id}/documents", headers=owner.headers).json() == [])
    wait_for(lambda: memory_storage.files == {})


# ---------- uploads left "indexing" by a restart ----------


def _path_for(session_id: int, document_id: int) -> str:
    return f"{session_id}/{document_id}_{'f' * 32}.pdf"


def seed_uploads(owner_id: int, uploads):
    """uploads: [(name, status, minutes_ago)] -> {name: (session_id, document_id, path)}.
    Each upload gets a chunk and a stored file in the current storage."""
    from datetime import datetime, timedelta

    from database import async_session
    from models import Chunk, Document, Session as DBSession

    async def seed():
        async with async_session() as db:
            notebook = DBSession(name="Docs", user_id=owner_id)
            db.add(notebook)
            await db.flush()
            made = {}
            for name, status, minutes_ago in uploads:
                document = Document(
                    session_id=notebook.id,
                    filename=f"{name}.pdf",
                    status=status,
                    upload_timestamp=datetime.utcnow() - timedelta(minutes=minutes_ago),
                )
                db.add(document)
                await db.flush()
                document.file_path = _path_for(notebook.id, document.id)
                db.add(Chunk(document_id=document.id, content=f"{name} text", page_number=1, chunk_index=0))
                made[name] = (notebook.id, document.id, document.file_path)
            await db.commit()
            return made

    made = run(seed())
    for _, _, path in made.values():
        run(file_storage.get_storage().put(path, b"%PDF " + path.encode()))
    return made


def documents_and_chunks():
    from sqlmodel import select

    from database import async_session
    from models import Chunk, Document

    async def load():
        async with async_session() as db:
            documents = {d.filename: d.status for d in (await db.execute(select(Document))).scalars()}
            chunks = sorted((await db.execute(select(Chunk.content))).scalars())
            return documents, chunks

    return run(load())


def test_startup_fails_only_stale_indexing_uploads_and_cleans_them_up(memory_storage):
    from fastapi.testclient import TestClient

    import main

    owner = create_user("owner@example.com")
    made = seed_uploads(
        owner.id,
        [
            ("stale", "indexing", 11),  # restart left it behind: failed and cleaned up
            ("young", "indexing", 2),  # may still be finishing on the previous instance
            ("ready-old", "ready", 60),  # finished long ago: untouched
        ],
    )

    with TestClient(main.app):  # lifespan startup runs the check
        pass

    documents, chunks = documents_and_chunks()
    assert documents == {"young.pdf": "indexing", "ready-old.pdf": "ready"}
    assert chunks == ["ready-old text", "young text"]
    assert set(memory_storage.files) == {made["young"][2], made["ready-old"][2]}


def test_a_young_leftover_is_cleaned_up_once_it_goes_stale(memory_storage):
    from datetime import datetime, timedelta

    import main

    owner = create_user("owner@example.com")
    made = seed_uploads(owner.id, [("young", "indexing", 2)])

    assert run(main.discard_stale_uploads()) == []  # too young to judge
    later = datetime.utcnow() + timedelta(minutes=9)
    assert run(main.discard_stale_uploads(now=later)) == [made["young"][1]]

    assert documents_and_chunks() == ({}, [])
    assert memory_storage.files == {}


def test_an_upload_this_server_is_still_indexing_is_never_treated_as_stale(memory_storage, monkeypatch):
    import main

    owner = create_user("owner@example.com")
    made = seed_uploads(owner.id, [("slow", "indexing", 30)])
    monkeypatch.setattr(main, "_indexing_documents", {made["slow"][1]})

    assert run(main.discard_stale_uploads()) == []
    assert documents_and_chunks()[0] == {"slow.pdf": "indexing"}
    assert set(memory_storage.files) == {made["slow"][2]}


def test_the_indexing_task_registers_its_document_while_it_runs(client, memory_storage, monkeypatch):
    import main

    seen = []
    real_ingest = main.ingest_pdf

    async def watching_ingest(session_id, content, db, document_id):
        seen.append(document_id in main._indexing_documents)
        return await real_ingest(session_id, content, db, document_id)

    monkeypatch.setattr(main, "ingest_pdf", watching_ingest)
    owner = create_user("owner@example.com")
    session_id = new_notebook(client, owner)

    assert upload(client, owner, session_id, make_pdf([["Text."]])).status_code == 200
    assert seen == [True]
    assert main._indexing_documents == set()
