"""
The back-office agent's proposals and what people decided about them
(docs/BACKOFFICE_AGENT.md).

One SQLite file (agent_proposals.sqlite3 in the data folder), holding for each
proposal: the case, the action the agent chose and why, the message it drafted,
the facts and the trace it worked from, and then the person's decision
(approved as written, approved with edits, or rejected) with their name, the
time and the final text.

Rules, enforced here:
- a case has at most one pending proposal: a new one supersedes it;
- only a pending proposal can be decided, once;
- a decided or superseded proposal is never changed or deleted (triggers), so
  the record of what the agent proposed and what a person approved is kept;
- an approval is refused when the audit changed since the proposal was made
  (another signature of the case): the proposal is regenerated instead.

Nothing here sends a message. "approved" means a person accepted the text; the
store keeps it for them to send. No document text is stored: proposals are made
from the audit's findings, amounts and document references.
"""

import json
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

SCHEMA_VERSION = 1

PENDING = "pending"
APPROVED = "approved"
REJECTED = "rejected"
SUPERSEDED = "superseded"
STATUSES = (PENDING, APPROVED, REJECTED, SUPERSEDED)

MAX_SUBJECT = 300
MAX_BODY = 5000

SCHEMA = """
CREATE TABLE IF NOT EXISTS schema_info (version INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS proposals (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    case_key       TEXT NOT NULL,
    shipment_key   TEXT NOT NULL,
    shipment_id    TEXT NOT NULL,
    kind           TEXT NOT NULL,
    title          TEXT NOT NULL,
    signature      TEXT,
    action         TEXT NOT NULL,
    rationale      TEXT NOT NULL,
    decided_by     TEXT NOT NULL CHECK (decided_by IN ('policy', 'model')),
    subject        TEXT,
    body           TEXT,
    drafted_by     TEXT NOT NULL CHECK (drafted_by IN ('template', 'model', 'none')),
    checks         TEXT NOT NULL DEFAULT '[]',
    facts          TEXT NOT NULL,
    trace          TEXT NOT NULL,
    agent_version  TEXT NOT NULL,
    model          TEXT,
    status         TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'superseded')),
    created_at     TEXT NOT NULL,
    created_by     TEXT NOT NULL,
    decision_at    TEXT,
    decision_by    TEXT,
    decision_note  TEXT,
    final_subject  TEXT,
    final_body     TEXT,
    edited         INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1))
);

CREATE INDEX IF NOT EXISTS proposals_by_case ON proposals (case_key, id);
CREATE INDEX IF NOT EXISTS proposals_by_status ON proposals (status, id);

CREATE TRIGGER IF NOT EXISTS proposals_no_delete BEFORE DELETE ON proposals
BEGIN SELECT RAISE(ABORT, 'agent proposals are never deleted'); END;

CREATE TRIGGER IF NOT EXISTS proposals_decided_once BEFORE UPDATE ON proposals
WHEN OLD.status != 'pending'
BEGIN SELECT RAISE(ABORT, 'a decided proposal is never changed'); END;
"""

JSON_COLUMNS = ("checks", "facts", "trace")


class AgentStoreError(ValueError):
    """A rule of the store was broken (decided twice, stale, text too long...)."""


class StaleProposal(AgentStoreError):
    """The audit changed since the proposal was made."""


def now_text():

    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class AgentStore:

    def __init__(self, path):

        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)

        with closing(self.connect()) as connection, connection:
            connection.executescript(SCHEMA)
            row = connection.execute("SELECT version FROM schema_info").fetchone()
            if row is None:
                connection.execute("INSERT INTO schema_info (version) VALUES (?)", (SCHEMA_VERSION,))
                version = SCHEMA_VERSION
            else:
                version = row[0]

        if version != SCHEMA_VERSION:
            raise AgentStoreError(f"The agent store has schema version {version}; this application reads {SCHEMA_VERSION}.")

    def connect(self):

        connection = sqlite3.connect(self.path, timeout=10)
        connection.row_factory = sqlite3.Row

        return connection

    @staticmethod
    def decode(row):

        data = dict(row)

        for name in JSON_COLUMNS:
            data[name] = json.loads(data[name]) if data.get(name) else []

        data["edited"] = bool(data["edited"])

        return data

    # --------------------------------------------------------
    # Writing
    # --------------------------------------------------------

    def record(self, proposal, created_by, at=None):
        """
        Stores an agent's proposal (backoffice_agent.BackOfficeAgent.propose) as
        pending and supersedes the case's earlier pending one. Returns it.
        """

        at = at or now_text()
        connection = sqlite3.connect(self.path, timeout=10, isolation_level=None)

        try:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute("UPDATE proposals SET status = ?, decision_at = ?, decision_by = ?, decision_note = ? "
                               "WHERE case_key = ? AND status = ?",
                               (SUPERSEDED, at, created_by, "Replaced by a newer proposal.", proposal["case_key"], PENDING))
            cursor = connection.execute(
                "INSERT INTO proposals (case_key, shipment_key, shipment_id, kind, title, signature, action, rationale, "
                "decided_by, subject, body, drafted_by, checks, facts, trace, agent_version, model, status, created_at, created_by) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (proposal["case_key"], proposal["shipment_key"], proposal["shipment_id"], proposal["kind"], proposal["title"],
                 proposal.get("signature"), proposal["action"], proposal["rationale"], proposal["decided_by"],
                 proposal.get("subject"), proposal.get("body"), proposal["drafted_by"], json.dumps(proposal.get("checks") or []),
                 json.dumps(proposal["facts"], default=str), json.dumps(proposal["trace"], default=str),
                 proposal["agent_version"], proposal.get("model"), PENDING, at, created_by))
            connection.execute("COMMIT")
        except BaseException:
            if connection.in_transaction:
                connection.execute("ROLLBACK")
            raise
        finally:
            connection.close()

        return self.get(cursor.lastrowid)

    def decide(self, proposal_id, decision, by, note=None, subject=None, body=None, current_signature=None, at=None):
        """
        A person's decision on a pending proposal: APPROVED (with the text as
        proposed, or their own subject and body) or REJECTED (a note is
        required). current_signature: the case's signature in the audit now;
        when given and different from the proposal's, StaleProposal. Returns
        the decided proposal.
        """

        if decision not in (APPROVED, REJECTED):
            raise AgentStoreError("The decision is approved or rejected.")

        note = (note or "").strip() or None

        if decision == REJECTED and not note:
            raise AgentStoreError("A rejection needs a note saying why.")

        at = at or now_text()
        connection = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        connection.row_factory = sqlite3.Row

        try:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute("SELECT * FROM proposals WHERE id = ?", (proposal_id,)).fetchone()

            if row is None:
                raise AgentStoreError("No such proposal.")

            if row["status"] != PENDING:
                raise AgentStoreError(f"This proposal is already {row['status']}.")

            final_subject = final_body = None
            edited = 0

            if decision == APPROVED:

                if row["body"] is None:
                    raise AgentStoreError("This proposal has no message to approve: the case was escalated to a person.")

                if current_signature is not None and row["signature"] != current_signature:
                    raise StaleProposal("The audit changed since this proposal was made: ask the agent for a new one.")

                final_subject = (subject if subject is not None else row["subject"]).strip()
                final_body = (body if body is not None else row["body"]).strip()

                if not final_subject or not final_body:
                    raise AgentStoreError("An approved message needs a subject and a body.")

                if len(final_subject) > MAX_SUBJECT or len(final_body) > MAX_BODY:
                    raise AgentStoreError(f"The subject is at most {MAX_SUBJECT} characters and the body {MAX_BODY}.")

                edited = int(final_subject != (row["subject"] or "").strip() or final_body != (row["body"] or "").strip())

            connection.execute(
                "UPDATE proposals SET status = ?, decision_at = ?, decision_by = ?, decision_note = ?, final_subject = ?, "
                "final_body = ?, edited = ? WHERE id = ?",
                (decision, at, by, note, final_subject, final_body, edited, proposal_id))
            connection.execute("COMMIT")
        except BaseException:
            if connection.in_transaction:
                connection.execute("ROLLBACK")
            raise
        finally:
            connection.close()

        return self.get(proposal_id)

    # --------------------------------------------------------
    # Reading
    # --------------------------------------------------------

    def get(self, proposal_id):

        with closing(self.connect()) as connection:
            row = connection.execute("SELECT * FROM proposals WHERE id = ?", (proposal_id,)).fetchone()

        return self.decode(row) if row else None

    def list(self, status=None, case_key=None, limit=200):
        """Proposals, newest first, optionally of one status or one case."""

        clauses, parameters = [], []

        if status:
            clauses.append("status = ?")
            parameters.append(status)

        if case_key:
            clauses.append("case_key = ?")
            parameters.append(case_key)

        where = (" WHERE " + " AND ".join(clauses)) if clauses else ""

        with closing(self.connect()) as connection:
            rows = connection.execute(f"SELECT * FROM proposals{where} ORDER BY id DESC LIMIT ?", (*parameters, int(limit))).fetchall()

        return [self.decode(row) for row in rows]

    def latest_by_case(self):
        """{case_key: the newest proposal of the case that is not superseded}."""

        with closing(self.connect()) as connection:
            rows = connection.execute(
                "SELECT * FROM proposals WHERE id IN (SELECT MAX(id) FROM proposals WHERE status != ? GROUP BY case_key)",
                (SUPERSEDED,)).fetchall()

        return {row["case_key"]: self.decode(row) for row in rows}

    def counts(self):

        with closing(self.connect()) as connection:
            found = dict(connection.execute("SELECT status, COUNT(*) FROM proposals GROUP BY status").fetchall())

        return {status: found.get(status, 0) for status in STATUSES}
