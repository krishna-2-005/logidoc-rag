/**
 * The shapes the API returns (src/api). They are read-only views: the
 * interface displays what the audit decided and never recalculates it.
 * A value the audit does not have is null, and is shown as "n/a", never 0.
 */

export type Role = "admin" | "reviewer"

export interface Session {
  mode: "local" | "required"
  authenticated: boolean
  user: { username: string; role: Role; label: string } | null
  permissions: string[]
}

export type FinalStatus = "DISCREPANCIES DETECTED" | "NEEDS REVIEW" | "NO DISCREPANCIES" | "NOT RECONCILED" | string

export interface Kpis {
  identified: number
  reconciled: number
  with_discrepancies: number
  needs_review: number
  no_discrepancies: number
  invoice_total: number | null
  invoice_total_covered: number
  invoice_variance: number | null
  invoice_variance_net: number | null
  invoice_variance_covered: number
  discrepancy_rate: number | null
}

export interface ExposureSummary {
  invoices: number
  verified: number
  mismatches: number
  unverifiable: number
  totals_read: number
  totals_missing: number
  stated_total: number | null
  net_difference: number | null
  absolute_variance: number | null
  amount_under_review: number | null
  unverifiable_without_total: number
  mixed_currency: boolean
  currencies: string[]
}

export interface ReviewCounts {
  open: number
  in_review: number
  resolved: number
  dismissed: number
}

export interface Overview {
  empty: boolean
  message?: string
  kpis: Kpis
  metric_definitions: Record<string, string>
  status_counts: Record<string, number>
  category_counts: Record<string, number>
  carriers: { carrier: string; shipments: number; with_discrepancies: number }[]
  exposure: ExposureSummary
  exposure_note: string
  completeness: { ready: number; incomplete: number; unusable_files: number; unidentified_files: number }
  reviews: ReviewCounts
  open_ingestion_errors: number
  unreadable_files: { filename: string; status: string; error: string | null }[]
  unidentified_sources: string[]
}

export interface ShipmentRow {
  shipment_id: string
  shipment_key: string
  reconciled: boolean
  error: string | null
  carrier: string | null
  origin: string | null
  destination: string | null
  quantity_status: string | null
  delivery_status: string | null
  invoice_status: string | null
  final_status: FinalStatus
  invoice_total: number | null
  invoice_difference: number | null
  discrepancy_count: number
  review_count: number
  discrepancy_categories: string[]
  needs_review: boolean
}

export interface ShipmentList {
  shipments: ShipmentRow[]
  total: number
  carriers: string[]
  statuses: string[]
  categories: string[]
}

export interface Evidence {
  source?: string
  page?: number | null
  document_type?: string
  text?: string
  field?: string
  [key: string]: unknown
}

export interface QuantityAudit {
  bol: number | null
  pod: number | null
  difference: number | null
  status: string
  reason: string
  evidence: Evidence[]
}

export interface DeliveryAudit {
  expected: string | null
  actual: string | null
  status: string
  days_late: number | null
  reason: string
  evidence: Evidence[]
}

export interface InvoiceAudit {
  base_freight: number | null
  fuel_surcharge: number | null
  detention_charge: number | null
  other_charges: number | null
  total: number | null
  line_items: [string, number | null][]
  line_item_sum: number | null
  difference: number | null
  breakdown: string | null
  status: string
  reason: string
  evidence: Evidence[]
}

export interface ReconciliationResult {
  success: boolean
  error?: string
  shipment_id?: string
  final_status?: FinalStatus
  carrier?: { bol: string | null; invoice: string | null; pod: string | null; bol_invoice_status: string; bol_pod_status: string }
  route?: { origin: string | null; destination: string | null; invoice_origin: string | null; invoice_destination: string | null; origin_status: string; destination_status: string }
  quantity?: QuantityAudit
  delivery?: DeliveryAudit
  invoice?: InvoiceAudit
  discrepancies?: { category: string; description: string }[]
  review_items?: { category: string; reason: string }[]
  unreadable_files?: string[]
}

export interface ReviewRow {
  exception_key: string
  shipment_key: string
  shipment_id: string
  category: string
  status: "open" | "in_review" | "resolved" | "dismissed" | "disputed" | "waived"
  assignee: string | null
  assigned_at: string | null
  evidence_refs: string[]
  approval_state: "pending" | "approved" | "rejected" | null
  approval_by: string | null
  resolved_by: string | null
  needs_recheck: number
  absent_since: string | null
  created_at: string
  updated_at: string
  note: string | null
  age_days?: number
}

export type WorkflowAction = "assign" | "start" | "note" | "resolve" | "dismiss" | "dispute" | "waive" | "reopen" | "approve" | "reject"

/** The amount an exception puts in question, when the audit can determine one (never 0 for unknown) */
export interface FinancialImpact {
  amount: number
  currency: string | null
  basis: string
}

export interface ExceptionListItem extends ReviewRow {
  detected: boolean
  description: string | null
  severity: string | null
  kind: string | null
  financial_impact: FinancialImpact | null
  recommended_action: string | null
  audit_outcome: string | null
  evidence: string[]
  invoice_numbers: string[]
  allowed_actions: WorkflowAction[]
}

export interface ExceptionList {
  exceptions: ExceptionListItem[]
  total: number
  assignees: string[]
  categories: string[]
  statuses: string[]
}

export interface ReviewEvent {
  id: number
  exception_key: string
  event_type: string
  from_status: string | null
  to_status: string
  actor: string | null
  actor_role: string | null
  authenticated: number
  assignee: string | null
  note: string | null
  evidence_refs: string[]
  created_at: string
  shipment_id?: string
  category?: string
}

export interface ExceptionDetail {
  exception_key: string
  shipment_id: string
  category: string
  kind: string
  severity: string
  description: string
  evidence: string[]
  review: ReviewRow
  allowed_actions: WorkflowAction[]
  history: ReviewEvent[]
}

export interface EvidenceRow {
  source: string | null
  page: number | null
  document_type: string | null
  shipment_id: string | null
  text: string | null
}

/** The deterministic explanation of one exception (never language-model text). */
export interface Explanation {
  exception_key: string
  shipment_id: string
  category: string
  kind: string
  severity: string
  finding: string
  expected: string | null
  observed: string | null
  difference_text: string | null
  rule: string | null
  reason: string | null
  conflicting: boolean
  sources: EvidenceRow[]
  evidence_note: string | null
  excluded_foreign_evidence: number
  next_step: string | null
  caveat: string | null
}

export interface DocumentFile {
  filename: string
  status: string
  status_text: string
  document_type: string | null
  shipment_id: string | null
  shipment_key: string | null
  total_pages: number | null
  text_pages: number | null
  size: number
  sha256: string
  error: string | null
  references: { shipment_id: string; audit: string; page: number | null; document_type: string | null; text: string | null }[]
  ingestion: { status: string; code: string | null; message: string | null; attempts: number; updated_at: string } | null
}

export interface CompletenessRow {
  shipment_id: string
  shipment_key: string
  readiness: "ready" | "incomplete"
  documents: number
  indexed_documents: number | null
  files: string[]
  by_type: Record<string, string[]>
  missing: string[]
  warnings: string[]
  next_step: string
}

export interface Completeness {
  shipments: CompletenessRow[]
  unidentified: { filename: string; document_type: string | null; message: string }[]
  unusable: { filename: string; status: string; message: string; error: string | null; pages: number | null; pages_with_text: number | null }[]
  duplicates: string[][]
}

export interface DocumentsPayload {
  files: DocumentFile[]
  completeness: Completeness
}

export interface Snapshot {
  id: number
  shipment_id: string
  created_at: string
  final_status: string | null
  discrepancy_count: number
  review_count: number
  carrier: string | null
  [key: string]: unknown
}

export interface Findings {
  finding_key: string
  category: string
  summary: string
  [key: string]: unknown
}

export interface SnapshotChanges {
  first: boolean
  input_changed: boolean
  status_change: [string | null, string | null] | null
  new: Findings[]
  reappeared: Findings[]
  persistent: Findings[]
  changed: Findings[]
  resolved: Findings[]
  unverified: Findings[]
  value_changes: { field: string; label: string; previous: unknown; current: unknown }[]
  state_changes: { audit: string; previous: string; current: string }[]
}

export interface TimelineEntry {
  snapshot: Snapshot & { runs: { run_id: number; created_at: string }[]; findings: Findings[]; freight_audit?: FreightAudit | null }
  changes: SnapshotChanges
}

export type FreightOutcome = "MATCHED" | "MATCHED_WITH_TOLERANCE" | "DISCREPANCY" | "INSUFFICIENT_EVIDENCE" | "DUPLICATE" | "PENDING_REVIEW"

export interface FreightSource {
  file: string
  page: number | null
  document_type: string
  lines?: string[]
  /** an approved correction supplied the value */
  corrected?: boolean
}

/** One charge-level comparison: contract (rate confirmation) against the invoice */
export interface FreightCharge {
  charge: string
  kind: "charge" | "total" | "arithmetic"
  rule: string
  expected: number | null
  billed: number | null
  variance: number | null
  currency: string | null
  expected_source: FreightSource | null
  billed_source: FreightSource | null
  outcome: FreightOutcome
  explanation: string
  evidence: { source: string; page: number | null; document_type: string; text: string }[]
}

/** One reference comparison (carrier, route, dates, weight, invoice number, ...) */
export interface FreightCheck {
  check: string
  outcome: FreightOutcome
  explanation: string
  values: { document_type: string; file: string; page?: number | null; value: unknown }[]
}

/** GET /api/shipments/{id} freight_audit: the invoice matched against contract and execution evidence */
export interface FreightAudit {
  outcome: FreightOutcome | null
  explanation: string[]
  documents: { contract: string[]; execution: string[]; invoice: string[] }
  currency: string | null
  charges: FreightCharge[]
  checks: FreightCheck[]
  financial_impact: { currency: string | null; billed_above_contract: number; without_evidence: number; pending_review: number } | null
  tolerances: Record<string, { absolute: number; percent: number }>
  /** Approved extraction corrections used, each with the value it replaced */
  corrections_applied?: {
    correction_id: number
    file: string
    document_type: string
    field: string
    original_state: string
    original_value: unknown
    corrected_value: unknown
    proposed_by: string | null
    approved_by: string | null
    decided_at: string | null
  }[]
  corrections_ignored?: { correction_id: number; file: string; field: string; reason: string }[]
  /** What the audit read: each document with its fingerprint */
  inputs?: { file: string; sha256: string; document_type: string; status: string; extractor_version: string }[]
  audited_at?: string
}

export interface ShipmentDetail {
  shipment_id: string
  shipment_key: string
  result: ReconciliationResult
  exceptions: (ExceptionListItem | (Record<string, unknown> & { exception_key: string; category: string; description: string; review_status: string }))[]
  explanations: Explanation[]
  documents: DocumentFile[]
  history: TimelineEntry[]
  freight_audit?: FreightAudit | null
}

export interface Proportion {
  count: number
  n: number
  rate: number | null
  low: number | null
  high: number | null
}

export interface VarianceGroup {
  currency: string
  invoices_checked: number
  mismatches: number
  net: number | null
  absolute: number | null
  unknown_amount: number
}

export interface Figures {
  shipments: number
  delay: Proportion
  shortage: Proportion
  invoice_mismatch: Proportion
  discrepancy: Proportion
  needs_review: Proportion
  average_days_late: { value: number | null; n: number }
  variance: VarianceGroup[]
}

export interface Scorecard extends Figures {
  carrier: string
  sufficient: boolean
  rank: number | null
}

export interface Trends {
  empty: boolean
  insufficient_reason: string | null
  observations: number
  shipments: number
  period: string
  series: (Figures & { period: string })[]
  carriers: { carriers: Scorecard[]; ranked: number; notes: string[]; minimum_sample: number }
  categories: { category: string; shipments_affected: number; audit_observations: number; shipments_repeating: number; carriers: string[] }[]
  notes: string[]
  definitions: Record<string, string>
  options: { carriers: string[]; statuses: string[]; categories: string[]; first: string | null; last: string | null }
}

/** GET /api/ready (status words only, never paths or error text) */
export interface Readiness {
  status: "ready" | "degraded" | "not_ready"
  checks: Record<string, { ok: boolean; [key: string]: unknown }>
}

/** A stretch of text, cut by the server to a readable length */
export interface CutText {
  text: string
  characters: number
  truncated: boolean
}

/** GET /api/documents/pipeline: how one stored PDF was processed (read back, nothing re-written) */
export interface PipelineTrace {
  filename: string
  size: number
  sha256: string
  ingestion: { status: string | null; message: string | null; chunks_indexed: number | null; attempts: number | null; received_at: string | null; finished_at: string | null; seconds: number | null } | null
  validation: { ok: boolean; code: string | null; pages: number | null; text_pages: number | null; warnings: string[]; ms: number }
  extraction: { engine: string; ms: number; characters: number; pages: ({ page: number } & CutText)[] } | null
  classification: { document_type: string | null; shipment_id: string | null; identifiers: Record<string, string> } | null
  chunking: { chunk_size: number; overlap: number; ms: number; chunks: ({ page: number; chunk: number } & CutText)[] } | null
  embedding: { model: string }
  index: { collection: string; available: boolean; vectors: { id: string; dimensions: number; preview: number[]; norm: number; metadata: Record<string, string | number> }[] } | null
}

/** One invoice of GET /api/exposure */
export interface InvoiceExposure {
  shipment_id: string
  shipment_key: string
  carrier: string | null
  invoice_status: string | null
  classification: "verified" | "mismatch" | "unverifiable" | string
  stated_total: number | null
  line_item_sum: number | null
  signed_difference: number | null
  absolute_difference: number | null
  amount_under_review: number | null
  currency: string | null
  discrepancy_categories: string[]
}

export interface Exposure {
  rows: Record<string, unknown>[]
  summary: ExposureSummary
  by_carrier: { carrier: string; [key: string]: unknown }[]
  by_category: { category: string; [key: string]: unknown }[]
  metric_definitions: Record<string, string>
  note: string
}

export interface RunSupersedes {
  shipment_key: string
  old_run_id: number
  correction_ids: number[]
}

export interface RunSupersededBy {
  shipment_key: string
  new_run_id: number
  correction_ids: number[]
}

export interface AuditRun {
  id: number
  created_at: string
  label: string | null
  shipments_checked: number
  snapshots_written: number
  /** null for a run recorded before inputs were recorded */
  calculation_version: string | null
  supersedes: RunSupersedes[]
  superseded_by: RunSupersededBy[]
}

// ---------------------------------------------------------------------------
// Structured extraction, corrections and recorded audit inputs (src/api/routes_extraction.py)
// ---------------------------------------------------------------------------

export type FieldState = "EXTRACTED" | "MISSING" | "UNPARSEABLE" | "UNREADABLE" | "UNSUPPORTED" | "CONFLICTING"

export interface FieldAlternative {
  value: unknown
  page: number | null
  /** "unparseable" for an occurrence that could not be read */
  problem?: string
}

export interface ExtractedField {
  name: string
  state: FieldState
  /** typed: number, ISO date text, text, {name, address_lines}, {amount, unit}; null unless EXTRACTED */
  value: unknown
  /** always null in stored extractions: the document text is never kept */
  raw_text: string | null
  source_file: string | null
  /** null when it is not known: never guessed */
  page: number | null
  method: string | null
  validation: "valid" | "warning" | "invalid" | "not_checked"
  basis: string | null
  warnings: string[]
  alternatives: FieldAlternative[]
  needs_review: boolean
}

export interface ExtractedLineItem {
  description: string
  amount: number
  quantity: number | null
  rate: number | null
  page: number | null
  warnings: string[]
}

export interface ExtractionPayload {
  filename: string
  document_type: string
  status: "extracted" | "partial" | "needs_ocr" | "unreadable"
  pages: number | null
  pages_without_text: number[]
  extractor_version: string
  fields: Record<string, ExtractedField>
  line_items: ExtractedLineItem[]
  unclassified_amounts: { label: string; page: number | null; reason: string }[]
  excluded_amounts: { label: string; page: number | null; reason: string }[]
  /** charges stated as a percentage with no basis: no amount is calculated and the invoice needs review */
  percentage_charges?: { label: string; percent: number; page: number | null }[]
  warnings: string[]
  review_reasons: string[]
  error: string | null
}

export interface ExtractionSummary {
  id: number
  filename: string
  sha256: string
  extractor_version: string
  document_type: string
  status: ExtractionPayload["status"]
  shipment_id: string | null
  shipment_key: string | null
  created_at: string
  correction_count: number
  pending_count: number
  /** names this content was seen under; null while the store awaits its schema upgrade */
  alias_count?: number | null
  has_type_conflict?: boolean | null
}

export interface ExtractionAlias {
  id: number
  filename: string
  inferred_type: string
  relation: "original" | "same_type" | "type_conflict"
  first_seen_at: string
  seen_by: string | null
}

/** A finding of the cross-document checks of one shipment (report-only; no value is chosen) */
export interface CrossDocumentIssue {
  code: string
  severity: "error" | "warning" | "info"
  message: string
  sources: string[]
}

export interface ExtractionList {
  extractions: ExtractionSummary[]
  extractor_version: string
  /** Present when the list is asked for one shipment */
  cross_document_issues?: CrossDocumentIssue[]
}

export type CorrectionStatus = "legacy" | "pending" | "approved" | "rejected"

export interface Correction {
  id: number
  extraction_id: number
  field_name: string
  previous: { value: unknown; state: FieldState | string; source: string }
  corrected: unknown
  reason: string
  actor: string
  authenticated: boolean
  at: string
  /** the correction of this field the proposer saw; null when there was none */
  based_on: number | null
  legacy: boolean
  status: CorrectionStatus
  decision_id?: number | null
  decision?: "approved" | "rejected" | null
  decision_note?: string | null
  decided_by?: string | null
  decided_at?: string | null
  filename?: string
  document_type?: string
  shipment_key?: string | null
  extractor_version?: string
}

export interface EffectiveField {
  extracted: { value: unknown; state: FieldState; page: number | null }
  proposed: Correction | null
  approved: Correction | null
  /** what a further proposal must name as based_on */
  latest_correction_id: number | null
  /** what an audit may consume: the approved correction, else the extracted value */
  value: unknown
  state: FieldState
  source: "extracted" | "approved_correction"
  page: number | null
  correction_id: number | null
}

export interface ExtractionDetail {
  id: number
  filename: string
  sha256: string
  extractor_version: string
  document_type: string
  status: ExtractionPayload["status"]
  shipment_id: string | null
  shipment_key: string | null
  created_at: string
  payload: ExtractionPayload
  effective: Record<string, EffectiveField>
  corrections: Correction[]
  limitations: string[]
  aliases?: ExtractionAlias[]
  /** false while the store awaits its schema upgrade (no alias table yet) */
  aliases_available?: boolean
  /** an invoice's charges with what was read, proposed and approved for each (absent from older servers) */
  line_items?: LineItemView[]
}

/** One charge of an invoice extraction (GET /api/extractions/{id} line_items) */
export interface LineItemView {
  index: number
  field_name: string
  extracted: { description: string; amount: number; page: number | null }
  proposed: Correction | null
  approved: Correction | null
  /** the approval is pinned to this line as read here */
  applies: boolean
  latest_correction_id: number | null
  /** what the freight audit reads */
  amount: number
  source: "extracted" | "approved_correction"
  correction_id: number | null
}

export interface PendingList {
  pending: Correction[]
}

export interface DecisionResult {
  decision_id: number
  correction_id: number
  decision: "approved" | "rejected"
  note: string | null
  actor: string
  at: string
  proposed_by: string
  extraction_id: number
  field_name: string
  document_type: string
  filename: string
  shipment_key: string | null
  corrected: unknown
  recompute: {
    status: "not_needed" | "recorded" | "failed" | "no_recorded_history" | "no_calculation_consumes_this_field" | "no_shipment" | "not_authorized" | "re_audit_required"
    run_id?: number | null
    shipments?: string[]
    message?: string
  }
}

export interface StaleShipment {
  shipment_key: string
  recorded_run_id: number
  missing_correction_ids: number[]
  stale_run_ids: number[]
  /** a missing correction is a line-item correction: recorded only by a controlled re-audit */
  controlled?: boolean
  controlled_correction_ids?: number[]
}

export interface StoreMigration {
  attempt: "none" | "failed" | "unfinished" | "succeeded" | "unverified"
  /** a fixed code, never free text */
  code: string | null
  at: string | null
  record: "ok" | "missing" | "ignored" | "unreadable"
}

export interface Staleness {
  stale: StaleShipment[]
  /** false while the correction store is damaged or from a newer version */
  corrections_available: boolean
  /** shipments whose stored extractions come from another extractor version than the current one */
  outdated_cross_checks?: { shipment_key: string; shipment_id: string; fields: string[]; extractor_versions: string[]; current_version: string }[]
  /** what the extraction store file is: absent, older, migration_pending, current, unavailable or migration_failed */
  store?: {
    state: "absent" | "older" | "migration_pending" | "current" | "unavailable" | "migration_failed"
    version: number | null
    reason: string
    /**
     * The migration command's durable status record, reconciled by the server with the database (the database decides).
     * attempt "failed" and "unfinished" are only ever sent for a store whose history the record was written for.
     */
    migration?: StoreMigration | null
  }
}

export interface RecomputeResult {
  recorded: boolean
  run_id: number | null
  shipments: string[]
  /** shipments left to a controlled re-audit (present only when there are some) */
  re_audit_required?: string[]
}

export interface IntegrityReport {
  ok: boolean
  corrections_checked: number
  decisions_checked: number
  extractions_checked: number
  unchained_legacy: number
  problems: string[]
}

export interface RunInput {
  id: number
  run_id: number
  shipment_key: string
  shipment_id: string
  field_name: string
  /** typed value; null when unresolved */
  value: unknown
  source: "legacy_reader" | "approved_correction" | "tms_resolution"
  resolved: boolean
  state: string
  correction_id: number | null
  extraction_id: number | null
  extractor_version: string | null
  document: string | null
  /** null when it is not known */
  page: number | null
  validation: string | null
  warnings: string[]
  consumed_by: string[]
  structured: { extraction_id: number; state: string; value: unknown; agrees: boolean | null } | null
  calculation_version: string
  /** the TMS record beside the value (runs recorded before have none) */
  tms?: { external_id: string; integration_name: string; value: unknown; state: TmsState; resolution_id: number | null } | null
}

export interface RunInputs {
  run_id: number
  inputs: RunInput[]
  /** false for a run recorded before inputs were recorded (nothing is reconstructed) */
  recorded: boolean
  superseded_by: Record<string, number | null>
}

export interface IngestionRecord {
  id: number
  filename: string
  status: "queued" | "processing" | "indexed" | "partial" | "failed" | "unsupported"
  code: string | null
  message: string | null
  action: string | null
  document_type: string | null
  shipment_id: string | null
  pages: number | null
  text_pages: number | null
  chunks_indexed: number | null
  attempts: number
  resolved: number
  actor: string | null
  updated_at: string
  can_retry?: boolean
}

export interface IngestionRegister {
  files: IngestionRecord[]
  summary: Record<string, number>
  actions: { at: string; action: string; filename: string; detail: string | null; actor: string | null }[]
}

export interface UploadSummary {
  indexed: number
  partial: number
  duplicates: number
  failed: number
  unsupported: number
  corpus_changed: boolean
  errors: string[]
  files: IngestionRecord[]
}

export interface Settings {
  auth_mode: string
  resolution_needs_approval: boolean
  minimum_note_length: number
  /** The release the server runs (src/release.py); absent from servers older than 1.0.0-rc.1 */
  release?: string
  resolution_needs_evidence: boolean
  upload_limit_mb: number
  max_files_per_upload: number
  language_model: string
  embedding_model: string
  ocr: string
  currency_handling: string
  editable_here: boolean
}

export interface UserAccount {
  username: string
  role: Role
  active: number
  locked_until: string | null
  created_at: string
  password_changed_at: string
}

export interface ChatReply {
  answer: string
  status: string | null
  answer_method: string | null
  scope: unknown
  evidence: Evidence[]
  generated: boolean
  notice: string
}

export interface AssistantReply {
  status: "answered" | "insufficient_evidence" | "clarification" | "refused"
  shipment_id: string | null
  answer: string
  findings: { label: string; value: string | number | null; status: string }[]
  citations: { source: string | null; page: number | null; document_type: string | null; shipment_id: string | null; text: string | null }[]
  uncertainty: string[]
  next_steps: string[]
  tools_used: { name: string; arguments: Record<string, unknown> }[]
  generated: boolean
}

// ---------------------------------------------------------------------------
// Carrier intelligence (GET /api/carriers, /api/carriers/{key})
// ---------------------------------------------------------------------------

/** A rate with the count and denominator it is based on; rate is null (never 0) when n is 0 */
export interface RateFigure {
  count: number
  n: number
  rate: number | null
  low: number | null
  high: number | null
}

export interface CarrierMoney {
  currency: string
  invoices_with_total: number
  invoiced_total: number | null
  invoices_compared_with_contract: number
  contracted_total: number | null
  audited_billed_total: number | null
  verified_variance: number | null
  average_invoice_variance: number | null
  cost_per_shipment: number | null
}

export interface CarrierFigures {
  shipments: number
  delivery: { completed: number; measured: number; on_time: number; late: number; on_time_rate: RateFigure; average_delay_days: number | null; not_measured: Record<string, number> }
  financial: { by_currency: CarrierMoney[]; invoices: number; invoices_total_not_read: number }
  documents: { shipments: number; complete: number; missing_bol: number; missing_invoice: number; missing_pod: number; completeness_rate: RateFigure }
  audit: {
    invoices: number
    audited_against_contract: number
    without_contract: number
    matched: number
    discrepant: number
    pending_review: number
    insufficient_evidence: number
    duplicate: number
    audit_pass_rate: RateFigure
    arithmetic_checked: number
    arithmetic_match: number
    arithmetic_mismatch: number
    arithmetic_needs_review: number
    invoice_accuracy_rate: RateFigure
  }
  exceptions: {
    total: number
    open: number
    by_status: Record<string, number>
    by_category: Record<string, number>
    exceptions_per_shipment: number | null
    repeated: { category: string; shipments: string[] }[]
    amounts: Record<"open" | "disputed" | "waived" | "resolved", { currency: string; amount: number; exceptions: number }[]>
  }
}

export interface CarrierMonth {
  month: string
  shipments: number
  measured: number
  on_time: number
  late: number
  on_time_rate: RateFigure
  invoiced: { currency: string; total: number; invoices: number }[]
  arithmetic_mismatches: number
  contract_discrepancies: number
  exceptions: number
}

/** A carrier's master data (GET /api/carrier-registry): validated identifiers and contact */
export interface RegisteredCarrier {
  id: number
  legal_name: string
  trading_name: string | null
  scac: string | null
  mc_number: string | null
  dot_number: string | null
  contact_name: string | null
  contact_email: string | null
  contact_phone: string | null
}

export interface CarrierCard extends CarrierFigures {
  carrier_key: string
  carrier: string
  names: string[]
  /** Its master data when an administrator registered it and linked its document names; null otherwise */
  registered?: RegisteredCarrier | null
}

export interface CarrierIntelligence {
  period: { start: string | null; end: string | null }
  definitions: Record<string, string>
  carriers: CarrierCard[]
  unattributed: { not_stated: string[]; conflicting: { shipment_id: string; names: string[] }[]; undated_excluded: string[] }
  possible_duplicates: string[][]
  totals: CarrierFigures
  monthly: CarrierMonth[]
}

export interface CarrierShipmentRow {
  shipment_id: string
  shipment_key: string
  date: string | null
  date_basis: string | null
  final_status: string
  delivery_status: string | null
  measured: boolean
  not_measured_reason: string | null
  days_late: number | null
  invoice_total: number | null
  currency: string
  arithmetic_status: string | null
  freight_outcome: string | null
  contracted: number | null
  contract_variance: number | null
  complete: boolean
  missing: string[]
  exceptions: { exception_key: string; category: string; severity: string | null; review_status: string }[]
}

export interface CarrierDetail extends CarrierCard {
  identifier: string | null
  contact: string | null
  identity_note: string
  period: { start: string | null; end: string | null }
  definitions: Record<string, string>
  monthly: CarrierMonth[]
  shipment_count: number
  offset: number
  limit: number
  shipment_rows: CarrierShipmentRow[]
}

// ---------------------------------------------------------------------------
// Carrier registry management (GET /api/carrier-registry/...)
// ---------------------------------------------------------------------------

export type RegistrationStatus = "active" | "on_hold" | "inactive"

export interface RegisteredCarrierRecord extends RegisteredCarrier {
  created_by: string
  created_at: string
  updated_at: string
  document_names: string[]
  status: RegistrationStatus
  address_line1: string | null
  address_line2: string | null
  city: string | null
  region: string | null
  postal_code: string | null
  country: string | null
  /** Link requests waiting for this carrier (the paged list and the detail only) */
  pending_requests?: number | null
}

export interface CarrierPage {
  carriers: RegisteredCarrierRecord[]
  total: number
  offset: number
  limit: number
}

export interface LinkRequest {
  id: number
  name_key: string
  display_name: string
  /** null: the request unlinks the name */
  carrier_id: number | null
  reason: string
  proposed_by: string
  proposed_at: string
  decision: "approved" | "rejected" | null
  decided_by: string | null
  decided_at: string | null
  decision_note: string | null
  carrier_legal_name?: string | null
  current_carrier_id?: number | null
  current_carrier_legal_name?: string | null
}

export interface LinkQueue {
  requests: LinkRequest[]
  total: number
  offset: number
  limit: number
}

export interface NameLink {
  name_key: string
  display_name: string
  carrier_id: number
  request_id: number
  linked_at: string
  proposed_by: string | null
  decided_by: string | null
  legal_name: string
}

export interface RegistryEvent {
  id: number
  at: string
  actor: string
  action: string
  carrier_id: number | null
  request_id: number | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
}

export interface RegistryEventPage {
  events: RegistryEvent[]
  total: number
  offset: number
  limit: number
}

export interface CarrierRegistryDetail {
  carrier: RegisteredCarrierRecord
  name_links: NameLink[]
  pending_requests: LinkRequest[]
  recent_decisions: LinkRequest[]
  /** null for a role that cannot read the history of the registry */
  history: RegistryEventPage | null
  /** The Carrier Intelligence key of this carrier (GET /api/carriers/{key}); null until a document name is linked */
  intelligence_key: string | null
}

export interface CarrierReference {
  id: number
  legal_name: string
}

export interface DocumentName {
  name_key: string
  name: string
  spellings: string[]
  shipments: number
  shipment_ids: string[]
  documents: { shipment_id: string; file: string | null; document_type: string | null }[]
  state: "linked" | "pending" | "unlinked"
  linked_carrier: CarrierReference | null
  pending_request: { id: number; carrier_id: number | null; carrier_legal_name: string | null; proposed_by: string; proposed_at: string; reason: string } | null
  /** Registered carriers with the same name apart from case and punctuation: a hint, never applied */
  suggestions: CarrierReference[]
}

export interface DocumentNamePage {
  names: DocumentName[]
  total: number
  offset: number
  limit: number
  counts: Record<"unlinked" | "pending" | "linked", number>
}

// ---------------------------------------------------------------------------
// Webhooks, scheduled jobs and TMS/ERP integrations (administrators)
// ---------------------------------------------------------------------------

export interface WebhookConfiguration {
  delivery_enabled: boolean
  problems: string[]
  event_types: { type: string; description: string }[]
  https_only: boolean
  private_destinations_allowed: boolean
  timeout_seconds: number
  max_attempts: number
  rotation_grace_hours: number
  signature: { signature_header: string; timestamp_header: string; event_id_header: string; scheme: string; tolerance_seconds: number }
}

export interface EndpointStats {
  deliveries: number
  succeeded: number
  failed: number
  waiting: number
  success_rate: number | null
  last_attempt_at: string | null
  last_success_at: string | null
  last_failure_at: string | null
  window_days: number
}

export interface WebhookEndpoint {
  id: number
  name: string
  /** Query values masked */
  url: string
  event_types: string[]
  enabled: boolean
  archived: boolean
  secret_version: number
  secret_rotated_at: string
  previous_secret_expires_at: string | null
  rotation_in_progress: boolean
  created_by: string
  created_at: string
  updated_at: string
  archived_at: string | null
  archived_by: string | null
  stats: EndpointStats
}

export interface ChangeRecord {
  id: number
  at: string
  actor: string
  action: string
  before: unknown
  after: unknown
}

export interface WebhookEndpointDetail extends WebhookEndpoint {
  changes: ChangeRecord[]
}

export interface WebhookSecretIssued {
  endpoint: WebhookEndpoint
  /** Shown this once */
  secret: string
  note: string
}

export type DeliveryStatus = "pending" | "sending" | "retrying" | "succeeded" | "failed" | "cancelled"

export interface WebhookDelivery {
  id: number
  event_id: string
  endpoint_id: number
  endpoint_name: string
  event_type: string
  occurred_at: string
  status: DeliveryStatus
  attempts: number
  cycle_attempts: number
  next_attempt_at: string | null
  last_attempt_at: string | null
  last_status_code: number | null
  last_error: string | null
  test: boolean
  manual_retries: number
  last_retry_by: string | null
  last_retry_at: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
}

export interface DeliveryAttempt {
  id: number
  attempt: number
  trigger: string
  started_at: string
  duration_ms: number | null
  status_code: number | null
  outcome: "succeeded" | "retry" | "failed"
  error: string | null
  detail: string | null
}

export interface WebhookDeliveryDetail extends WebhookDelivery {
  payload_preview: Record<string, unknown>
  attempt_log: DeliveryAttempt[]
  retryable: boolean
}

export interface DeliveryPage {
  deliveries: WebhookDelivery[]
  total: number
  offset: number
  limit: number
}

export interface ScheduledJob {
  name: string
  description: string
  enabled: boolean
  interval_seconds: number
  next_run_at: string
  last_started_at: string | null
  last_finished_at: string | null
  last_success_at: string | null
  last_failure_at: string | null
  last_error: string | null
  consecutive_failures: number
  max_retries: number
  timeout_seconds: number
  running: boolean
  running_here: boolean
  delayed: boolean
  delay_seconds: number
  updated_at: string
}

export interface SchedulerStatus {
  configured: boolean
  running_here: boolean
  owner: { since: string; heartbeat_at: string; this_process: boolean; stale: boolean } | null
  jobs: ScheduledJob[]
  webhook_delivery: { enabled: boolean; problems: string[] }
}

export interface JobRun {
  id: number
  job: string
  trigger: string
  requested_by: string | null
  started_at: string
  finished_at: string | null
  status: "running" | "succeeded" | "failed" | "interrupted"
  duration_ms: number | null
  delay_seconds: number | null
  summary: unknown
  error_category: string | null
  error_message: string | null
  ran_here: boolean
}

export interface JobRunPage {
  runs: JobRun[]
  total: number
  offset: number
  limit: number
}

export interface ProviderInfo {
  key: string
  label: string
  description: string
  entities: string[]
  accepts_audit_runs: boolean
  sandbox: boolean
  available: boolean
  unavailable_reason: string | null
  default_credential_env: string | null
}

export type SyncStatus = "running" | "succeeded" | "partial" | "failed" | "interrupted"

export interface SyncRun {
  id: number
  integration_id: number
  trigger: string
  requested_by: string | null
  started_at: string
  finished_at: string | null
  status: SyncStatus
  cursor_before: Record<string, unknown>
  cursor_after: Record<string, unknown>
  fetched: number
  imported: number
  updated: number
  unchanged: number
  /** Records ignored because a newer version was already stored */
  stale?: number
  duplicates: number
  rejected: number
  conflicts: number
  pages: number
  retries: number
  error_category: string | null
  error_message: string | null
}

export interface SyncRunDetail extends SyncRun {
  rejections: { id: number; entity: string; external_id: string | null; reason: string; at: string }[]
}

export interface SyncRunPage {
  runs: SyncRun[]
  total: number
  offset: number
  limit: number
}

export interface Integration {
  id: number
  name: string
  provider: string
  enabled: boolean
  settings: Record<string, unknown>
  /** The environment variable holding the credential (never its value) */
  credential_env: string | null
  credential_configured: boolean
  sync_interval_seconds: number
  next_sync_at: string | null
  cursor: Record<string, unknown>
  connection_status: "untested" | "connected" | "auth_failed" | "error"
  connection_checked_at: string | null
  connection_error: string | null
  last_success_at: string | null
  last_failure_at: string | null
  last_error: string | null
  consecutive_failures: number
  running: boolean
  created_by: string
  created_at: string
  updated_at: string
  last_run: SyncRun | null
  totals: { imported: number; updated: number; rejected: number; runs: number }
  records: Record<string, number>
}

export interface IntegrationDetail extends Integration {
  changes: ChangeRecord[]
}

export interface IntegrationList {
  integrations: Integration[]
  providers: ProviderInfo[]
}

export interface ConnectionTest {
  ok: boolean
  category: string | null
  detail: string
  latency_ms: number
}

export interface ImportedRecord {
  id: number
  integration_id: number
  provider: string
  entity: "shipments" | "carriers"
  external_id: string
  source_updated_at: string
  content_hash: string
  data: Record<string, unknown>
  first_run_id: number
  last_run_id: number
  created_at: string
  updated_at: string
  corrected_fields: string[]
}

export interface ImportedRecordDetail extends ImportedRecord {
  received: Record<string, unknown>
  corrections: Record<string, unknown>
  versions: { id: number; run_id: number | null; change: string; content_hash: string; kept_fields: string[]; actor: string | null; at: string }[]
  override_history: { id: number; field: string; value: unknown; cleared: boolean; reason: string; actor: string; at: string }[]
}

export interface RecordPage {
  records: ImportedRecord[]
  total: number
  offset: number
  limit: number
}

// ---------------------------------------------------------------------------
// Monitoring (recorded deliveries and sync runs only)
// ---------------------------------------------------------------------------

export interface MonitoringWindow {
  start: string
  end: string
  days: number
}

export interface WebhookMonitoring {
  window: MonitoringWindow
  totals: {
    deliveries: number
    succeeded: number
    failed: number
    waiting: number
    cancelled: number
    attempts: number
    retry_attempts: number
    /** succeeded / (succeeded + failed); null when none finished */
    success_rate: number | null
  }
  last_success_at: string | null
  last_failure_at: string | null
  endpoints: { endpoint_id: number; name: string; enabled: boolean; archived: boolean; deliveries: number; succeeded: number; failed: number; waiting: number; last_success_at: string | null; last_failure_at: string | null }[]
  event_types: { event_type: string; deliveries: number; succeeded: number; failed: number; waiting: number }[]
  errors: { category: string; attempts: number }[]
  daily: { day: string; succeeded: number; failed: number; waiting: number; attempts: number; latency_p50_ms: number | null; latency_p95_ms: number | null }[]
}

export interface SyncCounts {
  runs: number
  succeeded: number
  partial: number
  failed: number
  interrupted: number
  imported: number
  updated: number
  rejected: number
  retries: number
}

export interface IntegrationDashboard {
  window: MonitoringWindow
  /** success_rate: succeeded / finished runs (succeeded, partial, failed); null without any */
  totals: SyncCounts & { success_rate: number | null }
  daily: { day: string; succeeded: number; partial: number; failed: number; interrupted: number; imported: number; updated: number; rejected: number }[]
  errors: { category: string; runs: number }[]
  integrations: {
    id: number
    name: string
    provider: string
    enabled: boolean
    connection_status: Integration["connection_status"]
    connection_error: string | null
    last_success_at: string | null
    last_failure_at: string | null
    next_sync_at: string | null
    last_error: string | null
    consecutive_failures: number
    running: boolean
    records: Record<string, number>
    window: SyncCounts & { error_categories: Record<string, number> }
    recent_runs: SyncRun[]
  }[]
}

// ---------------------------------------------------------------------------
// Controlled re-audit and TMS comparison
// ---------------------------------------------------------------------------

export interface FreightImpact {
  currency: string | null
  billed_above_contract: number
  without_evidence: number
  pending_review: number
}

export interface ReAuditFinding {
  finding_key: string
  category: string
  severity: string
  summary: string
  difference: number | null
}

/** GET /api/shipments/{id}/re-audit: what recording a re-audit would change against the latest recorded run */
export interface ReAuditPreview {
  shipment_id: string
  shipment_key: string
  needed: boolean
  /** send it back to record exactly this state */
  token: string
  recorded: { run_id: number; recorded_at: string; label: string | null; final_status: string | null; freight_outcome: FreightOutcome | null; financial_impact: FreightImpact | null } | null
  current: { final_status: string | null; freight_outcome: FreightOutcome | null; financial_impact: FreightImpact | null }
  status_change: (string | null)[] | null
  value_changes: { field: string; label: string; previous: unknown; current: unknown }[]
  state_changes: { audit: string; previous: string; current: string }[]
  findings: { new: ReAuditFinding[]; resolved: ReAuditFinding[]; changed: ReAuditFinding[]; unverified: ReAuditFinding[] }
  corrections: { applied: number[]; added: number[]; line_items: number[] }
  tms_resolutions: number[]
  open_tms_conflicts: number
}

export interface ReAuditRecorded {
  recorded: boolean
  run_id: number
  shipment_id: string
  shipment_key: string
  previous_run_id: number | null
  snapshot_written: boolean
  corrections_added: number[]
  tms_resolutions: number[]
}

export interface ReAuditQueue {
  re_audits: { shipment_id: string; shipment_key: string; recorded_run_id: number; line_item_correction_ids: number[]; tms_resolution_ids: number[] }[]
}

export type TmsState = "agrees" | "not_compared" | "conflict" | "document_missing" | "resolved_document" | "resolved_tms" | "protected"

export interface TmsMatch {
  integration_id: number
  integration_name: string
  provider: string
  record_id: number
  external_id: string
  reference: string | null
  status: string | null
  source_updated_at: string
  imported_at: string
  first_run_id: number
  last_run_id: number
  corrected_fields: string[]
  data: Record<string, unknown>
}

export interface TmsResolution {
  id: number
  choice: "document" | "tms"
  reason: string
  actor: string
  at: string
  record_id: number
  external_id: string
  source_updated_at: string | null
  tms_value: string | number | null
  document_value: string | number | null
}

export interface TmsComparison {
  field: string
  label: string
  consumed: boolean
  tms_field: string
  tms_value: string | number | null
  document_value: string | number | null
  /** the values as written (tms_value and document_value are in the compared form a decision names) */
  tms_text: string | number | null
  document_text: string | number | null
  document_state: string
  document_source: string | null
  state: TmsState
  open: boolean
  tms_corrected_by_hand: boolean
  choices: ("document" | "tms")[]
  resolution: TmsResolution | null
  currency: { tms: string | null; documents: string | null } | null
  protected_by: number | null
}

/** GET /api/shipments/{id}/tms */
export interface TmsShipmentView {
  shipment_id: string
  shipment_key: string
  /** an integration store exists */
  configured: boolean
  match: TmsMatch | null
  matches: TmsMatch[]
  ambiguous: boolean
  comparisons: TmsComparison[]
  open_conflicts: number
  applied_resolution_ids: number[]
  history: (TmsResolution & { shipment_key: string; field: string; integration_id: number })[]
  unavailable: { integration_id: number | null; reason: string }[]
}

export interface TmsResolutionResult {
  resolution: TmsResolution & { shipment_key: string; field: string; integration_id: number }
  shipment_id: string
  re_audit: "required" | "not_needed"
}

export interface TmsConflictQueue {
  conflicts: { shipment_id: string; shipment_key: string; field: string | null; label: string; state: string; tms_value: unknown; document_value: unknown; integration_name: string | null; external_id: string | null }[]
  unavailable: { integration_id: number | null; reason: string }[]
}

// ---------------------------------------------------------------------------
// Shipment risk analytics and reporting
// ---------------------------------------------------------------------------

export type RiskCategory = "low" | "medium" | "high" | "critical"

export interface RiskStamp {
  version: string
  digest: string
}

export interface RiskThresholds {
  medium: number
  high: number
  critical: number
}

export interface RiskEvidence {
  type: "exception" | "document" | "freight_audit" | "amount"
  reference: string
  category?: string | null
  severity?: string | null
  status?: string | null
  amount?: number | null
  currency?: string | null
}

export interface RiskFactor {
  signal: string
  label: string
  /** unavailable: its evidence could not be read (never counted as "no risk") */
  status: "scored" | "clear" | "unavailable"
  points: number
  max: number
  uncapped_points: number
  detail: string
  evidence: RiskEvidence[]
  not_counted: RiskEvidence[]
}

export interface RiskRow {
  shipment_id: string
  shipment_key: string
  carrier_key: string | null
  carrier: string
  date: string | null
  final_status: string | null
  freight_outcome: string | null
  open_exceptions: number
  score: number
  category: RiskCategory
  partial: boolean
  top_factors: { signal: string; label: string; points: number }[]
}

export interface RiskShipmentPage {
  rows: RiskRow[]
  total: number
  offset: number
  limit: number
  model: RiskStamp
}

export interface RiskShipment extends Omit<RiskRow, "top_factors"> {
  date_basis: string | null
  currency: string
  factors: RiskFactor[]
  unavailable: string[]
  basis: "current" | "recorded"
  model: RiskStamp
  thresholds: RiskThresholds
}

export interface RiskOverview {
  model: RiskStamp & { thresholds: RiskThresholds }
  totals: { shipments: number; high_risk: number; partial: number; mean_score: number | null; by_category: Record<RiskCategory, number> }
  histogram: { band: string; lower: number; upper: number; count: number }[]
  exceptions: { category: string; total: number; by_status: Record<string, number> }[]
  carriers: { carrier_key: string | null; carrier: string; shipments: number; mean_score: number; high_risk: number; by_category: Record<RiskCategory, number>; partial: number; top_signals: { signal: string; label: string; shipments: number }[] }[]
  signals: { signal: string; label: string; shipments_scored: number; shipments_unavailable: number; points: number }[]
}

export interface RiskTrends {
  model: RiskStamp
  period: "month" | "week"
  points: { period: string; shipments: number; mean_score: number; high_risk: number; by_category: Record<RiskCategory, number> }[]
  signals_used: string[]
  signals_unavailable: string[]
  note: string
}

export interface ReportDefinition {
  report: ReportName
  title: string
  description: string
  filters: string[]
  date_basis: string
}

export type ReportName = "freight-audit-summary" | "discrepancies" | "carrier-performance" | "corrections"

export interface ReportCatalog {
  reports: ReportDefinition[]
  options: { carriers: { key: string; name: string }[]; outcomes: string[]; statuses: string[]; categories: string[] }
  can_view_history: boolean
}

export interface ReportPreview {
  report: ReportName
  title: string
  description: string
  generated_at: string
  date_basis: string
  filters: string[]
  provenance: string[]
  columns: { key: string; label: string; kind: "text" | "count" | "money" | "date" | "number" }[]
  rows: Record<string, unknown>[]
  total_rows: number
  offset: number
  limit: number
  totals: { title: string; rows: { label: string; value: number | null; display: string; note: string | null }[] }[]
  notes: string[]
}

// ---------------------------------------------------------------------------
// Back-office agent (src/api/routes_agent.py)
// ---------------------------------------------------------------------------

export type AgentProposalStatus = "pending" | "approved" | "rejected" | "superseded"

/** One step of the agent on a case, in the order it happened */
export interface AgentTraceStep {
  step: "tool" | "decision" | "guardrail" | "fallback" | "draft"
  /** tool: the tool called, with its arguments and what it returned */
  tool?: string
  arguments?: Record<string, unknown>
  result?: unknown
  /** decision: the action chosen, by the policy or the model, and why */
  action?: string
  by?: string
  reason?: string
  /** guardrail, fallback, an escalation without a message */
  detail?: string
  /** draft: "passed", or the problems found */
  checks?: string
}

export interface AgentCharge {
  charge: string
  billed: number | null
  contracted: number | null
  variance: number | null
  currency: string | null
  outcome: string | null
  billed_document: string | null
  contract_document: string | null
}

/** What the agent worked from: the findings, amounts and document references of the audit (no document text) */
export interface AgentFacts {
  shipment_id: string
  carrier?: string | null
  origin?: string | null
  destination?: string | null
  invoice_numbers?: string[]
  title: string
  finding: string
  documents: string[]
  missing_documents?: string[]
  charge?: AgentCharge | null
  recommended_action?: string | null
}

/** A proposal as the case list carries it: without its facts and trace */
export interface AgentProposalSummary {
  id: number
  case_key: string
  shipment_key: string
  shipment_id: string
  kind: string
  title: string
  action: string
  rationale: string
  decided_by: "policy" | "model"
  subject: string | null
  body: string | null
  drafted_by: "template" | "model" | "none"
  checks: string[]
  agent_version: string
  model: string | null
  status: AgentProposalStatus
  created_at: string
  created_by: string
  decision_at: string | null
  decision_by: string | null
  decision_note: string | null
  final_subject: string | null
  final_body: string | null
  edited: boolean
}

export interface AgentProposal extends AgentProposalSummary {
  facts: AgentFacts
  trace: AgentTraceStep[]
}

export interface AgentCase {
  case_key: string
  kind: string
  shipment_id: string
  shipment_key: string
  title: string
  summary: string
  severity: string | null
  /** The actions the policy allows for this kind of case; the first is the default */
  allowed: string[]
  proposal: AgentProposalSummary | null
}

export interface AgentCaseList {
  cases: AgentCase[]
  counts: Record<AgentProposalStatus, number>
  /** Every action with its description */
  actions: Record<string, string>
}

export interface AgentDecisionResult extends AgentProposal {
  noted_in_review_history: boolean
}
