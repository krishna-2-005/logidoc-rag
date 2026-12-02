import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"
import App from "@/App"
import { AgentInbox, stageOf } from "@/pages/AgentInbox"
import type { AgentCase } from "@/lib/types"
import { ADMIN_SESSION, REVIEWER_SESSION, mockApi, renderPage } from "@/test/utils"

afterEach(() => vi.unstubAllGlobals())

const FUEL = "SHJ2026101|freight-fuel-surcharge"
const FUEL_PATH = "/api/agent/cases/SHJ2026101%7Cfreight-fuel-surcharge/proposal"

const ACTIONS = {
  dispute_charge: "Dispute the amount billed above the contract with the carrier.",
  escalate_to_person: "No message: a person has to look at this case.",
  shortage_notice: "Notify the carrier of the shortage and ask where the missing pieces are.",
}

const BODY =
  "Hello Swift Lines team,\n\nOn invoice INV-101 for shipment SHJ-2026-101, Fuel surcharge is billed at 200.00. The rate confirmation for this shipment sets it at 180.00, a difference of 20.00.\n\n" +
  "Please issue a corrected invoice, or a credit note for 20.00. Until then we will pay the contracted amount.\n\nDocuments referenced:\n- INVOICE_SHJ-2026-101.pdf p.1 (INVOICE)\n\nThank you,\nFreight Audit Team"

const PROPOSAL = {
  id: 7, case_key: FUEL, shipment_key: "SHJ2026101", shipment_id: "SHJ-2026-101", kind: "charge_over_contract", title: "Freight audit: Fuel surcharge",
  action: "dispute_charge", rationale: "The policy's action for a case of this kind (charge_over_contract).", decided_by: "policy",
  subject: "Shipment SHJ-2026-101, invoice INV-101: Fuel surcharge billed above the rate confirmation", body: BODY, drafted_by: "template", checks: [],
  agent_version: "backoffice-agent-1", model: null, status: "pending", created_at: "2026-12-01T09:00:00+00:00", created_by: "bob",
  decision_at: null, decision_by: null, decision_note: null, final_subject: null, final_body: null, edited: false,
}

const DETAIL = {
  ...PROPOSAL,
  facts: {
    shipment_id: "SHJ-2026-101", carrier: "Swift Lines", invoice_numbers: ["INV-101"], title: "Freight audit: Fuel surcharge",
    finding: "Fuel surcharge is billed at 200.00 against a contracted 180.00.", documents: ["INVOICE_SHJ-2026-101.pdf p.1 (INVOICE)"],
    charge: { charge: "Fuel surcharge", billed: 200, contracted: 180, variance: 20, currency: null, outcome: "DISCREPANCY", billed_document: null, contract_document: null },
  },
  trace: [
    { step: "tool", tool: "get_exception", arguments: { exception_key: FUEL }, result: { category: "Freight audit: Fuel surcharge" } },
    { step: "tool", tool: "get_charge", arguments: { charge: "Fuel surcharge" }, result: { billed: 200, contracted: 180 } },
    { step: "decision", action: "dispute_charge", by: "policy", reason: "The policy's action for a case of this kind (charge_over_contract)." },
    { step: "guardrail", detail: "The model's wording was discarded: it holds a figure the audit did not produce (45)." },
    { step: "draft", by: "template", checks: "passed" },
  ],
}

const fuelCase = (proposal: unknown = null) => ({
  case_key: FUEL, kind: "charge_over_contract", shipment_id: "SHJ-2026-101", shipment_key: "SHJ2026101", title: "Freight audit: Fuel surcharge",
  summary: "Fuel surcharge is billed above the rate confirmation.", severity: "HIGH", allowed: ["dispute_charge", "escalate_to_person"], proposal,
})

const SHORTAGE_CASE = {
  case_key: "SHJ2026001|quantity", kind: "quantity_shortage", shipment_id: "SHJ-2026-001", shipment_key: "SHJ2026001", title: "Quantity shortage",
  summary: "45 of 48 pieces were delivered.", severity: "HIGH", allowed: ["shortage_notice", "escalate_to_person"], proposal: null,
}

const list = (cases: unknown[], pending = 0) => ({ cases, counts: { pending, approved: 0, rejected: 0, superseded: 0 }, actions: ACTIONS })

const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body))

describe("Agent Inbox", () => {
  it("lists the open cases and prepares a proposal for the one selected", async () => {
    let prepared = false
    const { calls } = mockApi({
      "/api/session": REVIEWER_SESSION,
      "/api/agent/cases": () => ({ body: list([SHORTAGE_CASE, fuelCase(prepared ? PROPOSAL : null)], prepared ? 1 : 0) }),
      [FUEL_PATH]: () => {
        prepared = true
        return { status: 201, body: DETAIL }
      },
      "/api/agent/proposals/7": DETAIL,
    })
    renderPage(<AgentInbox />)

    const cases = await screen.findByRole("list", { name: "Cases" })
    expect(within(cases).getAllByRole("listitem")).toHaveLength(2)
    expect(within(cases).getAllByText("No proposal yet")).toHaveLength(2)

    await userEvent.click(within(cases).getByRole("button", { name: /Fuel surcharge/ }))
    expect(await screen.findByRole("heading", { name: "Freight audit: Fuel surcharge" })).toBeInTheDocument()
    expect(screen.getByText("Dispute the charge")).toBeInTheDocument()
    expect(screen.getByText("(default)")).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: "Prepare a proposal" }))

    expect(await screen.findByLabelText("Message")).toHaveValue(BODY)
    const sent = calls.find((call) => call.url.pathname === FUEL_PATH)
    expect(sent?.init?.method).toBe("POST")
    expect(bodyOf(sent?.init)).toEqual({ use_model: false })
    expect(within(screen.getByRole("list", { name: "Cases" })).getByText("Awaiting approval")).toBeInTheDocument()
  })

  it("asks for the local model only when the person chooses it", async () => {
    const { calls } = mockApi({
      "/api/session": REVIEWER_SESSION,
      "/api/agent/cases": list([fuelCase()]),
      [FUEL_PATH]: { status: 201, body: DETAIL },
    })
    renderPage(<AgentInbox />)

    await userEvent.click(await screen.findByRole("checkbox", { name: /local language model/ }))
    await userEvent.click(screen.getByRole("button", { name: "Prepare a proposal" }))

    await waitFor(() => expect(calls.some((call) => call.url.pathname === FUEL_PATH)).toBe(true))
    expect(bodyOf(calls.find((call) => call.url.pathname === FUEL_PATH)?.init)).toEqual({ use_model: true })
  })

  it("shows what the agent did, the facts it used and the checks before anyone decides", async () => {
    mockApi({ "/api/session": REVIEWER_SESSION, "/api/agent/cases": list([fuelCase(PROPOSAL)], 1), "/api/agent/proposals/7": DETAIL })
    renderPage(<AgentInbox />)

    const steps = within(await screen.findByRole("region", { name: "How the agent worked" }))
    expect(await steps.findByText("Read the exception from the audit")).toBeInTheDocument()
    expect(steps.getByText("Read the charge as the freight audit compared it")).toBeInTheDocument()
    expect(steps.getByText("Chose: Dispute the charge")).toBeInTheDocument()
    expect(steps.getByText(/a figure the audit did not produce \(45\)/)).toBeInTheDocument()
    expect(steps.getByText("Wrote the message from the template")).toBeInTheDocument()

    const facts = within(screen.getByRole("region", { name: "Facts from the audit" }))
    expect(["Billed", "Contracted", "Difference"].map((name) => facts.getByText(name).nextElementSibling?.textContent)).toEqual(["$200.00", "$180.00", "$20.00"])
    expect(facts.getByText("INVOICE_SHJ-2026-101.pdf p.1 (INVOICE)")).toBeInTheDocument()

    const action = within(screen.getByRole("region", { name: "Proposed action" }))
    expect(action.getByText("Chosen by the policy")).toBeInTheDocument()
    expect(action.getByText("Checks passed")).toBeInTheDocument()
    expect(screen.getByText(/Nothing is sent\./)).toBeInTheDocument()
  })

  it("approves as written without sending any text, and with the person's wording once it is edited", async () => {
    let decided: Record<string, unknown> | null = null
    const { calls } = mockApi({
      "/api/session": REVIEWER_SESSION,
      "/api/agent/cases": () => ({ body: list([fuelCase(decided ?? PROPOSAL)], decided ? 0 : 1) }),
      "/api/agent/proposals/7": () => ({ body: { ...DETAIL, ...(decided ?? {}) } }),
      "/api/agent/proposals/7/decision": (_url: URL, init?: RequestInit) => {
        const sent = bodyOf(init)
        decided = { ...PROPOSAL, status: "approved", decision_by: "bob", decision_at: "2026-12-01T09:05:00+00:00", final_subject: sent.subject ?? PROPOSAL.subject, final_body: sent.body ?? BODY, edited: !!sent.body }
        return { body: { ...DETAIL, ...decided, noted_in_review_history: true } }
      },
    })
    renderPage(<AgentInbox />)

    const message = await screen.findByLabelText("Message")
    expect(screen.getByRole("button", { name: "Approve as written" })).toBeEnabled()

    await userEvent.type(message, "\n\nPS: a credit note is preferred.")
    expect(screen.getByText(/You changed the wording/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Approve with my edits" }))

    expect(await screen.findByText(/Approved with edits by bob/)).toBeInTheDocument()
    const sent = bodyOf(calls.find((call) => call.url.pathname === "/api/agent/proposals/7/decision")?.init)
    expect(sent).toEqual({ decision: "approved", subject: PROPOSAL.subject, body: `${BODY}\n\nPS: a credit note is preferred.` })

    // Decided: the text is read-only, to copy; nothing claims it was sent
    expect(screen.queryByLabelText("Message")).not.toBeInTheDocument()
    expect(screen.getByText(/Nothing was sent\. Copy the message into your mail/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Copy the message" })).toBeInTheDocument()
    expect(await screen.findByText(/noted in the exception's review history/)).toBeInTheDocument()
  })

  it("sends only the decision when nothing was edited", async () => {
    const { calls } = mockApi({
      "/api/session": REVIEWER_SESSION,
      "/api/agent/cases": list([fuelCase(PROPOSAL)], 1),
      "/api/agent/proposals/7": DETAIL,
      "/api/agent/proposals/7/decision": { ...DETAIL, status: "approved", noted_in_review_history: false },
    })
    renderPage(<AgentInbox />)

    await userEvent.click(await screen.findByRole("button", { name: "Approve as written" }))

    await waitFor(() => expect(calls.some((call) => call.url.pathname.endsWith("/decision"))).toBe(true))
    expect(bodyOf(calls.find((call) => call.url.pathname.endsWith("/decision"))?.init)).toEqual({ decision: "approved" })
  })

  it("needs a reason to reject, and sends it", async () => {
    const { calls } = mockApi({
      "/api/session": REVIEWER_SESSION,
      "/api/agent/cases": list([fuelCase(PROPOSAL)], 1),
      "/api/agent/proposals/7": DETAIL,
      "/api/agent/proposals/7/decision": { ...DETAIL, status: "rejected", noted_in_review_history: true },
    })
    renderPage(<AgentInbox />)

    await userEvent.click(await screen.findByRole("button", { name: "Reject" }))
    await userEvent.click(screen.getByRole("button", { name: "Reject the proposal" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("Write why it is rejected")
    expect(calls.some((call) => call.url.pathname.endsWith("/decision"))).toBe(false)

    await userEvent.type(screen.getByLabelText("Reason for rejecting (required)"), "The carrier already sent a credit note.")
    await userEvent.click(screen.getByRole("button", { name: "Reject the proposal" }))

    await waitFor(() => expect(calls.some((call) => call.url.pathname.endsWith("/decision"))).toBe(true))
    expect(bodyOf(calls.find((call) => call.url.pathname.endsWith("/decision"))?.init)).toEqual({ decision: "rejected", note: "The carrier already sent a credit note." })
  })

  it("shows the server's refusal when the audit changed, and offers a new proposal", async () => {
    mockApi({
      "/api/session": REVIEWER_SESSION,
      "/api/agent/cases": list([fuelCase(PROPOSAL)], 1),
      "/api/agent/proposals/7": DETAIL,
      "/api/agent/proposals/7/decision": () => ({ status: 409, body: { detail: "The audit changed since this proposal was made: ask the agent for a new one." } }),
    })
    renderPage(<AgentInbox />)

    await userEvent.click(await screen.findByRole("button", { name: "Approve as written" }))

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent("The audit changed since this proposal was made")
    expect(within(alert).getByRole("button", { name: "Prepare a new proposal" })).toBeInTheDocument()
  })

  it("offers nothing to approve when the agent escalated to a person", async () => {
    const escalation = { ...PROPOSAL, action: "escalate_to_person", subject: null, body: null, drafted_by: "none" }
    mockApi({
      "/api/session": REVIEWER_SESSION,
      "/api/agent/cases": list([fuelCase(escalation)], 1),
      "/api/agent/proposals/7": { ...DETAIL, ...escalation, trace: [{ step: "draft", detail: "No message: the case is escalated to a person." }] },
    })
    renderPage(<AgentInbox />)

    expect(await screen.findByText(/The agent wrote no message for this case/)).toBeInTheDocument()
    expect(screen.getAllByText("Needs a person").length).toBeGreaterThan(0)
    expect(screen.queryByRole("button", { name: /Approve/ })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Reject" })).toBeInTheDocument()
  })

  it("lets a person who can only read see the proposal but not prepare or decide", async () => {
    mockApi({
      "/api/session": { ...REVIEWER_SESSION, permissions: ["exceptions.view"] },
      "/api/agent/cases": list([fuelCase(PROPOSAL)], 1),
      "/api/agent/proposals/7": DETAIL,
    })
    renderPage(<AgentInbox />)

    expect(await screen.findByLabelText("Message")).toBeDisabled()
    expect(screen.getByText("Your role can read proposals but not decide them.")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Approve|Reject|Prepare/ })).not.toBeInTheDocument()
  })

  it("filters the cases by stage and says so when there is none", async () => {
    mockApi({ "/api/session": REVIEWER_SESSION, "/api/agent/cases": list([SHORTAGE_CASE, fuelCase(PROPOSAL)], 1), "/api/agent/proposals/7": DETAIL })
    renderPage(<AgentInbox />)

    await userEvent.click(await screen.findByRole("tab", { name: /Awaiting your decision/ }))
    expect(within(screen.getByRole("list", { name: "Cases" })).getAllByRole("listitem")).toHaveLength(1)
    expect(await screen.findByRole("heading", { name: "Freight audit: Fuel surcharge" })).toBeInTheDocument()

    await userEvent.click(screen.getByRole("tab", { name: /Decided/ }))
    expect(screen.getByText("No case at this stage")).toBeInTheDocument()
  })

  it("opens on the case a link names (from the Exception Center)", async () => {
    mockApi({ "/api/session": REVIEWER_SESSION, "/api/agent/cases": list([SHORTAGE_CASE, fuelCase()]) })
    renderPage(<AgentInbox />, `/agent?case=${encodeURIComponent(FUEL)}`)

    expect(await screen.findByRole("heading", { name: "Freight audit: Fuel surcharge" })).toBeInTheDocument()
    expect(within(screen.getByRole("list", { name: "Cases" })).getByRole("button", { name: /Fuel surcharge/ })).toHaveAttribute("aria-current", "true")
  })

  it("says so when there is no open case, and stays closed to a role without the audit", async () => {
    mockApi({ "/api/session": REVIEWER_SESSION, "/api/agent/cases": list([]) })
    const first = renderPage(<AgentInbox />)
    expect(await screen.findByText("No open cases")).toBeInTheDocument()
    first.unmount()

    const { calls } = mockApi({ "/api/session": { ...REVIEWER_SESSION, permissions: [] } })
    renderPage(<AgentInbox />)
    expect(await screen.findByText("Not available for your role")).toBeInTheDocument()
    expect(calls.some((call) => call.url.pathname.startsWith("/api/agent"))).toBe(false)
  })

  it("is in the menu and opens at its own address", { timeout: 30000 }, async () => {
    mockApi({
      "/api/session": ADMIN_SESSION,
      "/api/ready": { status: "ready", checks: {} },
      "/api/overview": { empty: true },
      "/api/agent/cases": list([fuelCase()]),
    })
    renderPage(<App />, "/agent")

    const nav = await screen.findByRole("navigation", { name: "Main" })
    expect(within(nav).getByRole("link", { name: "Agent Inbox" })).toHaveAttribute("href", "/agent")
    expect(await screen.findByRole("heading", { name: "Agent Inbox" })).toBeInTheDocument()
    expect(within(nav).getByRole("link", { name: "Agent Inbox" })).toHaveAttribute("aria-current", "page")
  })
})

describe("stageOf", () => {
  it("places a case by its latest proposal", () => {
    const base = fuelCase() as AgentCase
    expect(stageOf(base)).toBe("todo")
    expect(stageOf({ ...base, proposal: PROPOSAL as AgentCase["proposal"] })).toBe("pending")
    expect(stageOf({ ...base, proposal: { ...PROPOSAL, status: "rejected" } as AgentCase["proposal"] })).toBe("decided")
  })
})
