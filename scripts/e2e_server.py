"""
The server the browser tests run against (frontend/e2e, `npx playwright test`).

    python scripts/e2e_server.py [--port 8123]

Starts the real `src/api/serve.py` on a new temporary folder, with sign-in required and three
accounts (alice and dave: administrators; bob: reviewer; the password is PASSWORD below, a test
value used nowhere else), the two sample shipments already in the document folder, and a stand-in
for the model service (deterministic embeddings, no model loaded). The four synthetic PDFs of a
third shipment are written to frontend/e2e/.incoming for the upload test.

Every LOGIDOC_* setting of the calling environment is dropped and the data folder is a new one in
the system's temporary folder, so the installation's own data, index and databases are never
opened. The folder is left in place when the server stops.

Runs until interrupted, like the server itself; its exit status is the server's.

E2E_DISK_WARNING_MB and E2E_DISK_CRITICAL_MB, when set, are this server's free-space alert thresholds
(only for taking the documentation's pictures on a machine whose disk is nearly full).
"""

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent

for path in (PROJECT_ROOT, PROJECT_ROOT / "src", PROJECT_ROOT / "tests", PROJECT_ROOT / "scripts"):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

PASSWORD = "browser-test-passphrase"
ACCOUNTS = (("alice", "admin"), ("dave", "admin"), ("bob", "reviewer"))
INCOMING = PROJECT_ROOT / "frontend" / "e2e" / ".incoming"


def main(argv=None):

    parser = argparse.ArgumentParser(description="Start the server for the browser tests.")
    parser.add_argument("--port", type=int, default=8123)
    arguments = parser.parse_args(argv)

    from auth import UserStore
    from staging_rehearsal import ModelStandIn, free_port
    from test_freight_audit import write_contracted_shipment

    root = Path(tempfile.mkdtemp(prefix="logidoc_e2e_"))
    raw = root / "data" / "raw"
    raw.mkdir(parents=True)

    for pdf in sorted((PROJECT_ROOT / "tests" / "fixtures").glob("shipment_SHJ-2026-00*/*.pdf")):
        shutil.copy2(pdf, raw / pdf.name)

    shutil.rmtree(INCOMING, ignore_errors=True)
    INCOMING.mkdir(parents=True)
    write_contracted_shipment(INCOMING)

    users = UserStore(root / "data" / "auth.sqlite3")
    for name, role in ACCOUNTS:
        users.create_user(name, PASSWORD, role)

    model_port = free_port()
    models = ThreadingHTTPServer(("127.0.0.1", model_port), ModelStandIn)
    threading.Thread(target=models.serve_forever, daemon=True).start()

    env = {name: value for name, value in os.environ.items() if not name.startswith(("LOGIDOC_", "OLLAMA_"))}
    env.update({
        "LOGIDOC_AUTH_MODE": "required",
        "LOGIDOC_API_HOST": "127.0.0.1",
        "LOGIDOC_API_PORT": str(arguments.port),
        "LOGIDOC_DATA_DIR": str(root / "data"),
        "LOGIDOC_CHROMA_DIR": str(root / "chroma_db"),
        "LOGIDOC_BACKUP_DIR": str(root / "backups"),
        "OLLAMA_HOST": f"http://127.0.0.1:{model_port}",
        "PYTHONIOENCODING": "utf-8",
    })

    # E2E_DISK_WARNING_MB / E2E_DISK_CRITICAL_MB: the test server's free-space alert thresholds. The pictures for
    # the documentation are taken from this server: on a development machine with a nearly full disk they would
    # otherwise show the status "degraded", which says something about that machine and nothing about the screens.
    for name in ("WARNING", "CRITICAL"):
        if os.environ.get(f"E2E_DISK_{name}_MB"):
            env[f"LOGIDOC_ALERT_DISK_{name}_MB"] = os.environ[f"E2E_DISK_{name}_MB"]

    print(f"Browser-test server on http://127.0.0.1:{arguments.port} (synthetic data in {root})", flush=True)

    try:
        return subprocess.call([sys.executable, str(PROJECT_ROOT / "src" / "api" / "serve.py")], cwd=PROJECT_ROOT, env=env)
    except KeyboardInterrupt:
        return 0
    finally:
        models.shutdown()


if __name__ == "__main__":
    sys.exit(main())
