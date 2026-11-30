"""
The back-office agent (src/backoffice_agent.py, src/agent_store.py,
src/api/routes_agent.py): it picks the right action for each kind of case,
drafts a message from the audit's facts only, discards a model's output that
breaks a guardrail, never acts on its own, and keeps what people decided.

Synthetic shipments in temporary folders; the language model is a scripted
stand-in (no Ollama, no network).
"""

import json
import sqlite3
import sys
from pathlib import Path

import pytest
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.tools import StructuredTool

PROJECT_ROOT = Path(__file__).resolve().parent.parent

for path in (PROJECT_ROOT, PROJECT_ROOT / "src", PROJECT_ROOT / "tests"):

    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

import backoffice_agent as agent_module  # noqa: E402
import backup  # noqa: E402
from agent_store import AgentStore, AgentStoreError, StaleProposal  # noqa: E402
from backoffice_agent import AgentError, BackOfficeAgent  # noqa: E402
from review_store import ReviewView  # noqa: E402
from test_api import Rig  # noqa: E402
from test_freight_audit import write_contracted_shipment  # noqa: E402

FUEL = "SHJ2026101|freight-fuel-surcharge"
DETENTION = "SHJ2026101|freight-detention-charge"
SHORTAGE = "SHJ2026001|quantity"


@pytest.fixture
def rig(tmp_path):

    result = Rig(tmp_path, "required")
    write_contracted_shipment(result.raw)
    result.state.service.invalidate()

    return result


def scripted(*answers):
    """A chat model that gives these answers in order (dicts are sent as JSON)."""

    return FakeListChatModel(responses=[answer if isinstance(answer, str) else json.dumps(answer) for answer in answers])


class BrokenModel(BaseChatModel):
    """A model service that is down."""

    @property
    def _llm_type(self):
        return "broken"

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        raise ConnectionError("the model service is not reachable")


def steps(proposal, kind):

    return [entry for entry in proposal["trace"] if entry["step"] == kind]


# ============================================================
# Without a model: the policy and the template
# ============================================================

def test_each_kind_of_case_gets_its_action_and_a_message_that_passes_its_own_checks(rig):

    service = rig.state.service
    agent = BackOfficeAgent(service)
    cases = {case["case_key"]: case for case in agent_module.open_cases(service)}

    expected = {
        FUEL: ("charge_over_contract", "dispute_charge"),
        DETENTION: ("charge_not_contracted", "request_supporting_document"),
        SHORTAGE: ("quantity_shortage", "shortage_notice"),
        "SHJ2026001|delivery": ("delivery_delay", "delay_inquiry"),
        "SHJ2026001|invoice": ("invoice_mismatch", "request_invoice_correction"),
        "SHJ2026101|review-invoice": ("other", "escalate_to_person"),
    }

    for key, (kind, action) in expected.items():
        assert cases[key]["kind"] == kind and cases[key]["allowed"][0] == action, key
        proposal = agent.propose(key)
        assert (proposal["kind"], proposal["action"], proposal["decided_by"]) == (kind, action, "policy"), key
        assert proposal["checks"] == [], key

        if action == "escalate_to_person":
            assert proposal["subject"] is None and proposal["body"] is None and proposal["drafted_by"] == "none"
        else:
            assert proposal["shipment_id"] in proposal["subject"] and proposal["shipment_id"] in proposal["body"]
            assert proposal["drafted_by"] == "template"


def test_a_dispute_states_the_audits_amounts_and_cites_both_documents(rig):

    proposal = BackOfficeAgent(rig.state.service).propose(FUEL)
    body = proposal["body"]

    assert "INV-101" in proposal["subject"] and "Swift Lines" in body
    assert all(amount in body for amount in ("200.00", "180.00", "20.00"))
    assert "INVOICE_SHJ-2026-101.pdf p.1 (INVOICE)" in body and "RATE_CONFIRMATION_SHJ-2026-101.pdf p.1 (RATE_CONFIRMATION)" in body

    # It investigated with its tools, in order, before deciding
    assert [entry["tool"] for entry in steps(proposal, "tool")] == ["get_exception", "get_shipment", "get_charge"]
    assert steps(proposal, "decision")[0]["action"] == "dispute_charge"
    assert proposal["facts"]["charge"] == {
        "charge": "Fuel surcharge", "billed": 200.0, "contracted": 180.0, "variance": 20.0, "currency": None,
        "outcome": "DISCREPANCY", "billed_document": "INVOICE_SHJ-2026-101.pdf p.1 (INVOICE)",
        "contract_document": "RATE_CONFIRMATION_SHJ-2026-101.pdf p.1 (RATE_CONFIRMATION)"}


def test_a_shipment_with_a_missing_document_is_a_case_with_a_request(rig):

    service = rig.state.service
    missing = [case for case in agent_module.open_cases(service) if case["kind"] == "missing_document"]
    assert missing, "the sample folder holds an incomplete shipment"

    proposal = BackOfficeAgent(service).propose(missing[0]["case_key"])

    assert proposal["action"] == "request_missing_document" and proposal["checks"] == []
    assert "legible copy" in proposal["body"] and missing[0]["shipment_id"] in proposal["subject"]


def test_no_document_passage_reaches_a_proposal(rig):
    """The agent works from findings, amounts and references: the PDFs' own text stays out."""

    agent = BackOfficeAgent(rig.state.service)

    for case in agent_module.open_cases(rig.state.service):
        text = json.dumps(agent.propose(case["case_key"]))
        assert "Driver held at consignee" not in text and "Payment Terms" not in text, case["case_key"]


def test_a_closed_or_unknown_case_is_refused(rig):

    alice = rig.client("alice")
    assert alice.post(f"/api/exceptions/{SHORTAGE}/actions",
                      json={"action": "dismiss", "note": "The pieces arrived on a second truck."}).status_code == 200

    agent = BackOfficeAgent(rig.state.service)

    with pytest.raises(AgentError, match="dismissed"):
        agent.propose(SHORTAGE)

    with pytest.raises(AgentError):
        agent.propose("NOPE|invoice")

    assert SHORTAGE not in {case["case_key"] for case in agent_module.open_cases(rig.state.service)}


def test_the_tools_are_langchain_tools_and_the_flow_is_a_graph(rig):

    agent = BackOfficeAgent(rig.state.service)

    assert sorted(agent.tools) == ["get_charge", "get_exception", "get_shipment"]
    assert all(isinstance(tool, StructuredTool) and tool.description for tool in agent.tools.values())
    assert {"investigate", "decide", "draft"} <= set(agent.graph.get_graph().nodes)


# ============================================================
# With a model: it chooses and rewords, inside the guardrails
# ============================================================

GOOD_FINDING = ("Invoice INV-101 for shipment SHJ-2026-101 bills the fuel surcharge at 200.00, while the rate "
                "confirmation sets it at 180.00: a difference of 20.00.")
GOOD_REWRITE = {"finding": GOOD_FINDING}


def test_the_model_chooses_among_the_allowed_actions_and_rewords_the_finding_only(rig):

    reference = BackOfficeAgent(rig.state.service).propose(FUEL)
    model = scripted({"action": "dispute_charge", "reason": "The invoice exceeds the contracted fuel surcharge."}, GOOD_REWRITE)
    proposal = BackOfficeAgent(rig.state.service, model=model).propose(FUEL)

    assert (proposal["action"], proposal["decided_by"]) == ("dispute_charge", "model")
    assert proposal["rationale"] == "The invoice exceeds the contracted fuel surcharge."
    assert proposal["drafted_by"] == "model" and proposal["checks"] == []

    # Its wording stands where the template's finding stood; every other part is the template's, word for word
    ours, theirs = reference["body"].split("\n\n"), proposal["body"].split("\n\n")
    assert theirs[1] == GOOD_FINDING and ours[1] != GOOD_FINDING
    assert theirs[:1] + theirs[2:] == ours[:1] + ours[2:] and proposal["subject"] == reference["subject"]
    assert "Until then we will pay the contracted amount." in theirs[2]
    assert "- RATE_CONFIRMATION_SHJ-2026-101.pdf p.1 (RATE_CONFIRMATION)" in theirs[3]


def test_the_model_may_escalate_instead_and_then_no_message_is_written(rig):

    model = scripted({"action": "escalate_to_person", "reason": "The carrier may have a revised agreement."})
    proposal = BackOfficeAgent(rig.state.service, model=model).propose(FUEL)

    assert (proposal["action"], proposal["decided_by"], proposal["body"]) == ("escalate_to_person", "model", None)


@pytest.mark.parametrize("answer", [
    {"action": "pay_in_full", "reason": "It is a small amount."},          # not an action at all
    {"action": "shortage_notice", "reason": "Pieces are missing."},        # an action, but not for this kind of case
    "I think you should call the carrier.",                               # no JSON
])
def test_a_choice_outside_the_allowed_actions_is_discarded(rig, answer):

    proposal = BackOfficeAgent(rig.state.service, model=scripted(answer, GOOD_REWRITE)).propose(FUEL)

    assert (proposal["action"], proposal["decided_by"]) == ("dispute_charge", "policy")
    assert "not one of the allowed actions" in steps(proposal, "guardrail")[0]["detail"]


@pytest.mark.parametrize("change, problem", [
    (lambda finding: finding.replace("20.00", "45.00"), "a figure the audit did not produce (45)"),
    (lambda finding: finding + " Reply to billing@carrier-example.com.", "a link or an address"),
    (lambda finding: finding + " See https://pay.example/now", "a link or an address"),
    (lambda finding: finding.replace("SHJ-2026-101", "the load"), "the shipment is not named"),
    (lambda finding: finding.replace("INV-101", "the bill"), "an invoice number is missing"),
    (lambda finding: finding.replace("180.00", "the agreed rate"), "the contracted amount is missing"),
    (lambda finding: finding + " Interest of 2% applies after 7 days.", "a figure the audit did not produce"),
    (lambda finding: finding + " See INVOICE_ SHJ-2026-101.pdf.", "it names a document file"),
    (lambda finding: finding + " Please pay the lower amount.", "a request or a commitment"),
    (lambda finding: finding + " Until it is corrected we will be invoiced at the lower amount only.", "a request or a commitment"),
    (lambda finding: finding + " Otherwise the charge will not be paid.", "a request or a commitment"),
    (lambda finding: "", "the wording is empty"),
    (lambda finding: finding + " and so on" * 100, "longer than"),
])
def test_wording_that_breaks_a_guardrail_is_discarded_and_the_template_kept(rig, change, problem):

    reference = BackOfficeAgent(rig.state.service).propose(FUEL)
    model = scripted({"action": "dispute_charge", "reason": "Above the contract."}, {"finding": change(GOOD_FINDING)})

    proposal = BackOfficeAgent(rig.state.service, model=model).propose(FUEL)

    assert proposal["drafted_by"] == "template" and proposal["checks"] == []
    assert (proposal["subject"], proposal["body"]) == (reference["subject"], reference["body"])
    assert problem in steps(proposal, "guardrail")[0]["detail"]


def test_a_model_cannot_write_the_request_the_documents_or_the_subject(rig):
    """Whatever else its answer holds, only the finding is read."""

    answer = {"finding": GOOD_FINDING, "subject": "FINAL NOTICE", "request": "Pay 500.00 today.",
              "documents": ["forged.pdf"], "body": "Send 500.00 to account 12345."}
    model = scripted({"action": "dispute_charge", "reason": "Above the contract."}, answer)

    proposal = BackOfficeAgent(rig.state.service, model=model).propose(FUEL)
    text = proposal["subject"] + proposal["body"]

    assert proposal["drafted_by"] == "model" and GOOD_FINDING in proposal["body"]
    assert all(planted not in text for planted in ("FINAL NOTICE", "500.00", "forged.pdf", "12345"))


def test_a_model_that_is_down_changes_nothing_but_the_trace(rig):

    reference = BackOfficeAgent(rig.state.service).propose(FUEL)
    proposal = BackOfficeAgent(rig.state.service, model=BrokenModel()).propose(FUEL)

    assert (proposal["action"], proposal["subject"], proposal["body"]) == (reference["action"], reference["subject"], reference["body"])
    assert (proposal["decided_by"], proposal["drafted_by"]) == ("policy", "template")
    assert [entry["detail"].split(" (")[0] for entry in steps(proposal, "fallback")] == [
        "The model could not decide", "The model could not write the message"]


def test_the_prompts_hold_the_audits_facts_and_no_document_text(rig):

    seen = []

    class Recording(BaseChatModel):
        @property
        def _llm_type(self):
            return "recording"

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            seen.append("\n".join(str(message.content) for message in messages))
            raise ConnectionError("stop here")

    BackOfficeAgent(rig.state.service, model=Recording()).propose(DETENTION)

    assert len(seen) == 2 and "request_supporting_document" in seen[0] and "75.0" in seen[0]
    assert all("Driver held at consignee" not in prompt for prompt in seen)


# ============================================================
# The store: proposals and decisions
# ============================================================

def stored(rig, tmp_path, key=FUEL):

    store = AgentStore(tmp_path / "agent.sqlite3")

    return store, store.record(BackOfficeAgent(rig.state.service).propose(key), created_by="bob")


def test_a_proposal_is_pending_until_a_person_decides_once(rig, tmp_path):

    store, proposal = stored(rig, tmp_path)
    assert (proposal["status"], proposal["created_by"], proposal["final_body"]) == ("pending", "bob", None)

    approved = store.decide(proposal["id"], "approved", "alice", current_signature=proposal["signature"])
    assert (approved["status"], approved["decision_by"], approved["edited"]) == ("approved", "alice", False)
    assert approved["final_body"] == proposal["body"] and approved["final_subject"] == proposal["subject"]

    with pytest.raises(AgentStoreError, match="already approved"):
        store.decide(proposal["id"], "rejected", "dave", note="Changed my mind.")

    with sqlite3.connect(tmp_path / "agent.sqlite3") as connection:
        for statement in ("UPDATE proposals SET final_body = 'rewritten'", "DELETE FROM proposals"):
            with pytest.raises(sqlite3.DatabaseError):
                connection.execute(statement)


def test_an_approval_may_carry_the_persons_own_wording(rig, tmp_path):

    store, proposal = stored(rig, tmp_path)
    approved = store.decide(proposal["id"], "approved", "alice", subject="Fuel surcharge on INV-101",
                            body="Please credit 20.00 on INV-101.", current_signature=proposal["signature"])

    assert approved["edited"] is True and approved["final_body"] == "Please credit 20.00 on INV-101."
    assert approved["body"] == proposal["body"]          # what the agent proposed is kept beside it


def test_a_rejection_needs_a_reason_and_an_escalation_has_nothing_to_approve(rig, tmp_path):

    store, proposal = stored(rig, tmp_path)

    with pytest.raises(AgentStoreError, match="needs a note"):
        store.decide(proposal["id"], "rejected", "alice")

    rejected = store.decide(proposal["id"], "rejected", "alice", note="The carrier already sent a credit note.")
    assert (rejected["status"], rejected["final_body"]) == ("rejected", None)

    _, escalation = stored(rig, tmp_path, "SHJ2026101|review-invoice")
    with pytest.raises(AgentStoreError, match="no message to approve"):
        store.decide(escalation["id"], "approved", "alice")


def test_a_new_proposal_supersedes_the_pending_one_and_a_changed_audit_makes_it_stale(rig, tmp_path):

    store, first = stored(rig, tmp_path)
    second = store.record(BackOfficeAgent(rig.state.service).propose(FUEL), created_by="alice")

    assert store.get(first["id"])["status"] == "superseded" and second["status"] == "pending"
    assert store.latest_by_case()[FUEL]["id"] == second["id"]
    assert store.counts() == {"pending": 1, "approved": 0, "rejected": 0, "superseded": 1}

    with pytest.raises(StaleProposal):
        store.decide(second["id"], "approved", "alice", current_signature="another-signature")

    assert store.get(second["id"])["status"] == "pending"


# ============================================================
# The API
# ============================================================

def test_a_reviewer_asks_for_a_proposal_edits_it_and_the_review_history_records_it(rig):

    bob = rig.client("bob")
    agent_db = Path(rig.locations.agent_path())

    listed = bob.get("/api/agent/cases").json()
    fuel = next(case for case in listed["cases"] if case["case_key"] == FUEL)
    assert fuel["allowed"] == ["dispute_charge", "escalate_to_person"] and fuel["proposal"] is None
    assert not agent_db.exists()                                   # a read creates nothing

    created = bob.post(f"/api/agent/cases/{FUEL}/proposal", json={})
    assert created.status_code == 201, created.text
    proposal = created.json()
    assert (proposal["status"], proposal["action"], proposal["created_by"]) == ("pending", "dispute_charge", "bob")

    again = bob.get("/api/agent/cases").json()
    shown = next(case for case in again["cases"] if case["case_key"] == FUEL)["proposal"]
    assert shown["id"] == proposal["id"] and "trace" not in shown and again["counts"]["pending"] == 1
    assert bob.get(f"/api/agent/proposals/{proposal['id']}").json()["trace"]

    decided = bob.post(f"/api/agent/proposals/{proposal['id']}/decision", json={
        "decision": "approved", "subject": proposal["subject"], "body": proposal["body"] + "\n\nPS: credit note preferred."})
    assert decided.status_code == 200, decided.text
    assert (decided.json()["status"], decided.json()["edited"], decided.json()["noted_in_review_history"]) == ("approved", True, True)

    events = ReviewView(rig.locations.review_db).history(FUEL)
    assert events[-1]["event_type"] == "note" and events[-1]["actor"] == "bob"
    assert f"agent proposal {proposal['id']}" in events[-1]["note"] and "with edits" in events[-1]["note"]

    # Decided once
    assert bob.post(f"/api/agent/proposals/{proposal['id']}/decision", json={"decision": "rejected", "note": "No."}).status_code == 409


def test_the_api_refuses_what_the_rules_refuse(rig):

    bob = rig.client("bob")

    assert bob.post("/api/agent/cases/NOPE|invoice/proposal", json={}).status_code == 404
    assert bob.get("/api/agent/proposals/1").status_code == 404
    assert rig.client().get("/api/agent/cases").status_code == 401

    proposal = bob.post(f"/api/agent/cases/{FUEL}/proposal", json={}).json()
    assert bob.post(f"/api/agent/proposals/{proposal['id']}/decision", json={"decision": "rejected"}).status_code == 422
    assert bob.post(f"/api/agent/proposals/{proposal['id']}/decision", json={"decision": "sent"}).status_code == 422

    # The invoice is corrected meanwhile: the proposal no longer matches the audit
    write_contracted_shipment(rig.raw, fuel_billed="$190.00")
    rig.state.service.invalidate()

    stale = bob.post(f"/api/agent/proposals/{proposal['id']}/decision", json={"decision": "approved"})
    assert stale.status_code == 409 and "new one" in stale.json()["detail"]


def test_asking_with_the_model_unreachable_still_gives_a_checked_proposal(rig, monkeypatch):

    monkeypatch.setattr(agent_module, "local_model", lambda: BrokenModel())

    created = rig.client("bob").post(f"/api/agent/cases/{FUEL}/proposal", json={"use_model": True})

    assert created.status_code == 201
    assert (created.json()["decided_by"], created.json()["drafted_by"], created.json()["checks"]) == ("policy", "template", [])
    assert any(entry["step"] == "fallback" for entry in created.json()["trace"])


def test_the_proposal_store_is_part_of_a_backup(rig, tmp_path):

    rig.client("bob").post(f"/api/agent/cases/{FUEL}/proposal", json={})

    sources = backup.Sources.from_locations(rig.locations, tmp_path / "auth.sqlite3")
    manifest, folder = backup.create_backup(sources, tmp_path / "backups", include_index=False)
    item = manifest["components"]["databases"]["items"]["agent_proposals"]

    assert item["present"] is True and item["tables"]["proposals"] == 1
    assert backup.verify_backup(folder)["databases"]["agent_proposals"] == "ok"
