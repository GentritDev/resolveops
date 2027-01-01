import { TICKET_STATUSES, type TicketStatus, type TransitionAction } from '@/src/lib/ticket-state'

export type { TicketStatus, TransitionAction }
export type Ticket = { id: string; name: string; email: string; subject: string; body: string; channel: string; priority: 'P1' | 'P2' | 'P3'; status: TicketStatus; risk: number; hours: number; category: string; created: string; order: string; reply: string; action: string; reasons: string[]; plan?: string }
export type AuditEvent = { id: string; ticketId: string; actor: string; from: string; to: string; time: string; payload: Record<string, unknown>; eventType?: string; actorType?: string }
export type TokenProvider = () => Promise<string | null>
export type TraceStep = { tool: string; input: Record<string, unknown>; output: Record<string, unknown> }
export type TicketTrace = { ticketId: string; status: TicketStatus; steps: TraceStep[]; model?: string | null; createdAt?: string | null; execution?: { decisionId: string; action: string; status: 'dispatched' | 'succeeded' | 'failed' | 'not_requested'; details: Record<string, unknown>; updatedAt?: string | null } | null }
export type ApprovalResult = { id: string; status: TicketStatus; decisionId?: string; executionStatus?: 'dispatched' | 'succeeded' | 'failed' | null; executionDetails?: Record<string, unknown> }
export type Metrics = { counts: Record<string, number>; model: { rocAuc: number; f1: number; resolutionMaeHours: number; routingAccuracy: number; name?: string; source?: string; metricsSource?: string }; database: { tickets: number; audits: number; pendingApprovals: number; oldestOpenMinutes: number; queryLatencyMs: number; status: string } }
export class ApiError extends Error {
  constructor(message: string, readonly status?: number) { super(message); this.name = 'ApiError' }
}

const names = ['Maya Chen','Oliver Grant','Sofia Patel','Noah Williams','Amara Okafor','Ethan Brooks','Priya Shah','Lucas Martin','Zoe Kim','Marcus Reed','Elena Vasquez','James Wilson','Ava Thompson']
const subjects = ['Charged twice after plan change','Cannot access my workspace','Refund still hasn’t arrived','Invoice shows incorrect tax','Subscription renewed unexpectedly','Team members locked out','Payment failed but funds held','Need to update billing email','Duplicate account created','Export is missing records','Plan downgrade not reflected','SSO login is looping','Receipt needed for last month']
const statuses: TicketStatus[] = ['NEW','TRIAGED','PENDING_APPROVAL','APPROVED','EXECUTED','FAILED','REJECTED','ESCALATED','NEW','TRIAGED','PENDING_APPROVAL','APPROVED','EXECUTING']
const bodies = ['I was billed twice after changing my plan yesterday. Can you check the extra charge?','Our whole team is unable to access the workspace. This is blocking today’s work.','I requested a refund last week and still haven’t seen it on my card.','The tax amount on our latest invoice looks incorrect for our location.','I cancelled before renewal but my card was charged this morning.','None of our invited team members can get past the sign-in screen.','The payment failed in the app, but the amount is pending on my bank statement.','Please help me change the billing email associated with our account.','I accidentally created a second account and need help merging them.','The CSV export is missing several records from the date range.','I downgraded our plan yesterday but the dashboard still shows Pro.','After enabling SSO, login redirects back to the sign-in page repeatedly.','Could you send me a receipt for our March subscription?']
const statusRisk = [91,68,77,28,84,96,72,19,42,14,59,88,24]
const categories = ['Billing','Access','Refund','Invoice','Subscription','Access','Payment','Account','Account','Data export','Subscription','Authentication','Billing']
const actions = ['issue_refund','reset_workspace_access','check_refund_status','correct_invoice_tax','cancel_renewal','restore_team_access','verify_payment','update_billing_email','merge_accounts','rebuild_export','sync_subscription','review_sso_config','send_invoice_receipt']
const replies = ['I’m sorry about the duplicate charge. I’ve reviewed the billing activity and will make sure the extra charge is resolved.','Thanks for flagging this. I’m checking your workspace access and will follow up with the next steps shortly.','I’m sorry for the delay. I’ve checked your refund request and will confirm its status with you shortly.','Thanks for reaching out. I’ll review the tax details on your invoice and send you an updated breakdown.','I’m sorry you were charged after cancelling. I’m reviewing the renewal and will help resolve this promptly.','We understand how disruptive this is. I’m investigating the team sign-in issue and will update you shortly.','I can see why this is concerning. I’m checking the payment status and will clarify the pending bank authorization.','I can help update the billing contact. I’ll verify the account details and confirm once it’s changed.','I’ll help sort out the duplicate account. I’m checking both profiles and will confirm the safest way to merge them.','Thanks for sharing the export details. I’m checking the selected date range and will rebuild the file if needed.','I’m reviewing the subscription update now and will confirm when the plan change is reflected.','Thanks for reporting the SSO loop. I’m checking the authentication configuration and will follow up with a fix.','Absolutely. I’ll pull the receipt for your March subscription and send it over shortly.']
export const demoTickets: Ticket[] = names.map((name, i) => ({ id: `RSL-${1842 - i}`, name, email: `${name.toLowerCase().replaceAll(' ', '.')}@example.com`, subject: subjects[i], body: bodies[i], channel: i % 3 === 0 ? 'Email' : i % 3 === 1 ? 'In-app' : 'Web form', priority: (i % 5 === 0 ? 'P1' : i % 3 === 0 ? 'P3' : 'P2'), status: statuses[i], risk: statusRisk[i], hours: [1.2,3.5,5.8,2.1,4.3,0.8,6.2,1.4,2.6,3.1,7.4,1.1,2.9][i], category: categories[i], created: `${i + 4}m ago`, order: `ORD-${92731 + i * 37}`, reply: replies[i], action: actions[i], reasons: i % 2 ? ['Account tenure under 30 days','Multiple recent contacts','High-impact access issue'] : ['Billing anomaly detected','Negative sentiment in message','Prior unresolved ticket'] }))
export const demoAudit: AuditEvent[] = demoTickets.slice(0, 8).map((ticket, i) => ({ id: `EVT-${9008 - i}`, ticketId: ticket.id, actor: i % 2 ? 'triage-agent-v2' : 'A. Morgan', from: i === 0 ? 'NEW' : 'TRIAGED', to: ticket.status, time: `${i * 6 + 2} min ago`, payload: { risk_score: ticket.risk / 100, model: 'resolve-risk-v3.2', category: ticket.category, action: ticket.action, ticket_id: ticket.id } }))
export const demoMetrics: Metrics = {
  counts: Object.fromEntries(TICKET_STATUSES.map(status => [status, demoTickets.filter(ticket => ticket.status === status).length])),
  model: { name: 'ResolveRisk v3.2', source: 'demo', rocAuc: 0.9609, f1: 0.8943, resolutionMaeHours: 4.86, routingAccuracy: 0.942, metricsSource: 'Illustrative offline evaluation' },
  database: { tickets: demoTickets.length, audits: demoAudit.length, pendingApprovals: demoTickets.filter(ticket => ticket.status === 'PENDING_APPROVAL').length, oldestOpenMinutes: 47, queryLatencyMs: 0, status: 'demo' },
}

const apiUrl = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, '')
export const apiTransport = apiUrl ? 'FastAPI' : 'Next.js API'
export const hasLiveApi = Boolean(apiUrl)
// Hosted FastAPI instances (e.g. Render free tier) can take ~20s to wake from
// idle, so cross-origin calls get a longer budget than same-origin Next.js routes.
const requestTimeoutMs = apiUrl ? 45_000 : 15_000

function apiPath(nextPath: string, fastApiPath: string) {
  return apiUrl ? fastApiPath : nextPath
}

async function request<T>(path: string, init: RequestInit = {}, getToken?: TokenProvider): Promise<T> {
  const target = apiUrl ?? 'the ResolveOps API'
  let response: Response
  try {
    const token = getToken ? await getToken() : null
    response = await fetch(`${apiUrl ?? ''}${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers }, signal: AbortSignal.timeout(requestTimeoutMs), cache: 'no-store' })
  } catch (error) {
    const timedOut = error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')
    throw new ApiError(
      timedOut
        ? `${target} did not respond within ${requestTimeoutMs / 1000} seconds. If the service is waking up, try again in a moment.`
        : `Could not reach ${target}. The request was blocked (CORS or network) or the service is offline.`,
    )
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { error?: string; detail?: unknown } | null
    const validation = Array.isArray(data?.detail) ? data.detail.map((issue) => typeof issue === 'object' && issue !== null && 'msg' in issue ? String(issue.msg) : '').filter(Boolean).join('; ') : typeof data?.detail === 'string' ? data.detail : undefined
    const message = response.status === 409 ? data?.error ?? validation ?? 'Conflict: this ticket changed. Refresh the queue before retrying.' : data?.error ?? validation ?? `API returned ${response.status}.`
    throw new ApiError(message, response.status)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export async function getTickets(getToken?: TokenProvider, options: { demoFallback?: boolean } = {}): Promise<{ tickets: Ticket[]; backend: boolean; error?: string }> {
  const demoFallback = options.demoFallback ?? true
  try { const data = await request<Ticket[]>(apiPath('/api/tickets', '/tickets'), {}, getToken); return { tickets: data, backend: true } }
  catch (error) {
    const status = error instanceof ApiError ? error.status : undefined
    const message = error instanceof Error ? error.message : 'Could not load tickets from the configured API.'
    if (demoFallback) return { tickets: demoTickets, backend: false, error: status === 401 || status === 403 ? undefined : message }
    return { tickets: [], backend: false, error: status === 401 || status === 403 ? undefined : message }
  }
}
export async function getAudit(getToken?: TokenProvider, options: { demoFallback?: boolean } = {}): Promise<{ events: AuditEvent[]; error?: string }> {
  const demoFallback = options.demoFallback ?? true
  try { return { events: await request<AuditEvent[]>(apiPath('/api/audit-events', '/audit-log'), {}, getToken) } }
  catch (error) {
    const status = error instanceof ApiError ? error.status : undefined
    const message = error instanceof Error ? error.message : 'Could not load audit events from the configured API.'
    if (demoFallback) return { events: demoAudit, error: status === 401 || status === 403 ? undefined : message }
    return { events: [], error: status === 401 || status === 403 ? undefined : message }
  }
}
export async function getTicketTrace(id: string, getToken?: TokenProvider): Promise<TicketTrace> {
  const ticketId = encodeURIComponent(id)
  return request<TicketTrace>(apiPath(`/api/tickets/${ticketId}/trace`, `/tickets/${ticketId}/trace`), {}, getToken)
}
export async function getMetrics(getToken?: TokenProvider, options: { demoFallback?: boolean } = {}): Promise<Metrics> {
  const demoFallback = options.demoFallback ?? true
  try { return await request<Metrics>(apiPath('/api/metrics', '/metrics'), {}, getToken) }
  catch (error) {
    if (demoFallback) return demoMetrics
    throw error
  }
}
const fastApiActions: Record<TransitionAction, string> = {
  submit_for_review: 'submit-for-review',
  approve: 'approve',
  reject: 'reject',
  escalate: 'escalate',
  execute: 'execute',
}
export async function transitionTicket(id: string, transition: TransitionAction, reply: string, action: string, idempotencyKey: string, getToken?: TokenProvider): Promise<ApprovalResult | void> {
  const ticketId = encodeURIComponent(id)
  const path = apiUrl ? `/tickets/${ticketId}/${fastApiActions[transition]}` : `/api/tickets/${ticketId}/transition`
  const body = apiUrl ? { reply, action } : { transition, reply, action }
  return request<ApprovalResult>(path, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body) }, getToken)
}
export async function runTicketOperation(id: string, operation: 'triage' | 'score', idempotencyKey: string, getToken?: TokenProvider): Promise<unknown> {
  const path = apiPath(`/api/tickets/${encodeURIComponent(id)}/${operation}`, `/tickets/${encodeURIComponent(id)}/${operation}`)
  return request(path, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({}) }, getToken)
}
export async function createTicket(ticket: Ticket, idempotencyKey: string, getToken?: TokenProvider): Promise<{ id: string; status: TicketStatus }> {
  const body = { name: ticket.name, email: ticket.email, subject: ticket.subject, body: ticket.body, channel: ticket.channel, priority: ticket.priority, plan: ticket.plan ?? 'Starter', order: ticket.order, reply: ticket.reply, action: ticket.action }
  return request(apiPath('/api/tickets', '/tickets'), { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body) }, getToken)
}
