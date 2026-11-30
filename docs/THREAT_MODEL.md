# Threat model

What LogiDoc-RAG protects, from whom, how, and what is left. It covers release `1.1.0-rc.1` as deployed by
[RELEASE_RUNBOOK.md](RELEASE_RUNBOOK.md): one server process behind an HTTPS reverse proxy.

It is a design review by the author, not an independent assessment. A penetration test is still open
([RELEASE_ACCEPTANCE_CHECKLIST.md](RELEASE_ACCEPTANCE_CHECKLIST.md), item 3a).

## 1. Assets

| Asset | Where | Why it matters |
|---|---|---|
| Document text | PDFs in `raw/`, the search index, the text cache, the archive and quarantine | Commercial terms, names, addresses, amounts |
| Audit results and history | `audit_history.sqlite3` | The record of what was audited and found; evidence in a dispute |
| Review decisions and corrections | `audit_reviews.sqlite3`, `extractions.sqlite3` | Who decided what, and why; they change what the audit reads |
| Accounts and sessions | `auth.sqlite3` | Password hashes, session token hashes |
| Webhook signing key, integration credentials, alert URL | The server's environment only | They authenticate the application to other systems |
| Backups | `LOGIDOC_BACKUP_DIR` | A full copy of everything above except the secrets and the cache |

## 2. Actors

| Actor | Can do | Assumed |
|---|---|---|
| Anonymous internet user | Reach the proxy | Hostile |
| Reviewer | Read all audit data; work exceptions; propose corrections; download reports | Honest but may err; the account may be stolen |
| Administrator | Everything in the application: upload, approve, record, manage accounts and integrations | Trusted, but one administrator alone must not be able to change audited values |
| Host user or operator | Read and write the files on the server | Trusted; the application cannot defend against them |
| A document | Carries text chosen by a third party | Untrusted input |
| A webhook receiver or integrated system | Receives events; returns data | Partly trusted; may be compromised |

## 3. Trust boundaries

```
internet --1--> proxy (TLS) --2--> application --3--> disk (data, index, cache, backups)
                                        |--4--> Ollama (loopback)
                                        `--5--> webhook receivers, integrated systems
```

## 4. Threats and controls

"Tested" names the automated test that proves the control. Residual risk is what remains.

### Boundary 1 and 2: the internet, the proxy and the API

| Threat | Control | Tested | Residual |
|---|---|---|---|
| Reading data without an account | Every operation except five needs a session (health, readiness, session state, sign-in, sign-out) | `test_api_authorization.py`, all 130 operations | None known |
| A reviewer doing an administrator's work | A permission on every operation, checked before the request is read | The same, as a reviewer | Both roles read every shipment by design: there is no per-shipment access control |
| Password guessing | Account lockout (5 failures, 15 minutes); 10 failed sign-ins a minute per client address; scrypt hashes; 12-character minimum | `test_api.py`, `test_rate_limit.py` | No second factor |
| A stolen session cookie | HttpOnly, Secure, SameSite=Strict; 30-minute idle and 8-hour lifetime; sign-out and deactivation end it server-side; only a hash of the token is stored | `test_api.py` | A cookie stolen from a compromised browser works until it expires |
| Cross-site request forgery | Every change needs a custom header; SameSite=Strict; CORS limited to listed origins | `test_api_authorization.py` | None known |
| A forged client address to escape limits or logs | `X-Forwarded-For` is trusted from the proxy only, right-most address; `*` is refused in production | `test_rate_limit.py` | A proxy that appends instead of replacing, with a wide trust list, would weaken it |
| Host header attacks | Trusted host names only | `test_production_config.py` | None known |
| Flooding expensive operations | Rate limits per session on downloads, jobs, the assistant, uploads and account changes; body size limits | `test_rate_limit.py` | Limits are per process and reset on restart; no protection against a volumetric attack, which is the proxy's and the network's job |
| Clickjacking, content sniffing, script injection | `X-Frame-Options: DENY`, `nosniff`, a Content-Security-Policy without inline scripts; React escapes output | `test_api.py`, `test_production_config.py` | Inline styles are allowed by the policy |
| Information in errors | No stack trace, path or setting value in any answer; readiness uses status words only | `test_api.py`, `test_readiness.py` | None known |
| Interactive API documentation exposing the surface | Off in production | The staging rehearsal | The contract is published in the repository anyway |

### Uploaded documents

| Threat | Control | Tested | Residual |
|---|---|---|---|
| A file that is not a PDF, or is oversized | Validated before it is stored; size and count limits; rejected files are quarantined with a reason | `test_ingestion_reliability.py`, `test_api.py` | None known |
| A PDF crafted to exploit the parser | PyMuPDF is pinned and audited for known vulnerabilities in CI; only text is read, nothing is rendered or executed; only administrators upload | `pip-audit` in CI | **An unknown parser vulnerability would run in the server process.** There is no sandbox |
| Path traversal through a file name | Names are chosen from the server's own listing; no route takes a path | `test_api.py` | None known |
| Text that instructs the assistant (prompt injection) | The assistant answers from the audit's structured results with citations; its text is labelled as generated and never changes an audit result; injection cases are in the evaluation suite | `evaluate_assistant.py` in CI | A crafted document can still make a generated answer misleading. Verified findings are unaffected |
| A document field that instructs the back-office agent (a crafted carrier name or finding reaching its prompt) | The model can only pick one of the actions the policy allows for the case and reword one paragraph; wording with a figure the audit did not produce, a link, an address, a document name or a commitment is discarded; the request, the documents and the subject are fixed text; nothing is sent and a person approves every message | `test_backoffice_agent.py` | A reworded paragraph can still be misleading in words alone: the approver reads it. The model's judgement was tried by hand on three cases only |
| Formulas in text reaching a spreadsheet | Every CSV cell is neutralised | `test_reporting.py`, `test_exceptions_csv.py` | None known |

### Integrity of the audit

| Threat | Control | Tested | Residual |
|---|---|---|---|
| One person changing an audited value | A correction needs a second administrator; the proposer cannot approve | `test_line_item_corrections.py`, `test_end_to_end_workflow.py` | Two colluding administrators, or one person holding two accounts |
| Rewriting a recorded audit | History tables refuse UPDATE and DELETE; a re-audit is a new run that supersedes, never replaces | `test_end_to_end_workflow.py` | **Someone with write access to the database file can rewrite it undetected.** Only review events and correction decisions are hash-chained; a chain over the whole history is deferred |
| Silently changing review history | Append-only, hash-chained events; an administrator can verify the chain | `test_exception_workflow.py` | The same file-level caveat: the chain can be recomputed by someone who rewrites the whole file |
| A read changing state | Read requests never write the review database | `test_read_only_requests.py` | None known |
| An upgrade corrupting data | Upgrades run only at startup with a fresh verified backup; rehearsed on copies | `test_migration_guard.py` | Upgrades are forward-only: recovery is a restore |

### Boundary 3: the disk

| Threat | Control | Tested | Residual |
|---|---|---|---|
| Another local user reading documents, the cache or the databases | Owner-only permissions on POSIX for the cache; documented permissions for the data folder | `test_page_cache_security.py` (POSIX only) | **Unverified on any host.** On Windows nothing restricts the folder until the operator sets its access control list |
| A stolen disk or snapshot | Disk encryption is recommended | Not checked by the application | Without it, everything on disk is readable |
| Removed documents lingering | Cache entries are removed and overwritten at the next audit; documents are archived, not deleted | `test_page_cache_security.py` | **The archive keeps removed documents**, and the search index and backups keep their text until they are rebuilt or expire |
| Secrets leaking into files | Secrets live in the environment only; they are never logged, stored or backed up | The staging rehearsal searches the log | The environment file itself must be protected by the operator |
| A lost or damaged data folder | Verified backups, scheduled verification, restore drills | `test_backup_*.py` | A backup on the same disk as the data protects against mistakes, not against disk failure |

### Boundary 4 and 5: Ollama and outbound calls

| Threat | Control | Tested | Residual |
|---|---|---|---|
| The model service reached from outside | It listens on loopback and is never published | Deployment documents | Depends on the host's configuration |
| Server-side request forgery through a webhook or integration address | Only public HTTPS destinations in production; loopback, private and link-local addresses refused; the connection is pinned to the address that was checked, so a second DNS answer cannot redirect it | `test_webhooks.py`, the staging rehearsal | Tested with a stand-in resolver, not with real DNS |
| A forged or replayed webhook | Each delivery is signed with a timestamp and an event ID; receivers verify | `test_webhooks.py` | The receiver must actually verify |
| Data leaving through a webhook | Events carry identifiers, statuses and amounts, by design never document text | Not by a dedicated test | Amounts and shipment identifiers do leave |
| A compromised integrated system sending bad records | Imported records are validated, and a difference from the documents is a decision for an administrator, with a reason | `test_tms_integration.py` | Only a synthetic adapter exists: no real system has been connected |

## 5. Highest residual risks

1. **No independent security test.** Everything above was written and tested by the same author.
2. **Host permissions and disk encryption are unverified.** Document text sits in the documents, the index, the
   cache, the archive and the backups.
3. **An unknown PDF parser vulnerability** would run inside the server. Mitigations today: administrators only
   upload, and the dependency is pinned and audited.
4. **The audit history is not tamper-evident** against someone who can write the database file.
5. **No second factor** for sign-in, and no per-shipment access control.
6. **Not yet run behind real TLS and a real proxy.**

## 6. Out of scope

Physical access to the server; the operating system's and the provider's own security; denial of service at the
network level; the security of browsers and of the people using them.

## 7. Keeping this current

Review this document when an operation, a role, a data store or an outbound destination is added, and before
each release. The permission inventory ([API_PERMISSIONS.md](API_PERMISSIONS.md)) is generated from the code and
fails CI when it is out of date; this document is not, and has to be read.
