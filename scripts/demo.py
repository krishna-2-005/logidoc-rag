"""
The whole application on sample data, with one command (docs/DEMO_RUNBOOK.md).

    python scripts/demo.py [--port 8000] [--work <new folder>] [--no-sign-in] [--no-browser]

Starts the real server (`src/api/serve.py`) on a new folder holding three synthetic shipments (ten
PDFs: bills of lading, proofs of delivery, invoices and one rate confirmation), then opens the
browser. Two of the shipments have discrepancies, so the audit, the Exception Center and the Agent
Inbox have something to show.

Sign-in is on, with two accounts made for the demo and printed at the start (an administrator and
a reviewer; the password is PASSWORD below, a value for this local demo only: the server listens
on 127.0.0.1). --no-sign-in runs in local mode instead, where nobody signs in.

The language models are optional. When Ollama answers, the documents are uploaded through the API,
so they are indexed and the AI Assistant can search them. When it does not, the documents are
placed in the document folder directly: the audit, the exceptions, the reports and the agent's
template drafts work; the AI Assistant and the agent's model option do not.

Every LOGIDOC_* setting of the calling environment is dropped and the data folder is a new one
(in the system's temporary folder unless --work names it), so the installation's own data, index
and databases are never opened. The folder is left in place when the demo stops.

Needs the built web application (frontend/dist: `cd frontend; npm ci; npm run build`).
"""

import argparse
import http.cookiejar
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
import webbrowser
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent

for path in (PROJECT_ROOT, PROJECT_ROOT / "src", PROJECT_ROOT / "tests"):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

PASSWORD = "logidoc-demo-only"
ACCOUNTS = (("alice", "admin", "administrator"), ("bob", "reviewer", "auditor / reviewer"))
DEFAULT_MODEL_HOST = "http://127.0.0.1:11434"
# The header and value the API requires on anything that changes data (src/api/core.py)
CLIENT_HEADER = {"X-LogiDoc-Client": "web"}


def sample_documents(folder):
    """Writes the ten sample PDFs into folder (created) and returns their paths, sorted."""

    from test_freight_audit import write_contracted_shipment

    folder.mkdir(parents=True, exist_ok=True)

    for pdf in sorted((PROJECT_ROOT / "tests" / "fixtures").glob("shipment_SHJ-2026-00*/*.pdf")):
        shutil.copy2(pdf, folder / pdf.name)

    write_contracted_shipment(folder)

    return sorted(folder.glob("*.pdf"))


def create_accounts(root):

    from auth import UserStore

    users = UserStore(root / "data" / "auth.sqlite3")

    for name, role, _ in ACCOUNTS:
        users.create_user(name, PASSWORD, role)


def server_environment(root, port, sign_in, base=None):
    """The server's environment: the caller's without any LOGIDOC_* setting, plus the demo folder's."""

    env = {name: value for name, value in (os.environ if base is None else base).items() if not name.startswith("LOGIDOC_")}
    env.update({
        "LOGIDOC_AUTH_MODE": "required" if sign_in else "local",
        "LOGIDOC_API_HOST": "127.0.0.1",
        "LOGIDOC_API_PORT": str(port),
        "LOGIDOC_DATA_DIR": str(root / "data"),
        "LOGIDOC_CHROMA_DIR": str(root / "chroma_db"),
        "LOGIDOC_BACKUP_DIR": str(root / "backups"),
        "PYTHONIOENCODING": "utf-8",
    })

    return env


def models_answer(host, timeout=3):
    """Whether the model service answers at host (nothing is loaded by asking)."""

    try:
        with urllib.request.urlopen(host.rstrip("/") + "/api/tags", timeout=timeout) as response:
            return response.status == 200
    except (OSError, ValueError):
        return False


def port_is_free(port):

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def wait_until_up(base, process, seconds=180):
    """True once the server answers its health check; False when it stopped or the time ran out."""

    deadline = time.monotonic() + seconds

    while time.monotonic() < deadline:

        if process.poll() is not None:
            return False

        try:
            with urllib.request.urlopen(base + "/api/health", timeout=3) as response:
                if response.status == 200:
                    return True
        except OSError:
            time.sleep(0.5)

    return False


def multipart(files):
    """(body, content type) of a multipart form with each PDF under the field "files"."""

    boundary = uuid.uuid4().hex
    parts = []

    for file in files:
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="{file.name}"\r\n'
            "Content-Type: application/pdf\r\n\r\n".encode("utf-8") + file.read_bytes() + b"\r\n")

    return b"".join(parts) + f"--{boundary}--\r\n".encode("utf-8"), f"multipart/form-data; boundary={boundary}"


def upload(base, files, sign_in, timeout=600):
    """Uploads the PDFs through the API (as the administrator when sign-in is on). Returns the server's summary."""

    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    if sign_in:
        login = urllib.request.Request(
            base + "/api/auth/login", data=json.dumps({"username": ACCOUNTS[0][0], "password": PASSWORD}).encode("utf-8"),
            headers={"Content-Type": "application/json", **CLIENT_HEADER})
        opener.open(login, timeout=30).close()

    body, content_type = multipart(files)
    request = urllib.request.Request(base + "/api/ingestion/upload", data=body, headers={"Content-Type": content_type, **CLIENT_HEADER})

    with opener.open(request, timeout=timeout) as response:
        return json.load(response)


def main(argv=None):

    parser = argparse.ArgumentParser(description="Run LogiDoc-RAG on sample data.")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--work", type=Path, help="a new folder for the demo's data (default: one in the temporary folder)")
    parser.add_argument("--no-sign-in", action="store_true", help="local mode: nobody signs in")
    parser.add_argument("--no-browser", action="store_true", help="do not open the browser")
    arguments = parser.parse_args(argv)
    sign_in = not arguments.no_sign_in

    if not (PROJECT_ROOT / "frontend" / "dist" / "index.html").is_file():
        print("The web application is not built yet. Run:  cd frontend; npm ci; npm run build", file=sys.stderr)
        return 2

    if not port_is_free(arguments.port):
        print(f"Port {arguments.port} is in use. Stop what uses it, or choose another with --port.", file=sys.stderr)
        return 2

    if arguments.work is None:
        root = Path(tempfile.mkdtemp(prefix="logidoc_demo_"))
    else:
        root = arguments.work.resolve()

        if root.exists() and any(root.iterdir()):
            print(f"{root} is not empty: the demo only starts in a new folder.", file=sys.stderr)
            return 2

        root.mkdir(parents=True, exist_ok=True)

    env = server_environment(root, arguments.port, sign_in)
    with_models = models_answer(env.get("OLLAMA_HOST") or DEFAULT_MODEL_HOST)
    base = f"http://127.0.0.1:{arguments.port}"

    # With the models, the documents go through the upload so that they are indexed; without, straight to the folder
    incoming = sample_documents(root / "incoming" if with_models else root / "data" / "raw")
    (root / "data" / "raw").mkdir(parents=True, exist_ok=True)

    if sign_in:
        create_accounts(root)

    print(f"Starting LogiDoc-RAG on {base} (sample data in {root})", flush=True)
    process = subprocess.Popen([sys.executable, str(PROJECT_ROOT / "src" / "api" / "serve.py")], cwd=PROJECT_ROOT, env=env)

    try:
        if not wait_until_up(base, process):
            print("The server did not start. Its messages are above.", file=sys.stderr)
            return process.poll() or 1

        if with_models:
            print(f"Uploading {len(incoming)} sample documents (they are indexed for the AI Assistant)...", flush=True)

            try:
                summary = upload(base, incoming, sign_in)
                print(f"  indexed: {summary.get('indexed')} of {len(incoming)}", flush=True)
            except (OSError, ValueError) as error:
                # The audit does not need the index: place the documents and say what is missing
                print(f"  The upload did not finish ({type(error).__name__}): the documents are placed without an index.", flush=True)

            for pdf in incoming:
                if not (root / "data" / "raw" / pdf.name).exists():
                    shutil.copy2(pdf, root / "data" / "raw" / pdf.name)
        else:
            print("Ollama is not answering: the AI Assistant and the agent's model option are off. Everything else works.", flush=True)

        print("", flush=True)
        print(f"  Open {base}", flush=True)

        if sign_in:
            for name, _, label in ACCOUNTS:
                print(f"  Sign in as {name} ({label}), password: {PASSWORD}", flush=True)

        print("  Try: Overview, Freight Audit, Exception Center, Agent Inbox (prepare a proposal, then approve it).", flush=True)
        print("  Stop with Ctrl+C.", flush=True)

        if not arguments.no_browser:
            webbrowser.open(base)

        return process.wait()
    except KeyboardInterrupt:
        return 0
    finally:
        if process.poll() is None:
            process.terminate()

            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()

        print(f"The demo's data is left in {root}", flush=True)


if __name__ == "__main__":
    sys.exit(main())
