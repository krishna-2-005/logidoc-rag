"""
The one-command demo (scripts/demo.py): it only ever works in a new folder
with settings of its own, its sample documents give the audit and the agent
something to show, and its accounts sign in.

Nothing is started here: the server itself is covered by the API tests and the
browser tests.
"""

import socket
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent

for path in (PROJECT_ROOT, PROJECT_ROOT / "src", PROJECT_ROOT / "tests", PROJECT_ROOT / "scripts"):

    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

import backoffice_agent  # noqa: E402
import demo  # noqa: E402
from auth import UserStore  # noqa: E402
from test_api import Rig  # noqa: E402


def test_the_sample_documents_are_ten_pdfs_of_three_shipments_with_cases_for_the_agent(tmp_path):

    rig = Rig(tmp_path, "required")

    for own in rig.raw.glob("*.pdf"):       # the rig's own documents: the demo's are the only ones here
        own.unlink()

    written = demo.sample_documents(rig.raw)
    rig.state.service.invalidate()

    assert len(written) == 10 and all(file.suffix == ".pdf" for file in written)
    assert {file.name.rsplit("_", 1)[1][:-4] for file in written} == {"SHJ-2026-001", "SHJ-2026-002", "SHJ-2026-101"}

    cases = {case["case_key"]: case for case in backoffice_agent.open_cases(rig.state.service)}

    assert "SHJ2026101|freight-fuel-surcharge" in cases and "SHJ2026001|quantity" in cases
    assert len({case["kind"] for case in cases.values()}) >= 4      # several kinds of case to work


def test_the_server_gets_the_demo_folder_and_none_of_the_callers_settings(tmp_path):

    calling = {"LOGIDOC_DATA_DIR": "D:/real/data", "LOGIDOC_REVIEW_DB": "D:/real/reviews.sqlite3", "LOGIDOC_SESSION_SECRET": "x",
               "OLLAMA_HOST": "http://127.0.0.1:11434", "PATH": "kept"}

    env = demo.server_environment(tmp_path, 8010, sign_in=True, base=calling)

    assert {name: value for name, value in env.items() if name.startswith("LOGIDOC_")} == {
        "LOGIDOC_AUTH_MODE": "required", "LOGIDOC_API_HOST": "127.0.0.1", "LOGIDOC_API_PORT": "8010",
        "LOGIDOC_DATA_DIR": str(tmp_path / "data"), "LOGIDOC_CHROMA_DIR": str(tmp_path / "chroma_db"),
        "LOGIDOC_BACKUP_DIR": str(tmp_path / "backups")}
    assert env["PATH"] == "kept" and env["OLLAMA_HOST"] == "http://127.0.0.1:11434"
    assert "D:/real" not in " ".join(env.values())

    assert demo.server_environment(tmp_path, 8010, sign_in=False, base=calling)["LOGIDOC_AUTH_MODE"] == "local"


def test_the_demo_accounts_sign_in_with_the_printed_password(tmp_path):

    demo.create_accounts(tmp_path)
    users = UserStore(tmp_path / "data" / "auth.sqlite3")

    assert {(row["username"], row["role"]) for row in users.users()} == {("alice", "admin"), ("bob", "reviewer")}

    for name, _, _ in demo.ACCOUNTS:
        assert users.login(name, demo.PASSWORD)


def test_the_upload_form_carries_every_pdf(tmp_path):

    first, second = tmp_path / "BOL_A.pdf", tmp_path / "POD_A.pdf"
    first.write_bytes(b"%PDF-1.4 first")
    second.write_bytes(b"%PDF-1.4 second")

    body, content_type = demo.multipart([first, second])
    boundary = content_type.split("boundary=")[1]

    assert content_type.startswith("multipart/form-data; boundary=") and body.endswith(f"--{boundary}--\r\n".encode())
    assert body.count(f"--{boundary}\r\n".encode()) == 2
    assert b'name="files"; filename="BOL_A.pdf"' in body and b"%PDF-1.4 second\r\n" in body


def test_it_refuses_a_folder_that_is_not_new_and_a_port_in_use(tmp_path, monkeypatch, capsys):

    # A built web application, so that the refusals below are the ones under test
    root = tmp_path / "project"
    (root / "frontend" / "dist").mkdir(parents=True)
    (root / "frontend" / "dist" / "index.html").write_text("<!doctype html>", encoding="utf-8")
    monkeypatch.setattr(demo, "PROJECT_ROOT", root)

    used = tmp_path / "used"
    used.mkdir()
    (used / "audit_reviews.sqlite3").write_bytes(b"someone's data")

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]

    assert demo.main(["--work", str(used), "--port", str(port), "--no-browser"]) == 2
    assert "is not empty" in capsys.readouterr().err
    assert (used / "audit_reviews.sqlite3").read_bytes() == b"someone's data"

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as busy:
        busy.bind(("127.0.0.1", 0))
        busy.listen(1)

        assert demo.main(["--work", str(tmp_path / "new"), "--port", str(busy.getsockname()[1]), "--no-browser"]) == 2
        assert "is in use" in capsys.readouterr().err

    assert not (tmp_path / "new").exists()


def test_it_says_how_to_build_the_web_application_when_it_is_missing(tmp_path, monkeypatch, capsys):

    monkeypatch.setattr(demo, "PROJECT_ROOT", tmp_path)

    assert demo.main(["--work", str(tmp_path / "new"), "--no-browser"]) == 2
    assert "npm run build" in capsys.readouterr().err and not (tmp_path / "new").exists()
