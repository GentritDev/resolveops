import { RESEND_FALLBACK_FROM_EMAIL } from '@/src/lib/resend-preset'

export const SUPPORT_EMAIL = RESEND_FALLBACK_FROM_EMAIL

export type AuditLine = {
  time: string
  event: string
  detail: string
}

export type DemoAuditEvent = AuditLine & { actor?: string }

export const STATE_CHAIN = ['NEW', 'TRIAGED', 'PENDING_APPROVAL', 'APPROVED', 'EXECUTING', 'EXECUTED'] as const

export const BRANCH_STATES = ['REJECTED', 'ESCALATED', 'FAILED'] as const

export const DEMO_TICKET = {
  requestId: 'RSL-8F2A',
  receivedAt: '2026-12-29 14:32:08 UTC',
  channel: 'Public intake portal',
  classification: 'Billing — duplicate charge',
  priority: 'High priority',
  customerRequest:
    'I was charged twice after changing my plan yesterday. Can you check the extra charge?',
  proposedAction: {
    id: 'issue_refund',
    label: 'Refund the duplicate charge',
    note: 'Proposed only. Nothing is executed while the ticket waits at the gate.',
  },
  draftResponse:
    'I’m sorry about the duplicate charge. I’ve reviewed the billing activity and will make sure the extra charge is resolved.',
  gate: {
    state: 'PENDING_APPROVAL',
    title: 'Human approval required',
    note: 'Execution is paused at this gate. A person must approve the action and reply before anything is sent.',
  },
  execution: {
    label: 'Held at the approval gate',
    detail: 'No email, webhook, or customer-visible change has been made.',
  },
  demoLabel: 'Demo data',
  demoNote: 'Sample ticket RSL-8F2A — demo data, not a live customer request.',
  auditPending: [
    { time: '14:32:08', event: 'ticket_created', detail: 'portal: /support/demo' },
    { time: '14:32:11', event: 'risk_scored', detail: 'drivers: billing · repeat contact' },
    { time: '14:32:12', event: 'status_transition', detail: 'NEW → TRIAGED · ai_agent' },
    { time: '14:32:12', event: 'status_transition', detail: 'TRIAGED → PENDING_APPROVAL · ai_agent' },
  ] satisfies DemoAuditEvent[],
  auditResolved: [
    { time: '14:41:26', event: 'status_transition', detail: 'PENDING_APPROVAL → APPROVED · human_operator' },
    { time: '14:41:26', event: 'status_transition', detail: 'APPROVED → EXECUTING · system' },
    { time: '14:41:28', event: 'status_transition', detail: 'EXECUTING → EXECUTED · system' },
    { time: '14:41:28', event: 'execution_succeeded', detail: 'provider: resend · simulated (demo)' },
  ] satisfies DemoAuditEvent[],
}

export type WorkflowStep = {
  id: string
  label: string
  title: string
  body: string
  stateLine: string
}

export const WORKFLOW_STEPS: WorkflowStep[] = [
  {
    id: 'intake',
    label: 'Step 01',
    title: 'Intake and triage',
    body: 'A request arrives through the public intake portal or the API. AI classifies it, scores risk, matches a runbook, proposes an action, and drafts a reply — with the tool trace stored on the ticket.',
    stateLine: 'NEW → TRIAGED',
  },
  {
    id: 'gate',
    label: 'Step 02',
    title: 'Approval gate',
    body: 'The ticket parks in PENDING_APPROVAL. A reviewer reads the request and the reasoning, edits the reply or the action if needed, then approves, rejects, or escalates. Nothing is sent while it waits.',
    stateLine: 'TRIAGED → PENDING_APPROVAL',
  },
  {
    id: 'execute',
    label: 'Step 03',
    title: 'Audited execution',
    body: 'Approval moves the ticket to APPROVED, then EXECUTING. The executor delivers the reply by Resend email or HMAC-signed webhook with an idempotency key, then records EXECUTED or FAILED.',
    stateLine: 'APPROVED → EXECUTING → EXECUTED',
  },
  {
    id: 'record',
    label: 'Step 04',
    title: 'Immutable record',
    body: 'Every decision, transition, delivery, and failure is appended to an audit trail your team can inspect at any time. Audit rows cannot be updated or deleted.',
    stateLine: 'audit_events · append-only',
  },
]

export type Capability = {
  id: string
  title: string
  body: string
}

export const CAPABILITIES: Capability[] = [
  {
    id: 'trace',
    title: 'Triage that shows its work',
    body: 'Classification, risk score, runbook match, proposed action, and draft reply are stored together with the tool trace that produced them, so a reviewer can check the reasoning before approving.',
  },
  {
    id: 'gate',
    title: 'Approval gate by default',
    body: 'PENDING_APPROVAL is the only route to execution. A ticket cannot jump from TRIAGED to APPROVED, and the console only ever offers the legal next step.',
  },
  {
    id: 'machine',
    title: 'A strict ticket state machine',
    body: 'NEW → TRIAGED → PENDING_APPROVAL → APPROVED → EXECUTING → EXECUTED, with REJECTED, ESCALATED, and FAILED branches. Any other transition is refused on the server.',
  },
  {
    id: 'delivery',
    title: 'Idempotent delivery',
    body: 'Resend email and HMAC-signed webhooks. Retries reuse the same idempotency key, provider message ids are stored only after confirmation, and dry runs are always labeled simulated.',
  },
  {
    id: 'audit',
    title: 'Append-only audit trail',
    body: 'Decisions, state transitions, provider message ids, and failures are written to audit tables that reject updates and deletes at the database level.',
  },
  {
    id: 'workspaces',
    title: 'Multi-tenant workspaces',
    body: 'Organization-scoped integrations, roles, and invitations. Each workspace sees only its own tickets, deliveries, and audit history.',
  },
]

export type UseCase = {
  id: string
  title: string
  audience: string
  ai: string
  human: string
  delivery: string
}

export const USE_CASES: UseCase[] = [
  {
    id: 'billing',
    title: 'Billing and refunds',
    audience: 'Billing and finance support',
    ai: 'Classifies duplicate charges and plan-change questions, proposes issue_refund, and drafts a reply grounded in the billing activity.',
    human: 'A billing lead confirms the refund and the wording before the reply and the action are released together.',
    delivery: 'Resend email to the customer, and a signed webhook to the billing system.',
  },
  {
    id: 'access',
    title: 'Account and access',
    audience: 'Product and account support',
    ai: 'Sorts plan changes, seat questions, and access problems, then proposes the matching account action with a draft response.',
    human: 'A support owner checks the account context and approves, edits, or rejects the proposed change.',
    delivery: 'Resend email to the customer, and an approved webhook that starts the internal runbook.',
  },
  {
    id: 'technical',
    title: 'Technical escalations',
    audience: 'Engineering and technical support',
    ai: 'Reads bug reports and integration failures, proposes an escalation, and drafts what the team already knows.',
    human: 'An engineer decides whether to escalate to the on-call queue or reply with a fix status.',
    delivery: 'HMAC-signed webhook to the incident tool; the customer reply stays held until approved.',
  },
  {
    id: 'regulated',
    title: 'Regulated support desks',
    audience: 'Teams that must show who approved what',
    ai: 'Assists triage and drafting, but never sends, grants, or changes anything on its own.',
    human: 'The named operator who approves is recorded with the decision, the edited reply, and the timestamp.',
    delivery: 'Delivery result and provider message id land in the same append-only audit record.',
  },
]

export type PlanId = 'sandbox' | 'team' | 'enterprise'

export type Plan = {
  id: PlanId
  name: string
  price: string
  cadence: string
  badge?: string
  descriptor: string
  summary: string
  features: string[]
  cta: string
  contact: boolean
}

export function planMailto(planName: string) {
  const subject = encodeURIComponent(`ResolveOps ${planName} plan access`)
  return `mailto:${SUPPORT_EMAIL}?subject=${subject}`
}

export const PLANS: Plan[] = [
  {
    id: 'sandbox',
    name: 'Sandbox',
    price: '$0',
    cadence: 'free during early access',
    descriptor: 'Try the gate',
    summary: 'For trying the approval gate on real support requests before anything reaches a customer.',
    features: [
      '1 workspace, up to 3 operators',
      'AI triage with a full tool trace',
      'Human approval gate and strict state machine',
      'Simulated dry-run delivery',
      'Public intake portal',
      'Append-only audit trail',
    ],
    cta: 'Start in the Sandbox',
    contact: false,
  },
  {
    id: 'team',
    name: 'Team',
    price: '$49',
    cadence: 'per operator / month',
    badge: 'For live delivery',
    descriptor: 'Run live delivery',
    summary: 'For support teams ready to deliver approved resolutions to real customers.',
    features: [
      'Everything in Sandbox',
      'Live Resend email delivery',
      'HMAC-signed webhooks',
      'Unlimited tickets and audit history',
      'Roles, invitations, and organization-scoped integrations',
    ],
    cta: 'Request Team access',
    contact: true,
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    price: 'Custom',
    cadence: 'annual agreement',
    descriptor: 'Meet your requirements',
    summary: 'For larger or regulated support organizations with dedicated requirements.',
    features: [
      'Everything in Team',
      'Volume pricing beyond 25 operators',
      'Dedicated environment and custom executor',
      'Onboarding and migration support',
      'Security review and DPA',
    ],
    cta: 'Talk to us',
    contact: true,
  },
]

export const PRICING_NOTE =
  'ResolveOps is in early access. Prices are indicative and billing is not enabled yet — request access and we will provision your workspace directly.'
