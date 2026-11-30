"""
The back-office agent: for one open case it investigates with tools, decides
what to do, drafts the message to the carrier, checks its own draft, and stops
for a person. It never sends anything and never changes an audit result
(docs/BACKOFFICE_AGENT.md).

A case is something the audit found that a back-office clerk would act on: an
unresolved exception (a charge billed above its contract, an accessorial that is
not on the rate confirmation, a shortage, a late delivery, an invoice that does
not add up) or a shipment with a required document missing.

The flow is a LangGraph graph over LangChain tools:

    investigate   calls the tools that read the case from the audit (the
                  exception, the shipment, the charge, the missing documents).
                  Which tools a kind of case needs is fixed, so no fact is left
                  to chance; every call is recorded in the trace.
    decide        the actions this kind of case allows come from POLICY. With a
                  language model, the model chooses one of them and says why;
                  a choice outside the allowed ones is discarded. Without a
                  model, or when it fails, the policy's first action is taken.
    draft         a message is written from the facts by a fixed template, in
                  parts: what the audit found, what is asked of the carrier,
                  the documents, the closing. With a model, the model may
                  reword one part only, the finding. What is asked, promised
                  or reserved, and the list of documents, are never written by
                  a model.
    check         the guardrails (check_finding, check_draft): the shipment
                  and the invoice are named, every figure is one the audit
                  produced, the amounts in question are stated, no address,
                  link or document name was added, nothing is asked or
                  promised outside the fixed request, the length is bounded.
                  A model's wording that fails is discarded for the
                  template's, and the trace says why.

The result is a proposal "awaiting approval" (agent_store.AgentStore): a person
approves it as written, edits it, or rejects it. Escalation is an action too:
some cases get no message, only the advice to look.

The model is any LangChain chat model. LocalChatModel wraps the project's own
bounded Ollama client (model_client: time limits, classified failures), so the
agent runs offline; the tests use scripted models. Document text never enters a
prompt or a message: the agent works from the audit's own findings, amounts and
document references.
"""

import json
import re
from typing import Any, TypedDict

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.tools import StructuredTool
from langgraph.graph import END, START, StateGraph

import audit_analytics as analytics

AGENT_VERSION = "backoffice-agent-1"

# Actions
DISPUTE_CHARGE = "dispute_charge"
REQUEST_SUPPORT = "request_supporting_document"
SHORTAGE_NOTICE = "shortage_notice"
DELAY_INQUIRY = "delay_inquiry"
INVOICE_CORRECTION = "request_invoice_correction"
REQUEST_DOCUMENT = "request_missing_document"
ESCALATE = "escalate_to_person"

ACTIONS = {
    DISPUTE_CHARGE: "Dispute the amount billed above the contract with the carrier.",
    REQUEST_SUPPORT: "Ask the carrier for the authorization or proof behind a charge that is not on the rate confirmation.",
    SHORTAGE_NOTICE: "Notify the carrier of the shortage and ask where the missing pieces are.",
    DELAY_INQUIRY: "Ask the carrier for the reason of the late delivery.",
    INVOICE_CORRECTION: "Ask the carrier for a corrected invoice.",
    REQUEST_DOCUMENT: "Ask the carrier for the missing document.",
    ESCALATE: "No message: a person has to look at this case.",
}

# Case kinds, and the actions each allows (the first is the default)
CHARGE_OVER_CONTRACT = "charge_over_contract"
CHARGE_NOT_CONTRACTED = "charge_not_contracted"
SHORTAGE = "quantity_shortage"
DELAY = "delivery_delay"
INVOICE_MISMATCH = "invoice_mismatch"
MISSING_DOCUMENT = "missing_document"
OTHER = "other"

POLICY = {
    CHARGE_OVER_CONTRACT: (DISPUTE_CHARGE, ESCALATE),
    CHARGE_NOT_CONTRACTED: (REQUEST_SUPPORT, DISPUTE_CHARGE, ESCALATE),
    SHORTAGE: (SHORTAGE_NOTICE, ESCALATE),
    DELAY: (DELAY_INQUIRY, ESCALATE),
    INVOICE_MISMATCH: (INVOICE_CORRECTION, ESCALATE),
    MISSING_DOCUMENT: (REQUEST_DOCUMENT, ESCALATE),
    OTHER: (ESCALATE,),
}

MISSING_SUFFIX = "missing-documents"
CLOSED = ("resolved", "dismissed", "waived")
MAX_DRAFT = 1800
DOCUMENT_NAMES = {"BOL": "bill of lading", "POD": "proof of delivery", "INVOICE": "invoice",
                  "RATE_CONFIRMATION": "rate confirmation"}

NUMBER = re.compile(r"\d[\d,]*(?:\.\d+)?")


class AgentError(ValueError):
    """The case does not exist, or is not one the agent works on."""


# ============================================================
# The model (optional): the project's bounded Ollama client as a LangChain chat model
# ============================================================

class LocalChatModel(BaseChatModel):
    """The local Ollama model through model_client.chat (time limits and classified failures)."""

    model: str

    @property
    def _llm_type(self):
        return "logidoc-ollama"

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):

        import model_client

        roles = {SystemMessage: "system", HumanMessage: "user", AIMessage: "assistant"}
        sent = [{"role": roles.get(type(message), "user"), "content": str(message.content)} for message in messages]
        reply = model_client.chat(self.model, sent)

        return ChatResult(generations=[ChatGeneration(message=AIMessage(content=str(reply["message"]["content"])))])


def local_model():

    import config

    return LocalChatModel(model=config.LLM_MODEL)


# ============================================================
# Cases
# ============================================================

def case_kind(exception):
    """The kind of case an exception is (a POLICY key)."""

    category = str(exception.get("category") or "")
    impact = exception.get("financial_impact") or {}

    if category.startswith("Freight audit:"):
        if exception.get("audit_outcome") == "DISCREPANCY" and impact.get("basis") == "billed above the contract":
            return CHARGE_OVER_CONTRACT
        if impact.get("basis") == "billed and waiting for a decision":
            return CHARGE_NOT_CONTRACTED
        return OTHER

    return {"Quantity shortage": SHORTAGE, "Delivery delay": DELAY, "Invoice mismatch": INVOICE_MISMATCH}.get(category, OTHER)


def open_cases(service, view=None):
    """
    [{case_key, kind, shipment_id, shipment_key, title, severity, allowed}] for
    every unresolved detected exception and every shipment with a required
    document missing, in a stable order.
    """

    cases = []

    for exception in service.exceptions(view=view):

        if exception.get("review_status") in CLOSED:
            continue

        kind = case_kind(exception)
        cases.append({
            "case_key": exception["exception_key"], "kind": kind, "shipment_id": exception["shipment_id"],
            "shipment_key": exception["shipment_key"], "title": exception["category"],
            "summary": exception["description"], "severity": exception.get("severity"), "allowed": list(POLICY[kind]),
        })

    for entry in service.completeness()["shipments"]:

        if entry.get("missing"):
            cases.append({
                "case_key": f"{entry['shipment_key']}|{MISSING_SUFFIX}", "kind": MISSING_DOCUMENT,
                "shipment_id": entry["shipment_id"], "shipment_key": entry["shipment_key"],
                "title": "Missing documents", "summary": "Missing: " + ", ".join(entry["missing"]) + ".",
                "severity": "MEDIUM", "allowed": list(POLICY[MISSING_DOCUMENT]),
            })

    return sorted(cases, key=lambda case: case["case_key"])


# ============================================================
# Tools (LangChain): everything the agent may read
# ============================================================

def references(evidence):
    """The document references of an exception's evidence (file, page, type), never the passages."""

    return sorted({reference for reference in map(analytics.evidence_reference, evidence or []) if reference})


def build_tools(service):
    """The agent's tools over one AuditService. Each returns plain facts from the audit; none changes anything."""

    def get_exception(exception_key: str) -> dict:
        """An exception the audit detected: its category, finding, amount at stake and document references."""

        found = next((item for item in service.exceptions() if item["exception_key"] == exception_key), None)

        if found is None:
            raise AgentError("The audit does not detect this exception (any more).")

        return {
            "exception_key": found["exception_key"], "shipment_id": found["shipment_id"], "shipment_key": found["shipment_key"],
            "category": found["category"], "kind": found["kind"], "severity": found["severity"],
            "finding": found["description"], "financial_impact": found.get("financial_impact"),
            "audit_outcome": found.get("audit_outcome"), "recommended_action": found.get("recommended_action"),
            "review_status": found.get("review_status"), "signature": found.get("signature"),
            "documents": references(found.get("evidence")),
        }

    def get_shipment(shipment_id: str) -> dict:
        """A shipment: its carrier, route, statuses, invoice numbers and the documents on file by type."""

        item = service.shipment(shipment_id)

        if item is None:
            raise AgentError("No such shipment.")

        row = next((row for row in service.rows() if row["shipment_key"] == item["shipment_key"]), {})
        entry = next((entry for entry in service.completeness()["shipments"] if entry["shipment_key"] == item["shipment_key"]), {})
        invoices = sorted({
            str((document.get("fields") or {}).get("invoice_number", {}).get("value"))
            for document in (item.get("freight_audit") or {}).get("inputs") or []
            if document.get("document_type") == "INVOICE"
            and (document.get("fields") or {}).get("invoice_number", {}).get("state") == "EXTRACTED"
        })

        return {
            "shipment_id": item["shipment_id"], "shipment_key": item["shipment_key"], "carrier": row.get("carrier"),
            "origin": row.get("origin"), "destination": row.get("destination"), "final_status": row.get("final_status"),
            "invoice_numbers": invoices, "documents_by_type": {name: len(files) for name, files in (entry.get("by_type") or {}).items()},
            "missing_documents": list(entry.get("missing") or []),
        }

    def get_charge(shipment_id: str, charge: str) -> dict:
        """One invoice charge as the freight audit compared it: billed, contracted, variance and their documents."""

        item = service.shipment(shipment_id)
        charges = ((item or {}).get("freight_audit") or {}).get("charges") or []
        found = next((entry for entry in charges if str(entry.get("charge")).lower() == charge.lower()), None)

        if found is None:
            raise AgentError("The freight audit has no such charge for this shipment.")

        def source(value):
            value = value or {}
            return f"{value['file']} p.{value.get('page', '?')} ({value.get('document_type')})" if value.get("file") else None

        return {
            "charge": found["charge"], "billed": found.get("billed"), "contracted": found.get("expected"),
            "variance": found.get("variance"), "currency": found.get("currency"), "outcome": found.get("outcome"),
            "billed_document": source(found.get("billed_source")), "contract_document": source(found.get("expected_source")),
        }

    return [
        StructuredTool.from_function(get_exception, name="get_exception"),
        StructuredTool.from_function(get_shipment, name="get_shipment"),
        StructuredTool.from_function(get_charge, name="get_charge"),
    ]


# ============================================================
# The message (a fixed template per action, from the facts only)
# ============================================================

def money(value, currency=None):

    return f"{float(value):,.2f}" + (f" {currency}" if currency else "")


def invoice_phrase(facts):

    numbers = facts.get("invoice_numbers") or []

    return ("invoice " + " / ".join(numbers)) if numbers else "your invoice"


def template_parts(action, facts):
    """
    The message for an action in its parts, or None for an escalation:
    {"subject", "greeting", "finding", "request", "documents", "closing"}.
    Every figure comes from facts. "finding" says what the audit found (the
    one part a model may reword); "request" says what is asked of the carrier
    and what happens meanwhile, and is never written by a model.
    """

    if action == ESCALATE:
        return None

    shipment = facts["shipment_id"]
    carrier = facts.get("carrier") or "Carrier"
    invoice = invoice_phrase(facts)
    documents = facts.get("documents") or []
    charge = facts.get("charge") or {}

    if action == DISPUTE_CHARGE:
        name = charge.get("charge") or facts["title"]
        currency = charge.get("currency")

        if charge.get("contracted") is None:
            subject = f"Shipment {shipment}, {invoice}: {name} is not on the rate confirmation"
            lines = (f"On {invoice} for shipment {shipment}, {name} is billed at {money(charge['billed'], currency)}. "
                     "It is not on the rate confirmation for this shipment, so we dispute this charge.\n\n"
                     "Please issue a corrected invoice without it, or send the written authorization for it.")
        else:
            subject = f"Shipment {shipment}, {invoice}: {name} billed above the rate confirmation"
            lines = (f"On {invoice} for shipment {shipment}, {name} is billed at {money(charge['billed'], currency)}. "
                     f"The rate confirmation for this shipment sets it at {money(charge['contracted'], currency)}, "
                     f"a difference of {money(charge['variance'], currency)}.\n\n"
                     f"Please issue a corrected invoice, or a credit note for {money(charge['variance'], currency)}. "
                     "Until then we will pay the contracted amount.")

    elif action == REQUEST_SUPPORT:
        name = charge.get("charge") or facts["title"]
        subject = f"Shipment {shipment}, {invoice}: supporting document needed for {name}"
        lines = (f"On {invoice} for shipment {shipment}, {name} is billed at {money(charge['billed'], charge.get('currency'))}. "
                 "This charge is not on the rate confirmation for this shipment.\n\n"
                 "Please send the authorization or the supporting document for it (for example the signed detention or "
                 "accessorial approval), so that we can approve it. Without it we cannot pay this charge.")

    elif action == SHORTAGE_NOTICE:
        subject = f"Shipment {shipment}: shortage at delivery"
        lines = (f"For shipment {shipment}, our audit found: {facts['finding']}\n\n"
                 "Please tell us whether the remaining pieces are still in transit, were not loaded, or were delivered "
                 "elsewhere, and send the signed delivery receipt showing any exception noted at delivery. "
                 "We reserve the right to file a claim for the pieces not delivered.")

    elif action == DELAY_INQUIRY:
        subject = f"Shipment {shipment}: late delivery"
        lines = (f"For shipment {shipment}, our audit found: {facts['finding']}\n\n"
                 "Please send the reason for the delay and any record of it (for example a weather, breakdown or "
                 "appointment notice).")

    elif action == INVOICE_CORRECTION:
        subject = f"Shipment {shipment}, {invoice}: the invoice does not add up"
        lines = (f"On {invoice} for shipment {shipment}, our audit found: {facts['finding']}\n\n"
                 "Please send a corrected invoice whose line items add up to its total.")

    elif action == REQUEST_DOCUMENT:
        wanted = [DOCUMENT_NAMES.get(name, name) for name in facts.get("missing_documents") or []]
        subject = f"Shipment {shipment}: document needed ({', '.join(wanted)})"
        lines = (f"For shipment {shipment}, we do not have the following on file: {', '.join(wanted)}.\n\n"
                 "Please send a legible copy, so that we can complete the audit of this shipment and release payment.")

    else:
        raise AgentError(f"Unknown action: {action}.")

    finding, _, request = lines.partition("\n\n")

    return {"subject": subject, "greeting": f"Hello {carrier} team,", "finding": finding, "request": request,
            "documents": list(documents), "closing": "Thank you,\nFreight Audit Team"}


def assemble(parts, finding=None):
    """{"subject", "body"} from a message's parts, with another wording of the finding when one is given."""

    blocks = [parts["greeting"], finding or parts["finding"], parts["request"]]

    if parts["documents"]:
        blocks.append("Documents referenced:\n" + "\n".join(f"- {reference}" for reference in parts["documents"]))

    blocks.append(parts["closing"])

    return {"subject": parts["subject"], "body": "\n\n".join(block for block in blocks if block)}


def template_draft(action, facts):
    """{"subject", "body"} for an action from the template alone, or None for an escalation."""

    parts = template_parts(action, facts)

    return assemble(parts) if parts else None


# ============================================================
# Guardrails
# ============================================================

def figures(text):
    """The numbers in a text, comparable: "1,400.00" and "1400" are the same figure."""

    found = set()

    for token in NUMBER.findall(str(text)):
        cleaned = token.replace(",", "")
        try:
            found.add(f"{float(cleaned):.4f}")
        except ValueError:
            continue

    return found


MAX_FINDING = 600

# A finding states what the audit found: asking, promising and threatening belong to the fixed request
COMMITMENT = re.compile(r"\b(please|kindly|we will|we'll|we shall|we reserve|you must|you will|will be (paid|charged|invoiced|"
                        r"withheld|deducted)|will not be (paid|processed)|legal action|claim)\b", re.IGNORECASE)


def content_problems(text, facts, expected, uses):
    """
    What a text gets wrong against the template text it stands for (expected):
    the shipment and the invoice numbers the template names, no figure the
    audit did not produce, the amounts it must state (uses), no link or address.
    """

    problems = []
    allowed = figures(json.dumps(facts, default=str)) | figures(expected)

    if facts["shipment_id"] not in text:
        problems.append("the shipment is not named")

    # The invoice is named wherever the template names it (a shortage or a delay is about the shipment)
    if any(number in expected and number not in text for number in facts.get("invoice_numbers") or []):
        problems.append("an invoice number is missing")

    invented = sorted(figures(text) - allowed)
    if invented:
        problems.append("it holds a figure the audit did not produce (" + ", ".join(f"{float(value):g}" for value in invented[:3]) + ")")

    charge = facts.get("charge") or {}
    for name in ("billed", "contracted", "variance"):
        if charge.get(name) is not None and name in uses and f"{float(charge[name]):.4f}" not in figures(text):
            problems.append(f"the {name} amount is missing")

    if re.search(r"https?://|www\.|@", text):
        problems.append("it holds a link or an address that was not given")

    return problems


def check_draft(draft, facts, reference):
    """
    The problems of a whole message ([] when it may be shown as the agent's
    proposal). reference: the template's message for the same facts, with
    "uses" (the amounts it must state).
    """

    problems = []
    text = f"{draft.get('subject') or ''}\n{draft.get('body') or ''}"

    if not (draft.get("subject") or "").strip() or not (draft.get("body") or "").strip():
        problems.append("the subject or the body is empty")

    if len(draft.get("body") or "") > MAX_DRAFT:
        problems.append(f"the body is longer than {MAX_DRAFT} characters")

    return problems + content_problems(text, facts, f"{reference['subject']}\n{reference['body']}", reference.get("uses", ()))


def check_finding(finding, facts, parts, uses):
    """
    The problems of a model's wording of the finding ([] when it may replace
    the template's). Beyond the checks of any text: it names no document (the
    application lists them, exactly), and it asks, promises and threatens
    nothing (the request is fixed text).
    """

    if not finding.strip():
        return ["the wording is empty"]

    problems = []

    if len(finding) > MAX_FINDING:
        problems.append(f"the wording is longer than {MAX_FINDING} characters")

    problems += content_problems(finding, facts, parts["finding"], uses)

    if re.search(r"\.pdf\b", finding, re.IGNORECASE):
        problems.append("it names a document file (the application lists the documents)")

    if COMMITMENT.search(finding):
        problems.append("it states a request or a commitment (that part of the message is fixed)")

    return problems


def required_amounts(action, charge):
    """Which of the charge's amounts a message for this action must state."""

    if action == DISPUTE_CHARGE:
        return ("billed", "contracted", "variance") if (charge or {}).get("contracted") is not None else ("billed",)

    if action == REQUEST_SUPPORT:
        return ("billed",)

    return ()


# ============================================================
# The graph
# ============================================================

class AgentState(TypedDict, total=False):

    case_key: str
    kind: str
    facts: dict
    allowed: list
    action: str
    rationale: str
    decided_by: str
    draft: Any
    drafted_by: str
    checks: list
    trace: list


DECIDE_PROMPT = (
    "You are a freight back-office assistant. Choose ONE action for the case below.\n"
    "Allowed actions (answer with one of these names exactly):\n{options}\n\n"
    "Case facts (from the audit):\n{facts}\n\n"
    'Answer with JSON only: {{"action": "<name>", "reason": "<one short sentence>"}}'
)

REWRITE_PROMPT = (
    "Reword the paragraph below. It tells a freight carrier what our audit found. Keep it to one short paragraph, "
    "factual and polite.\n"
    "Rules: keep every number, invoice number and shipment ID exactly as written; add no new number, date, name, "
    "address, link or document name; do not ask for anything and do not promise or threaten anything (the request "
    "is written separately).\n"
    'Answer with JSON only: {{"finding": "..."}}\n\nPARAGRAPH:\n{finding}'
)


def parse_json(text):
    """The first JSON object in a model's answer, or None."""

    match = re.search(r"\{.*\}", str(text), re.DOTALL)

    if not match:
        return None

    try:
        value = json.loads(match.group(0))
    except ValueError:
        return None

    return value if isinstance(value, dict) else None


class BackOfficeAgent:
    """One agent over one AuditService. model: a LangChain chat model, or None for the policy and the template only."""

    def __init__(self, service, model=None):

        self.service = service
        self.model = model
        self.tools = {tool.name: tool for tool in build_tools(service)}
        self.graph = self.build()

    # --------------------------------------------------------
    # Nodes
    # --------------------------------------------------------

    def call(self, state, name, **arguments):
        """One tool call, recorded in the trace."""

        result = self.tools[name].invoke(arguments)
        state["trace"].append({"step": "tool", "tool": name, "arguments": arguments, "result": summarize(result)})

        return result

    def investigate(self, state):

        state = dict(state, trace=list(state.get("trace") or []))
        key = state["case_key"]
        shipment_key, _, rest = key.partition("|")

        if rest == MISSING_SUFFIX:
            entry = next((entry for entry in self.service.completeness()["shipments"]
                          if entry["shipment_key"] == shipment_key and entry.get("missing")), None)

            if entry is None:
                raise AgentError("This shipment has no missing document (any more).")

            shipment = self.call(state, "get_shipment", shipment_id=entry["shipment_id"])
            facts = {**shipment, "title": "Missing documents", "finding": "Missing: " + ", ".join(shipment["missing_documents"]) + ".",
                     "documents": [], "signature": "missing:" + ",".join(sorted(shipment["missing_documents"]))}
            kind = MISSING_DOCUMENT

        else:
            exception = self.call(state, "get_exception", exception_key=key)

            if exception["review_status"] in CLOSED:
                raise AgentError(f"This exception is {exception['review_status']}: there is nothing to propose.")

            shipment = self.call(state, "get_shipment", shipment_id=exception["shipment_id"])
            kind = case_kind(exception)
            facts = {**shipment, "title": exception["category"], "finding": exception["finding"],
                     "financial_impact": exception["financial_impact"], "documents": exception["documents"],
                     "recommended_action": exception["recommended_action"], "signature": exception["signature"]}

            if kind in (CHARGE_OVER_CONTRACT, CHARGE_NOT_CONTRACTED):
                name = exception["category"].split(":", 1)[1].strip()
                facts["charge"] = self.call(state, "get_charge", shipment_id=exception["shipment_id"], charge=name)

        return {**state, "kind": kind, "facts": facts, "allowed": list(POLICY[kind])}

    def decide(self, state):

        allowed = state["allowed"]
        action, rationale, decided_by = allowed[0], f"The policy's action for a case of this kind ({state['kind']}).", "policy"
        trace = list(state["trace"])

        if self.model is not None and len(allowed) > 1:
            try:
                options = "\n".join(f"- {name}: {ACTIONS[name]}" for name in allowed)
                answer = self.model.invoke(DECIDE_PROMPT.format(options=options, facts=json.dumps(prompt_facts(state["facts"]), indent=1)))
                choice = parse_json(answer.content) or {}

                if choice.get("action") in allowed:
                    action, decided_by = choice["action"], "model"
                    rationale = str(choice.get("reason") or "").strip()[:300] or ACTIONS[action]
                else:
                    trace.append({"step": "guardrail", "detail": "The model's choice was not one of the allowed actions: the policy's action is used."})
            except Exception as error:  # the model is optional: any failure falls back to the policy
                trace.append({"step": "fallback", "detail": f"The model could not decide ({type(error).__name__}): the policy's action is used."})

        trace.append({"step": "decision", "action": action, "by": decided_by, "reason": rationale})

        return {**state, "action": action, "rationale": rationale, "decided_by": decided_by, "trace": trace}

    def draft(self, state):

        facts, action = state["facts"], state["action"]
        parts = template_parts(action, facts)
        trace = list(state["trace"])

        if parts is None:
            trace.append({"step": "draft", "detail": "No message: the case is escalated to a person."})
            return {**state, "draft": None, "drafted_by": "none", "checks": [], "trace": trace}

        template = assemble(parts)
        uses = required_amounts(action, facts.get("charge"))
        reference = dict(template, uses=uses)
        draft, drafted_by = template, "template"

        if self.model is not None:
            try:
                # The model rewords the finding only: the subject, the request, the documents and the closing are fixed
                answer = self.model.invoke(REWRITE_PROMPT.format(finding=parts["finding"]))
                finding = " ".join(str((parse_json(answer.content) or {}).get("finding") or "").split())
                problems = check_finding(finding, facts, parts, uses)

                if problems:
                    trace.append({"step": "guardrail", "detail": "The model's wording was discarded: " + "; ".join(problems) + "."})
                else:
                    draft, drafted_by = assemble(parts, finding), "model"
            except Exception as error:
                trace.append({"step": "fallback", "detail": f"The model could not write the message ({type(error).__name__}): the template is used."})

        problems = check_draft(draft, facts, reference)
        trace.append({"step": "draft", "by": drafted_by, "checks": "passed" if not problems else "; ".join(problems)})

        return {**state, "draft": draft, "drafted_by": drafted_by, "checks": problems, "trace": trace}

    # --------------------------------------------------------
    # Assembly
    # --------------------------------------------------------

    def build(self):

        graph = StateGraph(AgentState)
        graph.add_node("investigate", self.investigate)
        graph.add_node("decide", self.decide)
        graph.add_node("draft", self.draft)
        graph.add_edge(START, "investigate")
        graph.add_edge("investigate", "decide")
        graph.add_edge("decide", "draft")
        graph.add_edge("draft", END)

        return graph.compile()

    def propose(self, case_key):
        """
        Works one case and returns the proposal: {case_key, kind, shipment_id,
        shipment_key, signature, action, rationale, decided_by, subject, body,
        drafted_by, checks, facts, trace, agent_version, model}. AgentError
        when the case does not exist or is closed.
        """

        state = self.graph.invoke({"case_key": case_key, "trace": []})
        facts, draft = state["facts"], state["draft"] or {}

        return {
            "case_key": case_key, "kind": state["kind"], "shipment_id": facts["shipment_id"],
            "shipment_key": facts["shipment_key"], "signature": facts.get("signature"), "title": facts["title"],
            "action": state["action"], "rationale": state["rationale"], "decided_by": state["decided_by"],
            "subject": draft.get("subject"), "body": draft.get("body"), "drafted_by": state["drafted_by"],
            "checks": state["checks"], "facts": prompt_facts(facts), "trace": state["trace"],
            "agent_version": AGENT_VERSION, "model": getattr(self.model, "model", None) if self.model is not None else None,
        }


def prompt_facts(facts):
    """The facts as the model and the proposal see them: no internal signature."""

    return {name: value for name, value in facts.items() if name not in ("signature", "shipment_key")} | {
        "shipment_key": facts["shipment_key"]}


def summarize(result):
    """A tool result for the trace: its facts, bounded."""

    text = json.dumps(result, default=str)

    return result if len(text) <= 1200 else {"truncated": text[:1200]}
