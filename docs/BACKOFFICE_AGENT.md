# The back-office agent

The audit finds problems: a charge above its contract, an accessorial nobody agreed to, a shortage, a late
delivery, an invoice that does not add up, a document that never arrived. Somebody then has to act on each one,
and most of the time that means writing to the carrier. The back-office agent does that preparation: for one
open case it gathers the facts, chooses what to do, drafts the message, checks its own draft and stops. A person
approves the draft, edits it or rejects it.

**It prepares; it never acts.** It sends nothing, it changes no audit result and it closes no exception.

Code: `src/backoffice_agent.py` (the agent), `src/agent_store.py` (proposals and decisions),
`src/api/routes_agent.py` (the API). Tests: `tests/test_backoffice_agent.py`.

## 1. What happens to one case

```
            ┌─────────────┐     ┌──────────┐     ┌──────────┐     ┌──────────┐     ┌────────────────────┐
 a case ──► │ investigate │ ──► │  decide  │ ──► │  draft   │ ──► │  check   │ ──► │ awaiting approval  │
            └─────────────┘     └──────────┘     └──────────┘     └──────────┘     └────────────────────┘
             tools read the      the policy       a template       guardrails        a person approves,
             audit: exception,   lists the        from the         on the wording    edits or rejects;
             shipment, charge    allowed          facts; a model   and the whole     the decision is a
                                 actions; a       may reword the   message           note in the review
                                 model may        finding only                       history
                                 pick one
```

The flow is a [LangGraph](https://langchain-ai.github.io/langgraph/) state graph (`investigate → decide → draft`,
the check being part of the draft step). The facts come through three LangChain tools:

| Tool | Returns |
|---|---|
| `get_exception` | The finding, its financial impact, its review state and the documents it cites |
| `get_shipment` | Carrier, route, invoice numbers, which document types are on file and which are missing |
| `get_charge` | One invoice charge as the freight audit compared it: billed, contracted, variance, and the two source documents |

Which tools a kind of case needs is fixed in code, so no fact depends on a model remembering to ask for it. Every
call, with its arguments and its result, is recorded in the proposal's trace.

## 2. What it may decide

The actions a case allows come from a policy table, not from the model. The first action is the default.

| Kind of case | Allowed actions |
|---|---|
| A charge billed above the contract | `dispute_charge`, `escalate_to_person` |
| A charge that is not on the rate confirmation | `request_supporting_document`, `dispute_charge`, `escalate_to_person` |
| Fewer pieces delivered than shipped | `shortage_notice`, `escalate_to_person` |
| Delivered late | `delay_inquiry`, `escalate_to_person` |
| An invoice that does not add up | `request_invoice_correction`, `escalate_to_person` |
| A required document is missing | `request_missing_document`, `escalate_to_person` |
| Anything else | `escalate_to_person` |

Escalating is an action: the agent then writes no message and says the case needs a person. A case it does not
recognise is always escalated.

## 3. The language model is optional and boxed in

Without a model the agent takes the policy's default action and the template's message. That is the default of
the API, it is deterministic, and it needs nothing running.

With a model (`"use_model": true`; the local Ollama model, through the project's own bounded client) the model
does two things, each inside a fence:

1. **It chooses among the allowed actions and gives a one-sentence reason.** A choice that is not in the list for
   this kind of case is discarded, and the default is taken.
2. **It rewords one paragraph: the statement of what the audit found.** The subject, the request to the carrier
   (what is asked, what is paid meanwhile, what is reserved), the list of documents and the closing are fixed text
   assembled by the application. Whatever else the model's answer holds is not read.

The model's paragraph is used only if every check passes:

| Check | Why |
|---|---|
| The shipment is named, and the invoice number wherever the template names it | The carrier must be able to find the case |
| Every figure in it is one the audit produced | No invented amount, date, percentage or deadline |
| The billed, contracted and variance amounts the case turns on are all stated | A reworded dispute must still say what is disputed |
| No link, e-mail address or document file name | Documents are listed by the application, exactly as the audit cites them |
| It asks, promises and threatens nothing | Commitments belong to the fixed request, which a person can read once and trust |
| One paragraph, at most 600 characters | A message stays a message |

A paragraph that fails is discarded for the template's, and the trace says which check failed. If the model is
unreachable or slow, the agent continues without it and the trace says so. Either way the finished message goes
through the checks once more as a whole before it is shown.

No document text enters a prompt or a message: the model sees the audit's findings, amounts and document
references only.

## 4. A person decides

A proposal is stored as **pending** (`data/agent_proposals.sqlite3`) with its facts and its trace.

| Rule | Enforced by |
|---|---|
| A case has at most one pending proposal: a new one supersedes it | `AgentStore.record`, one transaction |
| A pending proposal is decided once: approved (as written, or with the person's own subject and body) or rejected with a reason | `AgentStore.decide` |
| A decided or superseded proposal is never changed or deleted | Database triggers |
| An approval is refused when the audit changed since the proposal was made (a corrected invoice, a new document) | The case's signature is compared at approval; the answer is 409 |
| An escalation has no message, so there is nothing to approve | `AgentStore.decide` |
| What the agent proposed is kept beside what the person approved | Separate columns; `edited` says whether they differ |

A decision is also written as a note in the exception's review history, by the person who decided, so the trail of
the exception shows that a carrier message was approved (or the proposal rejected, and why). Approving does not
send the message and does not resolve the exception: sending is the person's step, in their own mail system.

The store is part of every backup and restore, and is git-ignored.

## 5. In the web application

The *Agent Inbox* page (menu: Audit) is where a person works the proposals. It needs the permission to see
exceptions; preparing and deciding need the permission to work them.

- **The cases**, by stage: to prepare, awaiting your decision, decided. An open exception in the Exception Center
  links to its case.
- **Prepare a proposal** runs the agent on the selected case. A checkbox lets the local model choose the action
  and reword the finding; it is off by default.
- **The proposal** shows the action and why, whether the policy or the model chose it, whether the checks
  passed, each step the agent took (with what each tool returned, one click away), the facts and documents it
  used, and the draft.
- **The draft is editable.** *Approve as written* sends only the decision; once the text is changed the button
  reads *Approve with my edits* and the person's text is what is approved. *Reject* asks for a reason.
- **After approval** the message is read-only with a *Copy the message* button, and the page says that nothing
  was sent. If the audit changed meanwhile, the refusal is shown with a button to prepare a new proposal.

![An approved proposal: the steps, the facts, and the message to copy](images/agent-inbox-approved.png)

## 6. API

Both `/api/agent/...` and `/api/v1/agent/...`. Permissions are those of working an exception.

| Operation | Permission | What it does |
|---|---|---|
| `GET /api/agent/cases` | `exceptions.view` | The open cases with their allowed actions and latest proposal. A read: it writes nothing and calls no model |
| `POST /api/agent/cases/{case_key}/proposal` | `exceptions.update` | The agent works the case; the proposal is stored as pending. Body: `{"use_model": false}`. 404 for an unknown or closed case |
| `GET /api/agent/proposals/{id}` | `exceptions.view` | One proposal with its facts and trace |
| `POST /api/agent/proposals/{id}/decision` | `exceptions.update` | `{"decision": "approved" \| "rejected", "note", "subject", "body"}`. 409 when already decided or stale |

Asking for a proposal shares the assistant's rate limit (20 a minute per session).

A case key is an exception's key (`SHJ2026101|freight-fuel-surcharge`), or `<shipment key>|missing-documents`.

## 7. Example

The audit: on invoice INV-101 the fuel surcharge is 200.00, and the rate confirmation says 180.00. The proposal
(template wording, no model):

```
Subject: Shipment SHJ-2026-101, invoice INV-101: Fuel surcharge billed above the rate confirmation

Hello Swift Lines team,

On invoice INV-101 for shipment SHJ-2026-101, Fuel surcharge is billed at 200.00. The rate confirmation for
this shipment sets it at 180.00, a difference of 20.00.

Please issue a corrected invoice, or a credit note for 20.00. Until then we will pay the contracted amount.

Documents referenced:
- INVOICE_SHJ-2026-101.pdf p.1 (INVOICE)
- RATE_CONFIRMATION_SHJ-2026-101.pdf p.1 (RATE_CONFIRMATION)

Thank you,
Freight Audit Team
```

Its trace: `get_exception`, `get_shipment`, `get_charge`, then the decision (`dispute_charge`, by the policy),
then the draft (template, checks passed).

## 8. What was verified, and how

- **Automated (35 tests, scripted models, no network):** the right action for each kind of case; the amounts and
  both documents in a dispute; closed and unknown cases refused; each guardrail, with a model answer built to
  break it; a model that is down; nothing but the finding read from a model's answer; the store's rules, including
  the triggers; the API with a reviewer's session; the stale check after a corrected invoice; the note in the
  review history; that reading the cases creates no file; that the store is backed up and verifies.
- **Automated, the page (14 tests in a simulated browser):** preparing with and without the model; the steps,
  facts and checks shown; approving as written and with edits; a rejection needing its reason; the refusal after
  the audit changed; an escalation offering nothing to approve; a read-only role; the stages; the menu entry.
- **Automated, a real browser (Microsoft Edge, the built application, the real server, synthetic data):** a
  reviewer opens an exception, follows its link to the case in the Agent Inbox, prepares a proposal for the charge
  billed above its contract, sees the amounts, the steps and the passed checks, and approves it; the server
  refuses a second decision, and the exception's history shows the approval.
- **By hand, once, with the real local model** (`nemotron-3-nano:4b` through Ollama, synthetic shipments, this
  development machine): three cases. The model chose the policy's action each time. Its wording was used for two;
  for the third it returned no usable paragraph, and the template was kept. A proposal took 6 to 11 seconds once
  the model was loaded (the first call, which loads it, took about two minutes). An earlier version let the model
  reword the whole message: in that trial it garbled a document name and changed the meaning of a commitment,
  which is why it now rewords the finding only.

That hand trial is three cases, not a measurement of quality.

## 9. What it does not do

- It does not send e-mail or call any outside system. There is no mail integration.
- It does not resolve, dismiss or reassign an exception, and it does not change an amount.
- It does not read the documents itself: it relies on the audit, so a wrong extraction gives a wrong (but
  consistent and cited) draft. The person approving sees the cited documents.
- It does not check a person's edits: the approved text is the approver's responsibility, and both texts are kept.
- It does not know the carrier's address or contact, and never writes one.
- The model's judgement was not evaluated beyond the hand trial above. With a small local model, expect it to
  pick the default action almost always; the value of the model step is the rewording and the reason.
