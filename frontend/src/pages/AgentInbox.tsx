import { useQueryClient } from "@tanstack/react-query"
import { Check, Copy, MailCheck, RotateCw, ShieldAlert, UserRoundCheck, Wrench, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { PageHeader } from "@/components/common/PageHeader"
import { StatusBadge } from "@/components/common/StatusBadge"
import { EmptyState, ErrorState, LoadingBlock, errorMessage } from "@/components/common/states"
import { useToast } from "@/components/common/toast"
import { Alert } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input, Label, Textarea } from "@/components/ui/input"
import { Tabs } from "@/components/ui/tabs"
import { can, useAgentCases, useAgentProposal, useDecideProposal, usePrepareProposal, useSession } from "@/hooks/queries"
import { ApiError } from "@/lib/api"
import { dateTime, label, money } from "@/lib/format"
import type { AgentCase, AgentFacts, AgentProposal, AgentProposalSummary, AgentTraceStep } from "@/lib/types"
import { cn } from "@/lib/utils"

export const AGENT_ACTION_LABELS: Record<string, string> = {
  dispute_charge: "Dispute the charge",
  request_supporting_document: "Ask for the supporting document",
  shortage_notice: "Send a shortage notice",
  delay_inquiry: "Ask about the delay",
  request_invoice_correction: "Ask for a corrected invoice",
  request_missing_document: "Ask for the missing document",
  escalate_to_person: "Escalate to a person",
}

const ESCALATE = "escalate_to_person"
const MIN_REASON = 5

export const actionLabel = (action: string) => AGENT_ACTION_LABELS[action] ?? label(action)

const TOOL_LABELS: Record<string, string> = {
  get_exception: "Read the exception from the audit",
  get_shipment: "Read the shipment and the documents on file",
  get_charge: "Read the charge as the freight audit compared it",
}

type Filter = "all" | "todo" | "pending" | "decided"

/** Where a case stands for the person working the inbox */
export function stageOf(item: AgentCase): Exclude<Filter, "all"> {
  if (!item.proposal) return "todo"
  return item.proposal.status === "pending" ? "pending" : "decided"
}

function CaseBadge({ proposal }: { proposal: AgentProposalSummary | null }) {
  if (!proposal) return <Badge tone="neutral">No proposal yet</Badge>

  if (proposal.status === "pending" && proposal.action === ESCALATE) {
    return (
      <Badge tone="warn">
        <UserRoundCheck /> Needs a person
      </Badge>
    )
  }

  return <StatusBadge status={proposal.status} />
}

function CaseList({ cases, selected, onSelect }: { cases: AgentCase[]; selected: string | null; onSelect: (key: string) => void }) {
  return (
    <Card className="divide-y overflow-hidden" role="list" aria-label="Cases">
      {cases.map((item) => (
        <div key={item.case_key} role="listitem">
          <button
            type="button"
            onClick={() => onSelect(item.case_key)}
            aria-current={item.case_key === selected ? "true" : undefined}
            className={cn("block w-full px-4 py-3 text-left transition-colors hover:bg-accent", item.case_key === selected && "bg-accent")}
          >
            <span className="flex items-start justify-between gap-3">
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{item.title}</span>
                <span className="block text-xs text-muted-foreground">{item.shipment_id}</span>
              </span>
              <span className="shrink-0">
                <CaseBadge proposal={item.proposal} />
              </span>
            </span>
          </button>
        </div>
      ))}
    </Card>
  )
}

/** One step of the agent, in words; the raw arguments and result of a tool call are one click away */
function TraceStep({ step }: { step: AgentTraceStep }) {
  if (step.step === "tool") {
    return (
      <li className="text-sm">
        <span className="font-medium">{TOOL_LABELS[step.tool ?? ""] ?? `Called ${step.tool}`}</span>
        <details className="mt-1">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            What <code>{step.tool}</code> returned
          </summary>
          <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md bg-secondary p-2 text-[11px] leading-snug">{JSON.stringify(step.result, null, 2)}</pre>
        </details>
      </li>
    )
  }

  if (step.step === "decision") {
    return (
      <li className="text-sm">
        <span className="font-medium">Chose: {actionLabel(step.action ?? "")}</span>{" "}
        <span className="text-muted-foreground">({step.by === "model" ? "by the language model, among the allowed actions" : "the policy's action for this kind of case"})</span>
        {step.by === "model" && step.reason && <span className="block text-muted-foreground">{step.reason}</span>}
      </li>
    )
  }

  if (step.step === "guardrail" || step.step === "fallback") {
    return (
      <li className="text-sm">
        <Badge tone="warn" className="mr-2">
          <ShieldAlert /> {step.step === "guardrail" ? "Guardrail" : "Model unavailable"}
        </Badge>
        {step.detail}
      </li>
    )
  }

  return (
    <li className="text-sm">
      <span className="font-medium">
        {step.detail ?? (step.by === "model" ? "Wrote the message, with the model's wording of the finding" : "Wrote the message from the template")}
      </span>
      {step.checks && <span className="text-muted-foreground"> · checks: {step.checks}</span>}
    </li>
  )
}

function Facts({ facts, shown }: { facts: AgentFacts; shown: string }) {
  const charge = facts.charge
  const term = "text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"

  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-2">
      {facts.finding.trim() !== shown.trim() && (
        <div className="sm:col-span-2">
          <dt className={term}>Finding</dt>
          <dd className="break-words">{facts.finding}</dd>
        </div>
      )}
      {facts.carrier && (
        <div>
          <dt className={term}>Carrier</dt>
          <dd>{facts.carrier}</dd>
        </div>
      )}
      {(facts.invoice_numbers ?? []).length > 0 && (
        <div>
          <dt className={term}>Invoice</dt>
          <dd>{(facts.invoice_numbers ?? []).join(", ")}</dd>
        </div>
      )}
      {charge && (
        <div className="sm:col-span-2">
          <dt className={term}>{charge.charge}</dt>
          <dd className="tabular">
            Billed {money(charge.billed, charge.currency)}
            {charge.contracted !== null && <> · contracted {money(charge.contracted, charge.currency)}</>}
            {charge.variance !== null && <> · difference {money(charge.variance, charge.currency)}</>}
            {charge.contracted === null && <> · not on the rate confirmation</>}
          </dd>
        </div>
      )}
      {facts.documents.length > 0 && (
        <div className="sm:col-span-2">
          <dt className={term}>Documents cited</dt>
          <dd>
            <ul className="list-inside list-disc break-all">
              {facts.documents.map((reference) => (
                <li key={reference}>{reference}</li>
              ))}
            </ul>
          </dd>
        </div>
      )}
    </dl>
  )
}

function Heading({ children }: { children: string }) {
  return <h3 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">{children}</h3>
}

/** The message of a pending proposal, editable, with the approve and reject steps */
function DecisionForm({ proposal, canWork, onPrepareAgain }: { proposal: AgentProposalSummary; canWork: boolean; onPrepareAgain: () => void }) {
  const client = useQueryClient()
  const toast = useToast()
  const decide = useDecideProposal()
  const inFlight = useRef(false)
  const [subject, setSubject] = useState(proposal.subject ?? "")
  const [body, setBody] = useState(proposal.body ?? "")
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState("")
  const [reasonError, setReasonError] = useState<string | null>(null)
  const [problem, setProblem] = useState<{ text: string; stale: boolean } | null>(null)

  const hasMessage = proposal.body !== null
  const edited = hasMessage && (subject.trim() !== (proposal.subject ?? "").trim() || body.trim() !== (proposal.body ?? "").trim())
  const emptied = hasMessage && (!subject.trim() || !body.trim())

  const send = async (decision: "approved" | "rejected") => {
    if (inFlight.current) return

    if (decision === "rejected" && reason.trim().length < MIN_REASON) {
      setReasonError(`Write why it is rejected (at least ${MIN_REASON} characters).`)
      return
    }

    setReasonError(null)
    setProblem(null)
    inFlight.current = true

    try {
      const result = await decide.mutateAsync(
        decision === "approved" ? { id: proposal.id, decision, ...(edited ? { subject: subject.trim(), body: body.trim() } : {}) } : { id: proposal.id, decision, note: reason.trim() },
      )

      if (decision === "rejected") toast.success("The proposal was rejected. Nothing was sent.")
      else toast.success(result.noted_in_review_history ? "Approved, and noted in the exception's review history. Nothing was sent: the text is ready to copy." : "Approved. Nothing was sent: the text is ready to copy.")
    } catch (error) {
      const conflict = error instanceof ApiError && error.status === 409
      setProblem({ text: errorMessage(error), stale: conflict })

      // Decided by someone else, or the audit changed: show the current state
      if (conflict || (error instanceof ApiError && error.status === 404)) client.invalidateQueries({ queryKey: ["audit"] })
    } finally {
      inFlight.current = false
    }
  }

  return (
    <div className="space-y-4">
      {hasMessage ? (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="agent-subject">Subject</Label>
            <Input id="agent-subject" value={subject} maxLength={300} onChange={(event) => setSubject(event.target.value)} disabled={!canWork || decide.isPending} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-body">Message</Label>
            <Textarea id="agent-body" value={body} maxLength={5000} rows={15} className="font-mono text-[13px] leading-relaxed" onChange={(event) => setBody(event.target.value)} disabled={!canWork || decide.isPending} />
          </div>
          {edited && (
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              You changed the wording. Your text is what gets approved; the agent's text is kept beside it.
              <button type="button" className="font-medium underline" onClick={() => { setSubject(proposal.subject ?? ""); setBody(proposal.body ?? "") }}>
                Restore the agent's text
              </button>
            </p>
          )}
        </>
      ) : (
        <Alert tone="warn">
          <UserRoundCheck />
          <p>The agent wrote no message for this case: it needs a person's judgement. Work it in the Exception Center, or reject this proposal with a note once it is handled.</p>
        </Alert>
      )}

      {rejecting && (
        <div className="space-y-1.5">
          <Label htmlFor="agent-reason">Reason for rejecting (required)</Label>
          <Textarea id="agent-reason" value={reason} maxLength={1000} onChange={(event) => setReason(event.target.value)} aria-invalid={!!reasonError} aria-describedby={reasonError ? "agent-reason-error" : undefined} disabled={decide.isPending} />
          {reasonError && (
            <p id="agent-reason-error" role="alert" className="text-xs font-medium text-bad">
              {reasonError}
            </p>
          )}
        </div>
      )}

      {problem && (
        <Alert tone="bad" className="items-start">
          <div>
            <p>{problem.text}</p>
            {problem.stale && canWork && (
              <Button size="sm" variant="outline" className="mt-2 bg-card text-foreground" onClick={onPrepareAgain}>
                <RotateCw /> Prepare a new proposal
              </Button>
            )}
          </div>
        </Alert>
      )}

      {canWork ? (
        <div className="flex flex-wrap items-center gap-2">
          {rejecting ? (
            <>
              <Button variant="destructive" onClick={() => send("rejected")} disabled={decide.isPending}>
                {decide.isPending ? "Saving…" : "Reject the proposal"}
              </Button>
              <Button variant="outline" onClick={() => { setRejecting(false); setReasonError(null) }} disabled={decide.isPending}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              {hasMessage && (
                <Button onClick={() => send("approved")} disabled={decide.isPending || emptied}>
                  <Check /> {decide.isPending ? "Saving…" : edited ? "Approve with my edits" : "Approve as written"}
                </Button>
              )}
              <Button variant="outline" onClick={() => setRejecting(true)} disabled={decide.isPending}>
                <X /> Reject
              </Button>
            </>
          )}
          <p className="text-xs text-muted-foreground">Approving records the text and a note in the review history. Nothing is sent.</p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Your role can read proposals but not decide them.</p>
      )}
    </div>
  )
}

/** A decided proposal: what was approved (or why it was rejected), read-only */
function Decided({ proposal }: { proposal: AgentProposalSummary }) {
  const toast = useToast()
  const subject = proposal.final_subject ?? proposal.subject
  const body = proposal.final_body ?? proposal.body

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`)
      toast.success("The message was copied.")
    } catch {
      toast.error("The message could not be copied: select the text instead.")
    }
  }

  if (proposal.status === "rejected") {
    return (
      <Alert tone="info" className="items-start">
        <div>
          <p className="font-medium">
            Rejected by {proposal.decision_by} · {dateTime(proposal.decision_at)}
          </p>
          <p className="mt-0.5 whitespace-pre-wrap break-words">{proposal.decision_note}</p>
        </div>
      </Alert>
    )
  }

  return (
    <div className="space-y-3">
      <Alert tone="ok" className="items-start">
        <MailCheck />
        <div>
          <p className="font-medium">
            Approved {proposal.edited ? "with edits " : ""}by {proposal.decision_by} · {dateTime(proposal.decision_at)}
          </p>
          <p className="mt-0.5">Nothing was sent. Copy the message into your mail to send it.</p>
        </div>
      </Alert>
      <div className="rounded-md border bg-secondary/40 p-4">
        <p className="text-sm font-semibold">{subject}</p>
        <pre className="mt-3 whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed">{body}</pre>
      </div>
      <Button variant="outline" size="sm" onClick={copy}>
        <Copy /> Copy the message
      </Button>
    </div>
  )
}

function CasePanel({ item, actions, canWork }: { item: AgentCase; actions: Record<string, string>; canWork: boolean }) {
  const prepare = usePrepareProposal()
  const inFlight = useRef(false)
  const [useModel, setUseModel] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const proposal = item.proposal
  const detail = useAgentProposal(proposal?.id ?? null)
  const full: AgentProposal | undefined = detail.data && detail.data.id === proposal?.id ? detail.data : undefined

  const run = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setProblem(null)

    try {
      await prepare.mutateAsync({ caseKey: item.case_key, useModel })
    } catch (error) {
      setProblem(errorMessage(error))
    } finally {
      inFlight.current = false
    }
  }

  const prepareControls = canWork && (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant={proposal ? "outline" : "default"} onClick={run} disabled={prepare.isPending}>
          {proposal ? <RotateCw /> : <Wrench />}
          {prepare.isPending ? "The agent is working…" : proposal ? "Prepare a new proposal" : "Prepare a proposal"}
        </Button>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" className="size-4" checked={useModel} onChange={(event) => setUseModel(event.target.checked)} disabled={prepare.isPending} />
          Let the local language model choose the action and reword the finding (slower; its output is checked)
        </label>
      </div>
      {prepare.isPending && useModel && (
        <p role="status" className="text-xs text-muted-foreground">
          The model runs on this server. It can take up to a minute or two the first time.
        </p>
      )}
      {problem && (
        <Alert tone="bad">
          <p>{problem}</p>
        </Alert>
      )}
    </div>
  )

  return (
    <Card className="p-5 sm:p-6" aria-labelledby="agent-case-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="agent-case-title" className="text-lg font-semibold tracking-tight">
            {item.title}
          </h2>
          <p className="text-sm text-muted-foreground">
            Shipment{" "}
            <Link className="font-medium text-foreground underline-offset-2 hover:underline" to={`/shipments/${encodeURIComponent(item.shipment_id)}`}>
              {item.shipment_id}
            </Link>
          </p>
        </div>
        <div className="flex items-center gap-2">
          {item.severity && <StatusBadge status={item.severity} />}
          <CaseBadge proposal={proposal} />
        </div>
      </div>
      <p className="mt-3 break-words text-sm">{item.summary}</p>

      {!proposal && (
        <div className="mt-6 space-y-4">
          <div>
            <Heading>What the agent may do for this case</Heading>
            <ul className="space-y-1 text-sm">
              {item.allowed.map((action, index) => (
                <li key={action}>
                  <span className="font-medium">{actionLabel(action)}</span>
                  {index === 0 && item.allowed.length > 1 && <span className="text-muted-foreground"> (default)</span>}
                  <span className="block text-muted-foreground">{actions[action]}</span>
                </li>
              ))}
            </ul>
          </div>
          {prepareControls || <p className="text-xs text-muted-foreground">Your role can read proposals but not ask for them.</p>}
        </div>
      )}

      {proposal && (
        <div className="mt-6 space-y-6">
          <section aria-label="Proposed action">
            <Heading>Proposed action</Heading>
            <p className="text-[15px] font-semibold">{actionLabel(proposal.action)}</p>
            <p className="text-sm text-muted-foreground">{actions[proposal.action]}</p>
            <p className="mt-2 break-words text-sm">{proposal.rationale}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Badge tone="neutral">{proposal.decided_by === "model" ? "Chosen by the language model" : "Chosen by the policy"}</Badge>
              {proposal.drafted_by !== "none" && <Badge tone="neutral">{proposal.drafted_by === "model" ? "Finding reworded by the model" : "Template wording"}</Badge>}
              {proposal.checks.length === 0 ? <Badge tone="ok">Checks passed</Badge> : <Badge tone="bad">Checks: {proposal.checks.join("; ")}</Badge>}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              Prepared for {proposal.created_by} · {dateTime(proposal.created_at)}
              {proposal.model ? ` · model ${proposal.model}` : " · no model used"}
            </p>
          </section>

          <section aria-label="How the agent worked">
            <Heading>How the agent worked</Heading>
            {detail.isPending && <LoadingBlock rows={2} label="Loading the steps" />}
            {detail.isError && <ErrorState error={detail.error} title="The steps could not be loaded" onRetry={() => detail.refetch()} />}
            {full && (
              <ol className="list-inside list-decimal space-y-2">
                {full.trace.map((step, index) => (
                  <TraceStep key={index} step={step} />
                ))}
              </ol>
            )}
          </section>

          {full && (
            <section aria-label="Facts from the audit">
              <Heading>Facts from the audit</Heading>
              <Facts facts={full.facts} shown={item.summary} />
            </section>
          )}

          <section aria-label="Message to the carrier">
            <Heading>{proposal.status === "pending" ? "Message to the carrier (draft)" : "Message to the carrier"}</Heading>
            {proposal.status === "pending" ? <DecisionForm key={proposal.id} proposal={proposal} canWork={canWork} onPrepareAgain={run} /> : <Decided proposal={proposal} />}
          </section>

          {prepareControls && <div className="border-t pt-4">{prepareControls}</div>}
        </div>
      )}
    </Card>
  )
}

export function AgentInbox() {
  const session = useSession()
  const canView = can(session.data, "exceptions.view")
  const canWork = can(session.data, "exceptions.update")
  const list = useAgentCases(canView)
  const [params, setParams] = useSearchParams()
  const [filter, setFilter] = useState<Filter>("all")

  const cases = useMemo(() => list.data?.cases ?? [], [list.data])
  const tally = useMemo(() => {
    const found = { todo: 0, pending: 0, decided: 0 }
    cases.forEach((item) => (found[stageOf(item)] += 1))
    return found
  }, [cases])

  const shown = filter === "all" ? cases : cases.filter((item) => stageOf(item) === filter)
  const wanted = params.get("case")
  const selected = shown.find((item) => item.case_key === wanted) ?? shown[0] ?? null

  // A filter that hides the selected case moves the selection to the first one shown
  useEffect(() => {
    if (wanted && selected && selected.case_key !== wanted) setParams({ case: selected.case_key }, { replace: true })
  }, [wanted, selected, setParams])

  const header = (
    <PageHeader
      title="Agent Inbox"
      description="For each open case the agent reads the audit, chooses an action its policy allows and drafts the message to the carrier. You approve it, edit it or reject it. The agent never sends anything and never changes an audit result."
    />
  )

  if (session.isPending) return <>{header}<LoadingBlock rows={3} label="Loading" /></>

  if (!canView) {
    return (
      <>
        {header}
        <EmptyState title="Not available for your role" icon={<ShieldAlert className="size-5" />}>
          The agent's proposals are shown to people who can see the audit's exceptions.
        </EmptyState>
      </>
    )
  }

  return (
    <>
      {header}

      {list.isPending && <LoadingBlock rows={4} label="Loading the cases" />}
      {list.isError && <ErrorState error={list.error} title="The cases could not be loaded" onRetry={() => list.refetch()} />}

      {list.data && cases.length === 0 && (
        <EmptyState title="No open cases">When the audit finds an exception or a shipment is missing a document, it appears here for the agent to prepare.</EmptyState>
      )}

      {list.data && cases.length > 0 && (
        <Tabs
          label="Cases by stage"
          value={filter}
          onChange={(id) => setFilter(id as Filter)}
          items={[
            { id: "all", label: "All", badge: <Badge tone="neutral">{cases.length}</Badge> },
            { id: "todo", label: "To prepare", badge: <Badge tone="neutral">{tally.todo}</Badge> },
            { id: "pending", label: "Awaiting your decision", badge: <Badge tone="neutral">{tally.pending}</Badge> },
            { id: "decided", label: "Decided", badge: <Badge tone="neutral">{tally.decided}</Badge> },
          ]}
        >
          {shown.length === 0 ? (
            <EmptyState title="No case at this stage" />
          ) : (
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,21rem)_minmax(0,1fr)]">
              <CaseList cases={shown} selected={selected?.case_key ?? null} onSelect={(key) => setParams({ case: key })} />
              {selected && <CasePanel key={selected.case_key} item={selected} actions={list.data.actions} canWork={canWork} />}
            </div>
          )}
        </Tabs>
      )}
    </>
  )
}
