# ResolveOps FastAPI deployment

This service runs outside the Next.js/Vercel runtime and connects to the existing Neon Postgres database. The checked-in `.env.example` contains placeholders only. Keep real credentials in the hosting provider's secret manager; never commit `.env`.

Resend delivery sends from `RESEND_FROM_EMAIL` (default: `ResolveOps <notifications@mail.gentrit.me>`) using the `mail.gentrit.me` domain, which must have SPF/DKIM verified in Resend. A workspace-specific `fromEmail` remains the optional override.

## Configure Clerk and Neon

In the Vercel project, use the connected Clerk and Neon integrations to provide `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, and `DATABASE_URL`; the Next.js API uses these directly and does not require manually copied secrets. Operators create or join a workspace in the dashboard; authorization is derived from the user's `public.organization_members` role (`owner`, `admin`, or `operator`), not from Clerk public metadata.

1. Copy `.env.example` to `.env` in the separate FastAPI deployment environment and set `DATABASE_URL` to a dedicated Neon role connection string with TLS enabled.
2. Set `CLERK_ISSUER`, `CLERK_JWKS_URL`, and `CLERK_AUTHORIZED_PARTIES` to the exact Clerk issuer, JWKS endpoint, and allowed frontend origin(s). The API rejects missing verification configuration; it does not accept unverified JWTs.
3. No operator allowlist environment variables are required. FastAPI verifies the Clerk bearer token, then derives the active organization and role from `public.organization_members` server-side (the client never supplies an organization id). Users without a workspace membership receive 403; absent/invalid credentials receive 401. Only workspace `owner` or `admin` members can manage integrations in the Next.js dashboard.
4. Set `CORS_ORIGINS` to exact HTTPS frontend origins, comma-separated. An empty list allows no cross-origin browser requests.
5. Set `NEXT_PUBLIC_API_URL` in the Next.js/Vercel project to the public API origin, without a trailing slash (for example `https://api.example.com`). The Next client sends the Clerk session token as `Authorization: Bearer <token>` and routes to FastAPI when this value is set; without it, the existing same-origin Next routes remain active.

## Deploy with Docker Compose

Run the `api-backend` directory on a container host that can reach Neon. Configure secrets as environment variables or mount an untracked `.env`, then build and start the `resolveops-api` service. The container applies the idempotent SQL migration before starting Uvicorn. Expose port 8000 through HTTPS at the host's edge and forward `/healthz` for health checks. The compose file intentionally does not provision a database; it uses the configured Neon database. The API port is bound to loopback by default; place a TLS-terminating reverse proxy on the same host and proxy to `127.0.0.1:8000`. The container runs as a non-root user. The configured database role must be able to apply the checked-in migration at container startup; use a separate runtime role with only required DML privileges if your release process applies migrations out-of-band.

Approvals are sent through the pluggable `ActionExecutor`. `ACTION_EXECUTOR_MODE=dry_run` (default) records a clearly marked simulated success without performing a business operation. `ACTION_EXECUTOR_MODE=webhook` posts a timestamped HMAC-SHA256 signed event to `ACTION_EXECUTOR_WEBHOOK_URL`; configure a 32-byte-or-longer `ACTION_EXECUTOR_WEBHOOK_SECRET`. The receiver must verify signatures in constant time, enforce a timestamp window, allowlist actions, and persistently deduplicate the `Idempotency-Key`. Delivery is at-least-once when a previous response is uncertain, so the receiver must make retries safe. Execution state (`dispatched`, `succeeded`, or `failed`) and details are persisted on `approval_decisions` and in `audit_logs`, and appear in the ticket trace and audit UI. Use only a receiver that verifies provider-side state before granting value or changing accounts. The interactive OpenAPI contract is served at `/docs`, with the generated schema at `/openapi.json`. Routes include `GET /tickets`, `GET /tickets/{ticket_id}`, `GET /tickets/{ticket_id}/trace`, `POST /tickets/{ticket_id}/approve|reject|escalate`, `GET /audit-log`, and `GET /metrics`. Supporting writes for current UI flows are also available at `POST /tickets`, `/tickets/{ticket_id}/triage`, and `/tickets/{ticket_id}/score`.

## Inference artifacts

The app loads its inference model during FastAPI lifespan startup. Without `RESOLVEOPS_MODEL_PATH`, it explicitly reports and uses the deterministic `heuristic-baseline`; this is not a claim that a trained model artifact is deployed. A JSON artifact may provide `name`, numeric `intercept`, a `weights` object keyed by `critical_priority`, `enterprise_account`, `billing_issue`, `blocked_work`, `urgent_sentiment`, and `repeat_contact`, plus `resolution_base_hours` values for `P1`, `P2`, and `P3`. Invalid configured artifacts fail startup rather than silently falling back.

## Tests

Install test-only tooling with `pip install -r requirements-dev.txt`, then run `pytest tests/` from `api-backend/`. The API contract, auth rejection, idempotency replay/conflict handling, and append-only audit write path are covered. Database-backed end-to-end deployment checks should run against a dedicated test Neon branch/database, not production data.

## Phase 2: workspace integrations and real delivery

Apply the additive migration before deploying the new image (`cd api-backend && python -m app.migrate`, or rely on the container entrypoint). It adds `public.integrations` and `public.action_deliveries` without modifying existing tickets or audit rows.

- Approved executions resolve an enabled workspace integration from `public.integrations` first, then fall back to `ACTION_EXECUTOR_MODE`.
- `ACTION_EXECUTOR_MODE=resend` (or an enabled Resend workspace integration) sends the approved reply through `https://api.resend.com/emails` with an `Idempotency-Key`, `RESEND_API_KEY`, and `RESEND_FROM_EMAIL` (or the workspace sender). Delivery rows move `pending -> sent` or `failed`; `provider_message_id` is stored only after Resend accepts the message. Missing keys, an invalid recipient/reply, or a provider rejection/timeout marks the ticket `FAILED`.
- `ACTION_EXECUTOR_MODE=webhook` signs `<timestamp>.<raw body>` with HMAC-SHA256 and headers `X-ResolveOps-Timestamp`, `X-ResolveOps-Signature: sha256=<hex>`, and `Idempotency-Key`. The approval's execution status is written as `dispatched` before the HTTP request and then `succeeded` or `failed`.
- Workspace-stored secrets are encrypted with AES-256-GCM using `INTEGRATIONS_ENCRYPTION_KEY` (falling back to the Clerk server secret). Set the **same** `INTEGRATIONS_ENCRYPTION_KEY` value in the Vercel/Next.js project and the FastAPI service so both runtimes can decrypt workspace integrations. Stored secrets are never returned to clients.
- Deliveries are deduplicated by `(organization_id, idempotency_key)` in `public.action_deliveries`; a retry replays the persisted outcome instead of sending again. Receivers should still deduplicate `Idempotency-Key` and verify the HMAC signature and timestamp window.
- Public support intake triage uses the shared `FASTAPI_INTERNAL_SECRET`; configure `FASTAPI_BASE_URL` and `FASTAPI_INTERNAL_SECRET` in Vercel to route intake triage to this service.
