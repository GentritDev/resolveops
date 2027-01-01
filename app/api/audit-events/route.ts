import { ensureDatabase, errorResponse } from '@/src/lib/server/resolveops'
import { requireMembership } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const sql = await ensureDatabase()
    const membership = await requireMembership(sql)
    const rows = await sql.query<{ id: string; ticket_id: string; ticket_code: string | null; actor_id: string; actor_email: string; actor_type: string; from_status: string | null; to_status: string | null; event_type: string; payload: Record<string, unknown>; created_at: string }>(
      `SELECT a.id, a.ticket_id, t.code AS ticket_code, a.actor_id, a.actor_email, a.actor_type, a.from_status,
              a.to_status, a.event_type, a.payload, a.created_at
       FROM public.audit_events a
       LEFT JOIN public.tickets t ON t.id = a.ticket_id AND t.organization_id = a.organization_id
       WHERE a.organization_id = $1::uuid
       ORDER BY a.created_at DESC LIMIT 500`,
      [membership.organization.id],
    )
    return Response.json(
      rows.map((event) => ({
        id: event.id,
        ticketId: event.ticket_code ?? event.ticket_id,
        actor: event.actor_email || event.actor_id,
        actorType: event.actor_type,
        from: event.from_status ?? '—',
        to: event.to_status ?? '—',
        eventType: event.event_type,
        time: event.created_at,
        payload: event.payload,
      })),
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (error) {
    return errorResponse(error)
  }
}
