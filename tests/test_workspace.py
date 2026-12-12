import base64
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pycrdt import Doc, Map, Text

from backend.main import app
from backend.workspace import router


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MARKWORD_DATABASE_PATH", str(tmp_path / "workspace.sqlite3"))
    return TestClient(app)


def save(client, document_id, content, version=None, metadata=None):
    return client.post(f"/api/workspace/drafts/{document_id}", json={
        "content": content, "metadata": metadata or {}, "expectedVersion": version,
    })


def imported_draft(document_id, content):
    return {
        "id": document_id, "content": content, "metadata": {"mode": "markdown"},
        "version": 3, "createdAt": 100, "updatedAt": 200,
    }


def revision(document_id="current", revision_id="revision-1", content="earlier"):
    return {
        "id": revision_id, "documentId": document_id, "content": content,
        "metadata": {"mode": "markdown"}, "createdAt": 200, "reason": "manual",
    }


def asset(asset_id="asset-1", path="assets/note.txt", content=b"attachment"):
    return {
        "id": asset_id, "path": path, "name": path.split("/")[-1],
        "type": "text/plain", "kind": "file", "size": len(content),
        "createdAt": 100, "updatedAt": 200,
        "data": base64.b64encode(content).decode(),
    }


def collaboration_document(client, document_id="current"):
    response = client.post(f"/api/workspace/drafts/{document_id}/sync", json={})
    assert response.status_code == 200, response.text
    document = Doc({"content": Text(), "metadata": Map()})
    document.apply_update(base64.b64decode(response.json()["update"]))
    return document, response.json()


def collaboration_payload(document):
    return {
        "update": base64.b64encode(document.get_update()).decode(),
        "stateVector": base64.b64encode(document.get_state()).decode(),
    }


def test_concurrent_first_reads_and_writes_initialize_empty_databases(tmp_path, monkeypatch):
    for attempt in range(8):
        path = tmp_path / f"first-start-{attempt}.sqlite3"
        sqlite3.connect(path).close()
        monkeypatch.setenv("MARKWORD_DATABASE_PATH", str(path))
        barrier = Barrier(16)

        def first_request(index):
            with TestClient(app, raise_server_exceptions=False) as api:
                barrier.wait(timeout=10)
                if index % 2:
                    return save(api, f"doc-{index}", f"Capture {index}")
                return api.get("/api/workspace/drafts")

        with ThreadPoolExecutor(max_workers=16) as executor:
            responses = list(executor.map(first_request, range(16)))
        assert [response.status_code for response in responses] == [200] * 16, [response.text for response in responses]
        assert len(TestClient(app).get("/api/workspace/drafts").json()) == 8


def test_shared_clients_save_versions_and_reject_stale_writes(client):
    other = TestClient(app)
    first = save(client, "current", "# First", metadata={"enabled": True})
    assert first.status_code == 200
    assert first.json()["version"] == 1
    assert other.get("/api/workspace/drafts/current").json() == first.json()

    unchanged = save(other, "current", "# First", version=0, metadata={"enabled": True})
    assert unchanged.json() == first.json()
    responses = list(ThreadPoolExecutor(max_workers=2).map(
        lambda text: save(TestClient(app), "current", text, version=1), ["# Second", "# Third"],
    ))
    assert sorted(response.status_code for response in responses) == [200, 409]
    current = other.get("/api/workspace/drafts/current").json()
    assert current["version"] == 2
    assert current["content"] in {"# Second", "# Third"}
    assert save(client, "current", "stale", version=1).status_code == 409

    trash = client.post("/api/workspace/drafts/current/trash", json={"trashed": True, "expectedVersion": 2})
    assert trash.status_code == 200
    assert trash.json()["trashedAt"] > 0
    assert save(other, "current", current["content"], version=2).status_code == 409
    assert client.post("/api/workspace/drafts/current/trash", json={"trashed": False, "expectedVersion": 2}).status_code == 409
    restored = client.post("/api/workspace/drafts/current/trash", json={"trashed": False, "expectedVersion": 3})
    assert restored.json()["trashedAt"] is None
    assert restored.json()["version"] == 4


def test_browser_import_keeps_both_documents_and_is_idempotent_after_server_edits(client):
    assert save(client, "current", "# Shared note").status_code == 200
    payload = {
        "drafts": [imported_draft("current", "# Browser note"), imported_draft("doc-another", "# Another")],
        "revisions": [revision()], "assets": [asset()],
    }
    response = client.post("/api/workspace/import", json=payload)
    assert response.status_code == 200
    copied_id = response.json()["documentIds"]["current"]
    assert copied_id.startswith("doc-import-")
    drafts = client.get("/api/workspace/drafts").json()
    assert len(drafts) == 3
    assert {draft["content"] for draft in drafts} == {"# Shared note", "# Browser note", "# Another"}
    assert client.get("/api/workspace/revisions", params={"documentId": copied_id}).json()[0]["documentId"] == copied_id
    assert client.get("/api/workspace/revisions", params={"documentId": "current"}).json() == []

    assert save(client, copied_id, "# Changed on server", version=3).status_code == 200
    repeated = client.post("/api/workspace/import", json=payload)
    assert repeated.json() == response.json()
    assert len(client.get("/api/workspace/drafts").json()) == 3
    assert client.get(f"/api/workspace/drafts/{copied_id}").json()["content"] == "# Changed on server"
    assert len(client.get("/api/workspace/revisions").json()) == 1
    assert len(client.get("/api/workspace/assets").json()) == 1

    restarted = FastAPI()
    restarted.include_router(router)
    with TestClient(restarted) as after_restart:
        workspace = after_restart.get("/api/workspace").json()
        assert len(workspace["drafts"]) == 3
        assert len(workspace["revisions"]) == 1
        assert after_restart.get("/api/workspace/assets/asset-1").content == b"attachment"


def test_conflicting_revision_ids_preserve_both_histories(client):
    assert save(client, "current", "shared").status_code == 200
    assert client.post("/api/workspace/revisions", json=revision(content="original history")).status_code == 200
    payload = {"drafts": [imported_draft("current", "browser")], "revisions": [revision(content="browser history")]}
    first = client.post("/api/workspace/import", json=payload)
    assert first.status_code == 200
    assert client.post("/api/workspace/import", json=payload).json() == first.json()
    assert {item["content"] for item in client.get("/api/workspace/revisions").json()} == {"original history", "browser history"}


def test_restore_is_atomic_and_revision_ownership_is_enforced(client):
    assert save(client, "current", "current").status_code == 200
    assert client.post("/api/workspace/revisions", json=revision()).status_code == 200
    payload = {
        "revisionId": "revision-1", "currentContent": "unsaved text",
        "currentMetadata": {"mode": "markdown"}, "expectedVersion": 0, "documentId": "current",
    }
    assert client.post("/api/workspace/restore", json=payload).status_code == 409
    assert len(client.get("/api/workspace/revisions").json()) == 1
    restored = client.post("/api/workspace/restore", json={**payload, "expectedVersion": 1})
    assert restored.status_code == 200
    assert restored.json()["draft"]["content"] == "earlier"
    assert restored.json()["draft"]["version"] == 2
    assert restored.json()["revision"]["id"] == "revision-1"
    history = client.get("/api/workspace/revisions", params={"documentId": "current"}).json()
    assert len(history) == 2
    assert history[0]["reason"] == "pre-restore"
    assert history[0]["content"] == "unsaved text"

    assert client.delete("/api/workspace/revisions/revision-1", params={"documentId": "doc-other"}).status_code == 404
    assert len(client.get("/api/workspace/revisions").json()) == 2
    assert client.delete("/api/workspace/revisions/revision-1", params={"documentId": "current"}).status_code == 200
    assert len(client.get("/api/workspace/revisions").json()) == 1


def test_asset_conflicts_roll_back_whole_import_and_upload(client):
    assert client.post("/api/workspace/assets", json=[asset()]).status_code == 200
    conflicting = asset("different-id", content=b"different bytes")
    payload = {"drafts": [imported_draft("doc-import", "keep")], "assets": [asset("asset-2", "assets/second.txt"), conflicting]}
    response = client.post("/api/workspace/import", json=payload)
    assert response.status_code == 409
    assert response.json()["detail"]["paths"] == ["assets/note.txt"]
    assert client.get("/api/workspace/drafts").json() == []
    assert len(client.get("/api/workspace/assets").json()) == 1

    assert client.post("/api/workspace/assets", json=payload["assets"]).status_code == 409
    assert len(client.get("/api/workspace/assets").json()) == 1
    assert client.get("/api/workspace/assets/asset-1").content == b"attachment"
    assert client.post("/api/workspace/assets", json=[{**asset(), "size": 1}]).status_code == 422
    assert client.post("/api/workspace/assets", json=[{**asset(), "data": "not base64!"}]).status_code == 422


def test_identical_asset_paths_share_bytes_and_assets_can_be_updated_deleted(client):
    assert client.post("/api/workspace/assets", json=[asset()]).status_code == 200
    assert client.post("/api/workspace/import", json={"assets": [asset("other-id")]}).status_code == 200
    assert len(client.get("/api/workspace/assets").json()) == 1
    assert "blob" not in client.get("/api/workspace/assets").json()[0]
    assert client.post("/api/workspace/assets", json=[asset(content=b"updated")]).status_code == 200
    response = client.get("/api/workspace/assets/asset-1")
    assert response.content == b"updated"
    assert response.headers["content-type"].startswith("text/plain")
    assert client.delete("/api/workspace/assets/asset-1").status_code == 200
    assert client.get("/api/workspace/assets/asset-1").status_code == 404


def test_targeted_draft_endpoint_includes_html_and_missing_drafts_return_404(client):
    assert client.get("/api/workspace/drafts/missing").status_code == 404
    assert save(client, "html", "<h1>HTML</h1>", metadata={"mode": "html"}).status_code == 200
    assert client.get("/api/workspace/drafts").json()[0]["id"] == "html"


@pytest.mark.parametrize("content_type,content", [
    ("text/html", b"<script>fetch('/api/workspace')</script>"),
    ("image/svg+xml", b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    ("image/png", b"image bytes remain available to fetch consumers"),
])
def test_assets_download_without_executing_as_workspace_documents(client, content_type, content):
    uploaded = {**asset(content=content), "name": "附件\r\n安全.html", "type": content_type}
    assert client.post("/api/workspace/assets", json=[uploaded]).status_code == 200
    response = client.get("/api/workspace/assets/asset-1")
    assert response.content == content
    assert response.headers["content-type"].startswith(content_type)
    assert response.headers["content-disposition"].startswith("attachment; filename*=UTF-8''")
    assert "%0D%0A" in response.headers["content-disposition"]
    assert response.headers["content-security-policy"] == "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'"
    assert response.headers["x-content-type-options"] == "nosniff"


def test_collaboration_seeds_existing_document_once_across_clients(client):
    original = save(client, "current", "# 原文 😀\n\n保留每個字。", metadata={"mode": "markdown"}).json()
    with ThreadPoolExecutor(max_workers=8) as executor:
        responses = list(executor.map(
            lambda _: TestClient(app).post("/api/workspace/drafts/current/sync", json={}), range(8),
        ))
    assert {response.status_code for response in responses} == {200}
    assert all(response.json()["draft"] == original for response in responses)
    assert len({response.json()["update"] for response in responses}) == 1
    document = Doc({"content": Text(), "metadata": Map()})
    for response in responses:
        document.apply_update(base64.b64decode(response.json()["update"]))
    assert str(document["content"]) == original["content"]
    assert document["metadata"].to_py() == original["metadata"]
    empty = client.post("/api/workspace/drafts/current/sync", json={"stateVector": responses[0].json()["stateVector"]})
    assert empty.status_code == 200
    assert empty.json()["draft"] == original
    assert base64.b64decode(empty.json()["update"]) == b"\x00\x00"


def test_sync_does_not_rewrite_unchanged_fields_when_a_row_is_inserted(client):
    # Re-serializing fields in the previous order reloads the live HTML frame mid-edit.
    output = '{"tag":"OUTPUT","id":"total","source":"1","key":"2","text":"5"}'
    page = '<script data-markword-saved-state>[{}]</script><ul id="list"></ul><output id="total">5</output>'
    assert save(client, "current", page.format(output), metadata={"mode": "html"}).status_code == 200
    editor, _ = collaboration_document(client)
    rows = '{"tag":"UL","id":"list","children":"row"},'
    editor["content"].insert(str(editor["content"]).index(output), rows)
    current = page.format(rows + output)
    response = client.post("/api/workspace/drafts/current/sync", json=collaboration_payload(editor))
    assert response.status_code == 200, response.text
    assert response.json()["draft"]["content"] == current
    assert base64.b64decode(response.json()["update"]) == b"\x00\x00"


def test_collaboration_merges_concurrent_text_and_metadata_and_retries_idempotently(client):
    save(client, "current", "共同內容 😀\n結尾", metadata={"mode": "markdown"})
    first, _ = collaboration_document(client)
    second, _ = collaboration_document(client)
    first["content"].insert(0, "甲方：")
    first["metadata"]["name"] = "共同文件"
    second["content"].insert(len(second["content"]), "\n乙方補充")
    second["metadata"]["theme"] = "Dark"
    payloads = [collaboration_payload(first), collaboration_payload(second)]
    with ThreadPoolExecutor(max_workers=2) as executor:
        responses = list(executor.map(
            lambda payload: TestClient(app).post("/api/workspace/drafts/current/sync", json=payload), payloads,
        ))
    assert [response.status_code for response in responses] == [200, 200]
    expected = "甲方：共同內容 😀\n結尾\n乙方補充"
    draft = client.get("/api/workspace/drafts/current").json()
    assert draft["content"] == expected
    assert draft["metadata"] == {"mode": "markdown", "name": "共同文件", "theme": "Dark"}
    assert draft["version"] == 3
    for document, payload in zip((first, second), payloads):
        response = client.post("/api/workspace/drafts/current/sync", json=payload)
        assert response.status_code == 200
        assert response.json()["draft"] == draft
        document.apply_update(base64.b64decode(response.json()["update"]))
        assert str(document["content"]) == expected
        assert document["metadata"].to_py() == draft["metadata"]


def test_collaboration_same_position_insertions_and_overlapping_deletions_converge(client):
    save(client, "current", "abcdef")
    first, _ = collaboration_document(client)
    second, _ = collaboration_document(client)
    del first["content"][1:4]
    del second["content"][2:5]
    first["content"].insert(1, "甲")
    second["content"].insert(1, "乙")
    for document in (first, second):
        assert client.post("/api/workspace/drafts/current/sync", json=collaboration_payload(document)).status_code == 200
    latest, result = collaboration_document(client)
    for document in (first, second):
        document.apply_update(base64.b64decode(result["update"]))
        assert str(document["content"]) == str(latest["content"])
    content = str(latest["content"])
    assert content.startswith("a") and content.endswith("f")
    assert set(content) == {"a", "甲", "乙", "f"}
    assert len(content) == 4


def test_collaboration_state_survives_restart_and_accepts_offline_edits(client):
    save(client, "current", "Before restart")
    offline, _ = collaboration_document(client)
    online, _ = collaboration_document(client)
    online["content"].insert(0, "Online: ")
    assert client.post("/api/workspace/drafts/current/sync", json=collaboration_payload(online)).status_code == 200
    offline["content"].insert(len(offline["content"]), " + offline")

    restarted = FastAPI()
    restarted.include_router(router)
    with TestClient(restarted) as after_restart:
        response = after_restart.post("/api/workspace/drafts/current/sync", json=collaboration_payload(offline))
        assert response.status_code == 200
        offline.apply_update(base64.b64decode(response.json()["update"]))
        assert str(offline["content"]) == "Online: Before restart + offline"
        reloaded, result = collaboration_document(after_restart)
        assert str(reloaded["content"]) == str(offline["content"])
        assert result["draft"]["version"] == 3


def test_collaboration_polls_deletions_even_when_the_state_vector_is_unchanged(client):
    save(client, "current", "保留😀刪除")
    first, initial = collaboration_document(client)
    second, _ = collaboration_document(client)
    del first["content"][len("保留😀".encode()):]
    response = client.post("/api/workspace/drafts/current/sync", json=collaboration_payload(first))
    assert response.status_code == 200
    assert response.json()["stateVector"] == initial["stateVector"]
    polled = client.post("/api/workspace/drafts/current/sync", json={"stateVector": initial["stateVector"]})
    assert polled.status_code == 200
    second.apply_update(base64.b64decode(polled.json()["update"]))
    assert str(second["content"]) == "保留😀"
    assert polled.json()["draft"]["version"] == 2


def test_legacy_save_rename_and_restore_share_the_collaboration_document(client):
    original = "標題 😀\n保留中間的一段\n原始結尾"
    save(client, "current", original, metadata={"mode": "markdown", "old": True})
    offline, _ = collaboration_document(client)
    offset = len("標題 😀\n保留".encode())
    offline["content"].insert(offset, "遠端新增")
    changed = "新標題 😀\n保留中間的一段\n新的結尾"
    saved = save(client, "current", changed, version=1, metadata={"mode": "markdown", "name": "新名稱"})
    assert saved.status_code == 200
    response = client.post("/api/workspace/drafts/current/sync", json=collaboration_payload(offline))
    assert response.status_code == 200
    merged = response.json()["draft"]
    assert merged["content"] == "新標題 😀\n保留遠端新增中間的一段\n新的結尾"
    assert merged["metadata"] == {"mode": "markdown", "name": "新名稱"}

    assert client.post("/api/workspace/revisions", json=revision(content="歷史 😀\n第二行")).status_code == 200
    restored = client.post("/api/workspace/restore", json={
        "revisionId": "revision-1", "currentContent": merged["content"], "currentMetadata": merged["metadata"],
        "expectedVersion": merged["version"], "documentId": "current",
    })
    assert restored.status_code == 200
    reloaded, result = collaboration_document(client)
    assert str(reloaded["content"]) == "歷史 😀\n第二行"
    assert result["draft"] == restored.json()["draft"]
    assert reloaded["metadata"].to_py() == {"mode": "markdown"}
    history = client.get("/api/workspace/revisions", params={"documentId": "current"}).json()
    assert history[0]["reason"] == "pre-restore"
    assert history[0]["content"] == merged["content"]


def test_collaboration_rejects_trash_updates_and_resumes_after_restore(client):
    save(client, "current", "Original")
    document, _ = collaboration_document(client)
    document["content"].insert(len(document["content"]), " + pending")
    payload = collaboration_payload(document)
    assert client.post("/api/workspace/drafts/current/trash", json={"trashed": True, "expectedVersion": 1}).status_code == 200
    assert client.post("/api/workspace/drafts/current/sync", json=payload).status_code == 409
    assert client.get("/api/workspace/drafts/current").json()["content"] == "Original"
    assert client.post("/api/workspace/drafts/current/trash", json={"trashed": False, "expectedVersion": 2}).status_code == 200
    restored = client.post("/api/workspace/drafts/current/sync", json=payload)
    assert restored.status_code == 200
    assert restored.json()["draft"]["content"] == "Original + pending"
    assert restored.json()["draft"]["version"] == 4
    assert client.post("/api/workspace/drafts/missing/sync", json={}).status_code == 404


def test_invalid_collaboration_updates_roll_back_document_and_shared_state(client):
    original = save(client, "current", "Keep original", metadata={"mode": "markdown"}).json()
    _, initial = collaboration_document(client)
    invalid = [
        {"update": "not base64!"}, {"update": ""},
        {"update": base64.b64encode(b"invalid binary").decode()}, {"stateVector": ""},
    ]
    changed, _ = collaboration_document(client)
    changed["content"].insert(0, "Must roll back: ")
    invalid.append({**collaboration_payload(changed), "stateVector": "broken!"})
    invalid.append({**collaboration_payload(changed), "stateVector": base64.b64encode(b"broken").decode()})
    changed["metadata"]["nested"] = {"not": "a primitive"}
    invalid.append(collaboration_payload(changed))
    unknown, _ = collaboration_document(client)
    unknown["other"] = Text("Unknown root")
    invalid.append(collaboration_payload(unknown))
    embedded, _ = collaboration_document(client)
    embedded["content"].insert_embed(0, {"unsupported": "embed"})
    invalid.append(collaboration_payload(embedded))

    for payload in invalid:
        response = client.post("/api/workspace/drafts/current/sync", json=payload)
        assert response.status_code == 422, response.text
        assert client.get("/api/workspace/drafts/current").json() == original
        _, unchanged = collaboration_document(client)
        assert unchanged == initial


def test_imported_copies_have_independent_collaboration_state(client):
    save(client, "current", "Shared original")
    _, original = collaboration_document(client)
    imported = client.post("/api/workspace/import", json={"drafts": [imported_draft("current", "Browser original")]})
    copied_id = imported.json()["documentIds"]["current"]
    copied, _ = collaboration_document(client, copied_id)
    assert str(copied["content"]) == "Browser original"
    copied["content"].insert(0, "Edited copy: ")
    saved = client.post(f"/api/workspace/drafts/{copied_id}/sync", json=collaboration_payload(copied))
    assert saved.status_code == 200
    assert saved.json()["draft"]["content"] == "Edited copy: Browser original"
    _, untouched = collaboration_document(client)
    assert untouched == original


@pytest.mark.parametrize("document_id,metadata,expected", [
    ("html", {}, {"mode": "html", "name": "page"}),
    ("html", {"filename": None}, {"filename": None, "mode": "html", "name": "page"}),
    ("doc-legacy-html", {"filename": "報告.HTML", "theme": "Dark"},
     {"filename": "報告.HTML", "theme": "Dark", "mode": "html", "name": "報告"}),
    ("html", {"filename": "report.backup", "name": ""},
     {"filename": "report.backup", "mode": "html", "name": "report.backup"}),
    ("html", {"filename": "report.htm", "name": "自訂名稱"},
     {"filename": "report.htm", "mode": "html", "name": "自訂名稱"}),
    ("html", {"mode": "markdown", "name": "保留 Markdown"},
     {"mode": "markdown", "name": "保留 Markdown"}),
])
def test_first_collaboration_sync_preserves_legacy_html_mode_and_name(client, document_id, metadata, expected):
    content = "<h1>舊版文件</h1>"
    save(client, document_id, content, metadata=metadata)
    document, result = collaboration_document(client, document_id)
    assert str(document["content"]) == content
    assert document["metadata"].to_py() == expected
    assert result["draft"]["metadata"] == expected
    assert client.get(f"/api/workspace/drafts/{document_id}").json()["metadata"] == expected
    _, repeated = collaboration_document(client, document_id)
    assert repeated == result
