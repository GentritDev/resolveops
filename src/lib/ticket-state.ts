export const TICKET_STATUSES = [
  'NEW',
  'TRIAGED',
  'PENDING_APPROVAL',
  'APPROVED',
  'EXECUTING',
  'EXECUTED',
  'FAILED',
  'REJECTED',
  'ESCALATED',
] as const

export type TicketStatus = (typeof TICKET_STATUSES)[number]

export const TRANSITION_ACTIONS = [
  'submit_for_review',
  'approve',
  'reject',
  'escalate',
  'execute',
] as const

export type TransitionAction = (typeof TRANSITION_ACTIONS)[number]

export const STATUS_LABELS: Record<TicketStatus, string> = {
  NEW: 'New',
  TRIAGED: 'Triaged',
  PENDING_APPROVAL: 'Pending approval',
  APPROVED: 'Approved',
  EXECUTING: 'Executing',
  EXECUTED: 'Executed',
  FAILED: 'Execution failed',
  REJECTED: 'Rejected',
  ESCALATED: 'Escalated',
}

export const STATUS_CLASS: Record<TicketStatus, string> = {
  NEW: 'status-new',
  TRIAGED: 'status-triaged',
  PENDING_APPROVAL: 'status-pending',
  APPROVED: 'status-approved',
  EXECUTING: 'status-pending',
  EXECUTED: 'status-done',
  FAILED: 'status-rejected',
  REJECTED: 'status-rejected',
  ESCALATED: 'status-escalated',
}

// Explicit transition table. A missing key means the transition is invalid.
const TRANSITIONS: Record<TicketStatus, Partial<Record<TransitionAction, TicketStatus>>> = {
  NEW: {},
  TRIAGED: { submit_for_review: 'PENDING_APPROVAL', reject: 'REJECTED', escalate: 'ESCALATED' },
  PENDING_APPROVAL: { approve: 'APPROVED', reject: 'REJECTED', escalate: 'ESCALATED' },
  APPROVED: { execute: 'EXECUTING' },
  EXECUTING: {},
  EXECUTED: {},
  FAILED: {},
  REJECTED: {},
  ESCALATED: {},
}

export function nextStatusFor(from: TicketStatus, action: TransitionAction): TicketStatus | null {
  return TRANSITIONS[from][action] ?? null
}

export function canTriage(status: TicketStatus): boolean {
  return status === 'NEW'
}

export function isExecutable(status: TicketStatus): boolean {
  return status === 'APPROVED' || status === 'EXECUTING'
}

export function allowedActions(status: TicketStatus): TransitionAction[] {
  if (status === 'APPROVED' || status === 'EXECUTING') return ['execute']
  return Object.keys(TRANSITIONS[status]) as TransitionAction[]
}

export function isTerminalStatus(status: TicketStatus): boolean {
  return status === 'EXECUTED' || status === 'FAILED' || status === 'REJECTED' || status === 'ESCALATED'
}
