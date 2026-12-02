import { useQueryClient } from "@tanstack/react-query"
import {
  BadgeDollarSign,
  Calculator,
  Check,
  Clock,
  CloudOff,
  Copy,
  FileText,
  FileX2,
  GitBranch,
  Info,
  Mail,
  MailCheck,
  PackageMinus,
  PenLine,
  Receipt,
  RotateCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserRoundCheck,
  X,
  type LucideIcon,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { PageHeader } from "@/components/common/PageHeader"
import { StatusBadge } from "@/components/common/StatusBadge"
import { EmptyState, ErrorState, LoadingBlock, errorMessage } from "@/components/common/states"
import { useToast } from "@/components/common/toast"
import { Alert } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Label, Textarea } from "@/components/ui/input"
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

const KIND_ICONS: Record<string, LucideIcon> = {
  charge_over_contract: BadgeDollarSign,
  charge_not_contracted: Receipt,
  quantity_shortage: PackageMinus,
  delivery_delay: Clock,
  invoice_mismatch: Calculator,
  missing_document: FileX2,
}

type Filter = "all" | "todo" | "pending" | "decided"

/** Where a case stands for the person working the inbox */
export function stageOf(item: AgentCase): Exclude<Filter, "all"> {
  if (!item.proposal) return "todo"
  return item.proposal.status === "pending" ? "pending" : "decided"
}

function KindIcon({ kind, className }: { kind: string; className?: string }) {
  const Icon = KIND_ICONS[kind] ?? Info

  return (
    <span aria-hidden="true" className={cn("grid shrink-0 place-items-center rounded-xl bg-accent text-primary ring-1 ring-primary/15", className)}>
      <Icon className="size-[46%]" />
    </span>
  )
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
    <Card className="overflow-hidden p-1.5" role="list" aria-label="Cases">
      {cases.map((item) => {
        const active = item.case_key === selected

        return (
          <div key={item.case_key} role="listitem">
            <button
              type="button"
              onClick={() => onSelect(item.case_key)}
              aria-current={active ? "true" : undefined}
              className={cn(
                "relative flex w-full items-start gap-3 rounded-[10px] px-3 py-3 text-left transition-colors hover:bg-accent/60",
                active && "bg-accent shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.18)] before:absolute before:inset-y-3 before:left-0 before:w-[3px] before:rounded-r-full before:bg-primary hover:bg-accent",
              )}
            >
              <KindIcon kind={item.kind} className={cn("size-9", active ? "bg-card" : "")} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-semibold">{item.title}</span>
                <span className="block text-xs text-muted-foreground">{item.shipment_id}</span>
                <span className="mt-1.5 block">
                  <CaseBadge proposal={item.proposal} />
                </span>
              </span>
            </button>
          </div>
        )
      })}
    </Card>
  )
}

type StepState = "done" | "now" | "waiting" | "good" | "bad" | "skipped"

const STEP_LOOK: Record<StepState, { dot: string; text: string }> = {
  done: { dot: "border-primary bg-primary text-primary-foreground", text: "text-foreground" },
  now: { dot: "border-warn bg-warn-soft text-warn ring-4 ring-warn/15", text: "text-foreground" },
  waiting: { dot: "border-border bg-card text-muted-foreground", text: "text-muted-foreground" },
  good: { dot: "border-ok bg-ok text-white", text: "text-foreground" },
  bad: { dot: "border-bad bg-bad text-white", text: "text-foreground" },
  skipped: { dot: "border-border bg-muted text-muted-foreground", text: "text-muted-foreground" },
}

/** The path of a case, left to right: what the agent has done and where the person comes in */
function Progress({ proposal }: { proposal: AgentProposalSummary | null }) {
  const escalated = proposal?.action === ESCALATE
  const agent: StepState = proposal ? "done" : "waiting"
  const last: { name: string; state: StepState } = !proposal
    ? { name: "Your decision", state: "waiting" }
    : proposal.status === "approved"
      ? { name: "Approved by a person", state: "good" }
      : proposal.status === "rejected"
        ? { name: "Rejected by a person", state: "bad" }
        : { name: "Your decision", state: "now" }

  const steps: { name: string; state: StepState }[] = [
    { name: "Investigate", state: agent },
    { name: "Decide", state: agent },
    { name: escalated ? "No message" : "Draft", state: escalated ? "skipped" : agent },
    { name: "Check", state: escalated ? "skipped" : agent },
    last,
  ]

  return (
    <ol aria-label="Progress of this case" className="flex items-start">
      {steps.map((step, index) => (
        <li key={index} className="relative flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center">
          {index > 0 && <span aria-hidden="true" className={cn("absolute right-1/2 top-[13px] h-0.5 w-full -translate-y-1/2", step.state === "waiting" ? "bg-border" : "bg-primary/35")} />}
          <span aria-hidden="true" className={cn("relative z-10 grid size-7 place-items-center rounded-full border text-[11px] font-semibold", STEP_LOOK[step.state].dot)}>
            {step.state === "done" || step.state === "good" ? <Check className="size-3.5" /> : step.state === "bad" ? <X className="size-3.5" /> : index + 1}
          </span>
          <span className={cn("px-1 text-[11.5px] font-medium leading-tight", STEP_LOOK[step.state].text)}>{step.name}</span>
        </li>
      ))}
    </ol>
  )
}

const TRACE_LOOK: Record<AgentTraceStep["step"], { icon: LucideIcon; dot: string }> = {
  tool: { icon: Search, dot: "bg-accent text-primary ring-primary/15" },
  decision: { icon: GitBranch, dot: "bg-accent text-primary ring-primary/15" },
  guardrail: { icon: ShieldAlert, dot: "bg-warn-soft text-warn ring-warn/25" },
  fallback: { icon: CloudOff, dot: "bg-warn-soft text-warn ring-warn/25" },
  draft: { icon: PenLine, dot: "bg-accent text-primary ring-primary/15" },
}

/** One step of the agent, in words; the raw result of a tool call is one click away */
function TraceStep({ step, last }: { step: AgentTraceStep; last: boolean }) {
  const look = TRACE_LOOK[step.step] ?? TRACE_LOOK.tool
  const Icon = look.icon
  let content

  if (step.step === "tool") {
    content = (
      <>
        <span className="font-medium">{TOOL_LABELS[step.tool ?? ""] ?? `Called ${step.tool}`}</span>
        <details className="mt-1">
          <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
            What <code className="rounded bg-muted px-1 py-0.5 text-[11px]">{step.tool}</code> returned
          </summary>
          <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/60 p-3 text-[11px] leading-snug">{JSON.stringify(step.result, null, 2)}</pre>
        </details>
      </>
    )
  } else if (step.step === "decision") {
    content = (
      <>
        <span className="font-medium">Chose: {actionLabel(step.action ?? "")}</span>{" "}
        <span className="text-muted-foreground">({step.by === "model" ? "by the language model, among the allowed actions" : "the policy's action for this kind of case"})</span>
        {step.by === "model" && step.reason && <span className="block text-muted-foreground">{step.reason}</span>}
      </>
    )
  } else if (step.step === "guardrail" || step.step === "fallback") {
    content = (
      <>
        <span className="font-medium text-warn">{step.step === "guardrail" ? "Guardrail" : "Model unavailable"}</span>
        <span className="block">{step.detail}</span>
      </>
    )
  } else {
    content = (
      <>
        <span className="font-medium">{step.detail ?? (step.by === "model" ? "Wrote the message, with the model's wording of the finding" : "Wrote the message from the template")}</span>
        {step.checks && <span className="text-muted-foreground"> · checks: {step.checks}</span>}
      </>
    )
  }

  return (
    <li className="relative flex gap-3 pb-4 last:pb-0">
      {!last && <span aria-hidden="true" className="absolute bottom-0 left-[15px] top-8 w-px bg-border" />}
      <span aria-hidden="true" className={cn("relative z-10 grid size-8 shrink-0 place-items-center rounded-full ring-1", look.dot)}>
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1 pt-1 text-sm">{content}</div>
    </li>
  )
}

function Figure({ name, value, tone }: { name: string; value: string; tone?: "bad" }) {
  return (
    <div className={cn("rounded-lg border px-3.5 py-2.5", tone === "bad" ? "border-bad/20 bg-bad-soft/60" : "bg-muted/40")}>
      <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">{name}</dt>
      <dd className={cn("tabular mt-0.5 text-[17px] font-semibold tracking-tight", tone === "bad" && "text-bad")}>{value}</dd>
    </div>
  )
}

function Facts({ facts, shown }: { facts: AgentFacts; shown: string }) {
  const charge = facts.charge
  const term = "text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground"

  return (
    <dl className="space-y-4 text-sm">
      {facts.finding.trim() !== shown.trim() && (
        <div>
          <dt className={term}>Finding</dt>
          <dd className="mt-0.5 break-words">{facts.finding}</dd>
        </div>
      )}

      {charge && (
        <div>
          <p className={term}>{charge.charge}</p>
          <div className="mt-1.5 grid gap-2 sm:grid-cols-3">
            <Figure name="Billed" value={money(charge.billed, charge.currency)} />
            <Figure name="Contracted" value={charge.contracted === null ? "Not on the rate confirmation" : money(charge.contracted, charge.currency)} />
            {charge.variance !== null && <Figure name="Difference" value={money(charge.variance, charge.currency)} tone="bad" />}
          </div>
        </div>
      )}

      {(facts.carrier || (facts.invoice_numbers ?? []).length > 0) && (
        <div className="grid gap-4 sm:grid-cols-2">
          {facts.carrier && (
            <div>
              <dt className={term}>Carrier</dt>
              <dd className="mt-0.5 font-medium">{facts.carrier}</dd>
            </div>
          )}
          {(facts.invoice_numbers ?? []).length > 0 && (
            <div>
              <dt className={term}>Invoice</dt>
              <dd className="mt-0.5 font-medium">{(facts.invoice_numbers ?? []).join(", ")}</dd>
            </div>
          )}
        </div>
      )}

      {facts.documents.length > 0 && (
        <div>
          <dt className={term}>Documents cited</dt>
          <dd className="mt-1.5">
            <ul className="flex flex-wrap gap-2">
              {facts.documents.map((reference) => (
                <li key={reference} className="flex max-w-full items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-xs shadow-card">
                  <FileText className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                  <span className="break-all">{reference}</span>
                </li>
              ))}
            </ul>
          </dd>
        </div>
      )}
    </dl>
  )
}

function Heading({ children }: { children: string }) {
  return <h3 className="mb-3 text-[11.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">{children}</h3>
}

/** The frame of a message: who it is for and whether it has gone anywhere (it never has) */
function MessageCard({ carrier, state, children, footer }: { carrier?: string | null; state: "draft" | "approved"; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-xl border bg-card shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/50 px-4 py-2.5">
        <p className="flex items-center gap-2 text-[13px] font-medium">
          <Mail className="size-4 text-primary" aria-hidden="true" />
          {carrier ? <>To {carrier}</> : "To the carrier"}
        </p>
        <Badge tone={state === "approved" ? "ok" : "neutral"}>{state === "approved" ? "Approved · not sent" : "Draft · not sent"}</Badge>
      </div>
      {children}
      {footer && <div className="border-t bg-muted/40 px-4 py-3">{footer}</div>}
    </div>
  )
}

/** The message of a pending proposal, editable, with the approve and reject steps */
function DecisionForm({ proposal, carrier, canWork, onPrepareAgain }: { proposal: AgentProposalSummary; carrier?: string | null; canWork: boolean; onPrepareAgain: () => void }) {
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

  const decision = canWork ? (
    <div className="flex flex-wrap items-center gap-2">
      {rejecting ? (
        <>
          <Button variant="destructive" onClick={() => send("rejected")} disabled={decide.isPending}>
            {decide.isPending ? "Saving…" : "Reject the proposal"}
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setRejecting(false)
              setReasonError(null)
            }}
            disabled={decide.isPending}
          >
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
  )

  const extras = (
    <>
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
    </>
  )

  if (!hasMessage) {
    return (
      <div className="space-y-4">
        <Alert tone="warn">
          <UserRoundCheck />
          <p>The agent wrote no message for this case: it needs a person's judgement. Work it in the Exception Center, or reject this proposal with a note once it is handled.</p>
        </Alert>
        {extras}
        {decision}
      </div>
    )
  }

  const field = "w-full border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 disabled:opacity-100"

  return (
    <div className="space-y-4">
      <MessageCard carrier={carrier} state="draft" footer={decision}>
        <div className="flex items-baseline gap-3 border-b px-4 py-2.5">
          <Label htmlFor="agent-subject" className="shrink-0 text-muted-foreground">
            Subject
          </Label>
          <input id="agent-subject" value={subject} maxLength={300} onChange={(event) => setSubject(event.target.value)} disabled={!canWork || decide.isPending} className={cn(field, "text-sm font-semibold outline-none")} />
        </div>
        <div className="px-4 pb-2 pt-3">
          <Label htmlFor="agent-body" className="sr-only">
            Message
          </Label>
          <textarea
            id="agent-body"
            value={body}
            maxLength={5000}
            rows={15}
            onChange={(event) => setBody(event.target.value)}
            disabled={!canWork || decide.isPending}
            className={cn(field, "resize-y text-[13.5px] leading-relaxed outline-none")}
          />
        </div>
      </MessageCard>

      {edited && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          You changed the wording. Your text is what gets approved; the agent's text is kept beside it.
          <button
            type="button"
            className="font-medium text-primary underline"
            onClick={() => {
              setSubject(proposal.subject ?? "")
              setBody(proposal.body ?? "")
            }}
          >
            Restore the agent's text
          </button>
        </p>
      )}

      {extras}
    </div>
  )
}

/** A decided proposal: what was approved (or why it was rejected), read-only */
function Decided({ proposal, carrier }: { proposal: AgentProposalSummary; carrier?: string | null }) {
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
      <MessageCard
        carrier={carrier}
        state="approved"
        footer={
          <Button variant="outline" size="sm" onClick={copy}>
            <Copy /> Copy the message
          </Button>
        }
      >
        <p className="border-b px-4 py-2.5 text-sm font-semibold">{subject}</p>
        <pre className="whitespace-pre-wrap break-words px-4 py-3 font-sans text-[13.5px] leading-relaxed">{body}</pre>
      </MessageCard>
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
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button variant={proposal ? "outline" : "default"} size={proposal ? "default" : "lg"} onClick={run} disabled={prepare.isPending}>
          {proposal ? <RotateCw /> : <Sparkles />}
          {prepare.isPending ? "The agent is working…" : proposal ? "Prepare a new proposal" : "Prepare a proposal"}
        </Button>
        <label className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" className="size-4 shrink-0 accent-[hsl(var(--primary))]" checked={useModel} onChange={(event) => setUseModel(event.target.checked)} disabled={prepare.isPending} />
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
    <Card className="overflow-hidden" aria-labelledby="agent-case-title">
      {/* The case, and where it stands */}
      <div className="border-b bg-gradient-to-b from-accent/70 to-card px-5 pb-5 pt-5 sm:px-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3.5">
            <KindIcon kind={item.kind} className="size-11 bg-card shadow-card" />
            <div className="min-w-0">
              <h2 id="agent-case-title" className="text-[19px] font-semibold tracking-[-0.015em]">
                {item.title}
              </h2>
              <p className="text-sm text-muted-foreground">
                Shipment{" "}
                <Link className="font-medium text-primary underline-offset-2 hover:underline" to={`/shipments/${encodeURIComponent(item.shipment_id)}`}>
                  {item.shipment_id}
                </Link>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {item.severity && <StatusBadge status={item.severity} />}
            <CaseBadge proposal={proposal} />
          </div>
        </div>
        <p className="mt-3.5 break-words text-sm leading-relaxed">{item.summary}</p>
        <div className="mt-5 rounded-xl border bg-card/80 px-3 py-3.5 shadow-card">
          <Progress proposal={proposal} />
        </div>
      </div>

      <div className="px-5 py-6 sm:px-6">
        {!proposal && (
          <div className="space-y-5">
            <div>
              <Heading>What the agent may do for this case</Heading>
              <ul className="grid gap-2.5 sm:grid-cols-2">
                {item.allowed.map((action, index) => (
                  <li key={action} className={cn("rounded-lg border px-3.5 py-3 text-sm", index === 0 ? "border-primary/25 bg-accent/60" : "bg-muted/30")}>
                    <span className="font-semibold">{actionLabel(action)}</span>
                    {index === 0 && item.allowed.length > 1 && <span className="text-muted-foreground"> (default)</span>}
                    <span className="mt-0.5 block text-[13px] leading-snug text-muted-foreground">{actions[action]}</span>
                  </li>
                ))}
              </ul>
            </div>
            {prepareControls || <p className="text-xs text-muted-foreground">Your role can read proposals but not ask for them.</p>}
          </div>
        )}

        {proposal && (
          <div className="space-y-7">
            <section aria-label="Proposed action" className="rounded-xl border border-primary/20 bg-accent/50 p-4 sm:p-5">
              <div className="flex items-start gap-3.5">
                <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[hsl(222_96%_62%)] to-[hsl(250_84%_58%)] text-white shadow-[0_6px_14px_-6px_hsl(231_90%_55%/0.8)]">
                  <Sparkles className="size-[18px]" />
                </span>
                <div className="min-w-0">
                  <h3 className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-accent-foreground">Proposed action</h3>
                  <p className="mt-0.5 text-[17px] font-semibold tracking-tight">{actionLabel(proposal.action)}</p>
                  <p className="text-sm text-muted-foreground">{actions[proposal.action]}</p>
                  <p className="mt-2 break-words text-sm">{proposal.rationale}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Badge tone="neutral" className="bg-card">
                      {proposal.decided_by === "model" ? "Chosen by the language model" : "Chosen by the policy"}
                    </Badge>
                    {proposal.drafted_by !== "none" && (
                      <Badge tone="neutral" className="bg-card">
                        {proposal.drafted_by === "model" ? "Finding reworded by the model" : "Template wording"}
                      </Badge>
                    )}
                    {proposal.checks.length === 0 ? (
                      <Badge tone="ok">
                        <ShieldCheck /> Checks passed
                      </Badge>
                    ) : (
                      <Badge tone="bad">Checks: {proposal.checks.join("; ")}</Badge>
                    )}
                  </div>
                  <p className="mt-3 text-xs text-muted-foreground">
                    Prepared for {proposal.created_by} · {dateTime(proposal.created_at)}
                    {proposal.model ? ` · model ${proposal.model}` : " · no model used"}
                  </p>
                </div>
              </div>
            </section>

            <div className="grid gap-7 2xl:grid-cols-2">
              <section aria-label="How the agent worked">
                <Heading>How the agent worked</Heading>
                {detail.isPending && <LoadingBlock rows={2} label="Loading the steps" />}
                {detail.isError && <ErrorState error={detail.error} title="The steps could not be loaded" onRetry={() => detail.refetch()} />}
                {full && (
                  <ol>
                    {full.trace.map((step, index) => (
                      <TraceStep key={index} step={step} last={index === full.trace.length - 1} />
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
            </div>

            <section aria-label="Message to the carrier">
              <Heading>{proposal.status === "pending" ? "Message to the carrier (draft)" : "Message to the carrier"}</Heading>
              {proposal.status === "pending" ? (
                <DecisionForm key={proposal.id} proposal={proposal} carrier={full?.facts.carrier} canWork={canWork} onPrepareAgain={run} />
              ) : (
                <Decided proposal={proposal} carrier={full?.facts.carrier} />
              )}
            </section>

            {prepareControls && <div className="border-t pt-5">{prepareControls}</div>}
          </div>
        )}
      </div>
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

  if (session.isPending)
    return (
      <>
        {header}
        <LoadingBlock rows={3} label="Loading" />
      </>
    )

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

  const tab = (count: number, tone: "neutral" | "warn" = "neutral") => <Badge tone={count > 0 ? tone : "neutral"}>{count}</Badge>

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
            { id: "all", label: "All", badge: tab(cases.length) },
            { id: "todo", label: "To prepare", badge: tab(tally.todo) },
            { id: "pending", label: "Awaiting your decision", badge: tab(tally.pending, "warn") },
            { id: "decided", label: "Decided", badge: tab(tally.decided) },
          ]}
        >
          {shown.length === 0 ? (
            <EmptyState title="No case at this stage" />
          ) : (
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
              <CaseList cases={shown} selected={selected?.case_key ?? null} onSelect={(key) => setParams({ case: key })} />
              {selected && <CasePanel key={selected.case_key} item={selected} actions={list.data.actions} canWork={canWork} />}
            </div>
          )}
        </Tabs>
      )}
    </>
  )
}
