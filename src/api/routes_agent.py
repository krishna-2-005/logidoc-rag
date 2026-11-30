"""
The back-office agent over HTTP (docs/BACKOFFICE_AGENT.md).

    GET  /api/agent/cases                         the open cases, each with its latest proposal
    POST /api/agent/cases/{case_key}/proposal     the agent works the case and stores a proposal
    GET  /api/agent/proposals/{id}                one proposal with its facts and trace
    POST /api/agent/proposals/{id}/decision       a person approves (as written or edited) or rejects

Reading needs exceptions.view; asking for a proposal and deciding one need
exceptions.update (the permission of working an exception). The agent never
sends a message and never changes an audit result: an approval records the
final text and a note in the exception's review history.
"""

import logging
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

import agent_store
import authz
import backoffice_agent
from agent_store import AgentStore, AgentStoreError, StaleProposal
from api.core import ApiState, get_state, require
from backoffice_agent import AgentError, BackOfficeAgent
from exception_workflow import ExceptionWorkflow
from review_store import ReviewError

log = logging.getLogger("logidoc.agent")

router = APIRouter(prefix="/api/agent")

View = Depends(require(authz.EXCEPTIONS_VIEW))
Work = Depends(require(authz.EXCEPTIONS_UPDATE))


class AgentProposalRequest(BaseModel):

    use_model: bool = Field(default=False, description="Let the local language model choose among the allowed actions "
                                                       "and reword the message; its output is checked, and discarded if it fails.")


class AgentDecision(BaseModel):

    decision: Literal["approved", "rejected"]
    note: str | None = Field(default=None, max_length=1000)
    subject: str | None = Field(default=None, max_length=agent_store.MAX_SUBJECT)
    body: str | None = Field(default=None, max_length=agent_store.MAX_BODY)


def store_of(state, create=False):
    """The proposal store; None when it does not exist yet and a read must not create it."""

    path = Path(state.locations.agent_path())

    if not create and not path.is_file():
        return None

    return AgentStore(path)


def summary(proposal):
    """A proposal without its facts and trace (the list view)."""

    return {name: value for name, value in proposal.items() if name not in ("facts", "trace")} if proposal else None


@router.get("/cases")
def cases(principal=View, state: ApiState = Depends(get_state)):
    """
    Every open case (unresolved exceptions, shipments with a missing document)
    with the action the policy allows and its latest proposal, if any. A read:
    nothing is written and no model is called.
    """

    if not state.service.has_documents():
        return {"cases": [], "counts": {status: 0 for status in agent_store.STATUSES}, "actions": backoffice_agent.ACTIONS}

    store = store_of(state)
    latest = store.latest_by_case() if store else {}
    found = backoffice_agent.open_cases(state.service, view=state.service.review_view())

    return {
        "cases": [{**case, "proposal": summary(latest.get(case["case_key"]))} for case in found],
        "counts": store.counts() if store else {status: 0 for status in agent_store.STATUSES},
        "actions": backoffice_agent.ACTIONS,
    }


@router.post("/cases/{case_key:path}/proposal", status_code=201)
def propose(case_key: str, body: AgentProposalRequest, principal=Work, state: ApiState = Depends(get_state)):
    """
    The agent works one case: it reads the facts with its tools, chooses an
    allowed action, drafts the message and checks it. The proposal is stored
    as pending (replacing the case's earlier pending one) and returned with
    its trace. 404 when the case does not exist or is closed.
    """

    agent = BackOfficeAgent(state.service, model=backoffice_agent.local_model() if body.use_model else None)

    try:
        proposal = agent.propose(case_key)
    except AgentError as error:
        raise HTTPException(status_code=404, detail=str(error)) from None

    return store_of(state, create=True).record(proposal, created_by=principal.username)


@router.get("/proposals/{proposal_id}")
def proposal_detail(proposal_id: int, principal=View, state: ApiState = Depends(get_state)):

    store = store_of(state)
    found = store.get(proposal_id) if store else None

    if found is None:
        raise HTTPException(status_code=404, detail="No such proposal.")

    return found


def current_signature(state, proposal):
    """The case's signature in the audit now; None when the case is no longer there."""

    key = proposal["case_key"]

    if key.endswith("|" + backoffice_agent.MISSING_SUFFIX):
        entry = next((entry for entry in state.service.completeness()["shipments"]
                      if entry["shipment_key"] == proposal["shipment_key"]), None)
        return "missing:" + ",".join(sorted(entry["missing"])) if entry and entry.get("missing") else None

    found = next((item for item in state.service.exceptions() if item["exception_key"] == key), None)

    return found["signature"] if found else None


def note_in_review_history(state, principal, proposal, text):
    """The decision as a note on the exception (its review history). False when the case is not an exception."""

    key = proposal["case_key"]

    if key.endswith("|" + backoffice_agent.MISSING_SUFFIX):
        return False

    item = next((item for item in state.service.exceptions(record=True) if item["exception_key"] == key), None)

    if item is None:
        return False

    try:
        ExceptionWorkflow(state.service.review_store()).add_note(principal, item, text, (proposal["facts"] or {}).get("documents") or ())
        return True
    except (ReviewError, authz.PermissionDenied) as error:
        log.warning("The agent decision could not be noted in the review history (%s).", type(error).__name__)
        return False


@router.post("/proposals/{proposal_id}/decision")
def decide(proposal_id: int, body: AgentDecision, principal=Work, state: ApiState = Depends(get_state)):
    """
    A person's decision on a pending proposal. approved: the message as
    proposed, or with the subject and body given (the person's own wording is
    kept as the final text). rejected: a note is required. 409 when the
    proposal was already decided, or the audit changed since it was made.
    Nothing is sent: the approved text is kept for the person to send.
    """

    store = store_of(state)
    found = store.get(proposal_id) if store else None

    if found is None:
        raise HTTPException(status_code=404, detail="No such proposal.")

    signature = current_signature(state, found) if body.decision == agent_store.APPROVED else None

    if body.decision == agent_store.APPROVED and signature is None:
        raise HTTPException(status_code=409, detail="The audit no longer detects this case: there is nothing to send.")

    try:
        decided = store.decide(proposal_id, body.decision, principal.username, note=body.note, subject=body.subject,
                               body=body.body, current_signature=signature)
    except StaleProposal as error:
        raise HTTPException(status_code=409, detail=str(error)) from None
    except AgentStoreError as error:
        status = 409 if "already" in str(error) else 422
        raise HTTPException(status_code=status, detail=str(error)) from None

    label = backoffice_agent.ACTIONS.get(decided["action"], decided["action"])
    text = (f"Carrier message approved{' with edits' if decided['edited'] else ''} (agent proposal {proposal_id}): {label}"
            if body.decision == agent_store.APPROVED
            else f"Agent proposal {proposal_id} rejected: {decided['decision_note']}")

    return {**decided, "noted_in_review_history": note_in_review_history(state, principal, decided, text[:1900])}
