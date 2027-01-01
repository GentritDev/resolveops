# ResolveOps

ResolveOps is a Next.js operator dashboard with a FastAPI service backed by Neon Postgres. The API verifies Clerk session tokens, protects customer and mutation routes, records immutable audit events, and dispatches approved actions through a configurable executor.

## Local development

- Install the web workspace dependencies with `pnpm install` at the repository root.
- Start the dashboard with `pnpm dev`.
- Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, and `NEXT_PUBLIC_API_URL` in the Vercel/v0 project environment for a connected deployment. If `NEXT_PUBLIC_API_URL` is unset, Next.js same-origin routes are used.
- For the API, work from `api-backend/`, install `requirements.txt` (plus `requirements-dev.txt` for tests), copy `.env.example` to `.env`, and fill in the secrets described below.
- Apply SQL schema changes with `cd api-backend && python -m app.migrate`. The runner applies ordered `migrations/*.sql` files once each and records versions in `public.resolveops_schema_migrations`. Each migration is also written to be safe to rerun where supported.
- Run backend checks from the repository root with `pnpm test:api`, or from `api-backend/` with `python -m pytest tests/`.

## 1. Authentication, workspaces, and roles

1. Every signed-in Clerk user without a workspace sees the **Create Company Workspace** onboarding flow (name + unique slug) and becomes that organization's `owner`. Workspace roles are stored server-side in `organization_members` (`owner`, `admin`, `operator`). Clerk `publicMetadata.role` is no longer required for access.
2. Authorization is derived only from the signed-in user's membership in their active organization. Every Next.js API route and every FastAPI endpoint resolves the organization from the verified Clerk session and filters or mutates rows by `organization_id`. Client-supplied organization identifiers are never trusted. Users without a membership receive `403` and are routed to onboarding.
3. Configure the FastAPI JWT verification values from the Clerk instance: `CLERK_ISSUER` and `CLERK_JWKS_URL`. Add the exact deployed dashboard origin to `CLERK_AUTHORIZED_PARTIES` and `CORS_ORIGINS` (for example `https://resolveops.example.com`). Do not use wildcard origins. The backend fails closed if issuer, JWKS, or authorized parties are missing.
4. Existing rows from before Phase 1 are backfilled into the `default` workspace. A signed-in user whose Clerk `publicMetadata.role` was `operator`/`admin`, or whose email is listed in `DEFAULT_WORKSPACE_OWNER_EMAILS`, can claim that workspace once from onboarding (the claim is only offered while it has no members).
5. Owners and admins manage the team from `/team`: invite links use a random 32-byte token, expire after 7 days, are single-use, and can only be accepted while signed in with the invited email address at `/invite/[token]`.

## 2. Deploy FastAPI with Neon

Use a dedicated Neon database role with TLS-required `DATABASE_URL`. Keep database URLs, Clerk secrets, and webhook signing secrets in the hosting provider's secret manager, never in Git.

1. Provision a FastAPI service on Render, Railway, or Fly.io from this repository, with `api-backend/` as the Docker build context and `api-backend/Dockerfile` as the Dockerfile. The container runs as a non-root `app` user, applies migrations before Uvicorn starts, and listens on port `8000`.
2. Add these API service environment variables: `DATABASE_URL`, `CLERK_ISSUER`, `CLERK_JWKS_URL`, `CLERK_AUTHORIZED_PARTIES`, `CORS_ORIGINS`, and `FASTAPI_INTERNAL_SECRET` (32+ random characters, shared with the dashboard for `POST /public/intake/triage`). Set `CORS_ORIGINS` and `CLERK_AUTHORIZED_PARTIES` to the exact HTTPS Vercel domains used by your dashboard, separated by commas when needed.
3. Set `ACTION_EXECUTOR_MODE=dry_run` initially. This records a simulated success and does not perform a real business operation. To dispatch to your own receiver, set `ACTION_EXECUTOR_MODE=webhook`, `ACTION_EXECUTOR_WEBHOOK_URL` to its HTTPS endpoint, and `ACTION_EXECUTOR_WEBHOOK_SECRET` to at least 32 random bytes. Configure `ACTION_EXECUTOR_TIMEOUT_SECONDS` as appropriate. Generate and retain the secret in your secret manager; share it only with the receiver.
4. The webhook request is JSON signed as `HMAC-SHA256(secret, timestamp + "." + raw_body)`, with headers `X-ResolveOps-Timestamp`, `X-ResolveOps-Signature: sha256=<hex>`, and `Idempotency-Key`. Verify the signature in constant time, enforce a short timestamp window, and persistently deduplicate by idempotency key before performing any external effect. A timeout can leave the remote outcome uncertain, so receiver-side idempotency is required. Never treat a browser redirect as proof of payment or fulfillment; the receiver must verify provider state and enforce its own allowlist of supported actions.
5. Configure the platform health check to `GET /healthz` on port `8000`. The endpoint checks both API readiness and Neon connectivity. For Docker Compose, `cd api-backend && docker compose config` statically validates the configuration, and `docker compose up --build` starts the API. The included compose healthcheck calls `/healthz`; Docker CLI/daemon is not needed to inspect the YAML itself. Compose binds the port to loopback by default, so use the hosting platform's native networking or a TLS reverse proxy rather than exposing an unauthenticated plain-HTTP port directly.

**Render:** create a Docker web service, set the root/build context to `api-backend/`, configure the variables above, and use `/healthz` as the health-check path.

**Railway:** create a service from the repository, set the Dockerfile path to `api-backend/Dockerfile` (and configure the service root directory as `api-backend`), add the same variables, expose port `8000`, and set the health-check path to `/healthz`.

**Fly.io:** from `api-backend/`, launch/deploy the Dockerfile, set the app's internal HTTP service port to `8000`, and add the same secrets with `fly secrets set`. Configure the Fly health check for `GET /healthz` and require TLS at the public edge.

Migration command for release jobs or manual operations: `cd api-backend && python -m app.migrate`. The Docker entrypoint runs the same command automatically before API startup. Ensure the configured migration role can create/alter the ResolveOps schema; use a separate least-privilege runtime role and run migrations as a release step when the API role should not have DDL permissions.

## 3. Connect the dashboard in Vercel/v0

1. Deploy/import the Next.js app to Vercel or open its v0 project settings. In **Settings → Environment Variables**, set `NEXT_PUBLIC_API_URL` to the public HTTPS API origin without a trailing slash (for example `https://resolveops-api.example.com`).
2. Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` using the connected Clerk integration, or the matching Clerk project values. Keep secret keys server-side; only the publishable key uses the `NEXT_PUBLIC_` prefix.
3. Add the Vercel preview/production dashboard origins to the API's `CORS_ORIGINS` and `CLERK_AUTHORIZED_PARTIES`, then redeploy both services so their environment values are active.
4. Optional: set `FASTAPI_BASE_URL` (the FastAPI origin) and `FASTAPI_INTERNAL_SECRET` (same 32+ character secret as the API service) so public support intake uses FastAPI inference for triage. When `FASTAPI_BASE_URL` is unset the Next.js built-in triage pipeline runs; when FastAPI is configured but unreachable the ticket is still saved and the confirmation shows that automated triage is unavailable and queued for manual review. `OPENAI_API_KEY` optionally upgrades the built-in triage pipeline.
5. Sign in with any Clerk user, create or join a workspace, and confirm the header shows the live API transport and your organization. Confirm approvals walk `PENDING_APPROVAL -> APPROVED -> EXECUTING -> EXECUTED` (or `FAILED`) and that each step appears in `approval_decisions` and the audit log.

## Deployment smoke test

Run this from `api-backend/` against a disposable pending-approval ticket. The non-operator token must be a valid Clerk token for an allowed application origin, but its role must not be authorized.

```sh
API_URL=https://your-api.example.com \
OPERATOR_TOKEN='valid-operator-session-jwt' \
NON_OPERATOR_TOKEN='valid-non-operator-session-jwt' \
PENDING_TICKET_ID='RSL-1234' \
python scripts/smoke_test.py
```

The script checks `/healthz`, missing-token 401, signed-in non-operator 403, approval idempotency on retry, execution status, and persisted audit-log records. Use `dry_run` or a receiver that treats `smoke_test_noop` as a no-op. It mutates the selected ticket and is not intended for production customer data.

## Phase 1: multi-tenancy, strict state machine, public intake

- **Ticket state machine** (`src/lib/ticket-state.ts`, `api-backend/app/main.py`): `NEW -> TRIAGED -> PENDING_APPROVAL -> APPROVED -> EXECUTING -> EXECUTED` (or `FAILED`), plus `REJECTED` / `ESCALATED` from `TRIAGED` and `PENDING_APPROVAL`. The only allowed triage transition is `NEW -> TRIAGED`. Invalid transitions return `409`, and the dashboard renders only the actions valid for the selected ticket's current state.
- **Decision ledger and audit trail**: every transition (triage, submit for review, approve, reject, escalate, execute, execution result) inserts a row in `approval_decisions` and the append-only audit trail (`audit_events`, synced to `audit_logs` by trigger). The legacy `APPROVED_EXECUTED` status was migrated to `EXECUTED` with a `status_migration` audit event.
- **Tenancy**: additive migration `api-backend/migrations/003_multi_tenancy_state_machine.sql` creates `organizations`, `organization_members`, `organization_invitations`, and `intake_rate_limits`, adds `organization_id` to `tickets`, `triage_traces`, `approval_decisions`, `audit_logs`, `idempotency_keys`, `audit_events`, and `idempotency_records`, and backfills pre-existing rows into the `default` workspace. The Next.js schema bootstrap (`src/lib/server/db.ts`) applies the same idempotent upgrade for environments that do not run the Python migration runner.
- **Team workflows**: `/team` lists members and lets owners/admins generate, copy, and revoke single-use invite links (`/invite/[token]`). Acceptance requires sign-in with the invited email and is blocked if the user already belongs to a workspace.
- **Public support portal**: `/support/[slug]` is an unauthenticated intake form (Name, Email, Category, Subject, Description) validated server-side and rate limited per IP and per organization in `intake_rate_limits`. Submissions persist a ticket `NEW` under the slug's `organization_id`, then run triage (built-in pipeline, or FastAPI inference when `FASTAPI_BASE_URL` + `FASTAPI_INTERNAL_SECRET` are configured) and return a reference ID with a clear triage status.
- **Production hardening**: the legacy demo-seed reset endpoint was removed so ticket state can only change through the state machine. JSON routes return `400` for malformed bodies, and responses include baseline security headers plus a `Content-Security-Policy-Report-Only` starter policy (allowlisting Clerk) that can be tightened into an enforcing policy after reviewing reports.

## Phase 2: real integrations, landing page, and workspace navigation

### Organization-scoped integrations
- Additive migration `api-backend/migrations/004_integrations_delivery.sql` (mirrored by the idempotent bootstrap in `src/lib/server/db.ts`) creates:
  - `organizations`-scoped `integrations` with `provider` (`resend` | `webhook`), `enabled`, non-secret `config` JSONB, encrypted `secret_ciphertext`, `last_status`, `last_message`, and `last_checked_at`. There is at most one row per `(organization_id, provider)`.
  - `action_deliveries` with `pending -> sent | failed` delivery state, a unique `(organization_id, idempotency_key)` constraint, `provider_message_id`, and `error_code` / `error_message` for audited, idempotent sending.
  - A reserved `demo` workspace so the landing page's `/support/demo` public intake demo works out of the box.
- `/integrations` and the `/api/integrations` routes are restricted to members whose active workspace role is `owner` or `admin`; operators receive `403`. Secrets (Resend API keys and webhook signing secrets) are encrypted with AES-256-GCM and are never selected into or returned by client-facing responses. The API exposes only booleans/labels (`hasStoredSecret`, `secretSource`) and non-secret settings (sender email/name, destination URL, timeout).
- Only one provider can be enabled per workspace; enabling one disables the other. Saving validates an allowlist of fields, sender email format, HTTPS webhook URLs (localhost HTTP is allowed only outside production, credentials in URLs are rejected), timeouts of 1–30 seconds, and 32+ character webhook signing secrets. "Test connection" verifies Resend with an authenticated `GET /domains` call or sends an HMAC-signed `resolveops.integration.test` event and records the last status/message.

### Execution and delivery
- Executing an `APPROVED` ticket still walks `APPROVED -> EXECUTING -> EXECUTED` or `FAILED`, and resolves the workspace's enabled integration (`resend` or `webhook`) before falling back to `ACTION_EXECUTOR_MODE` (`dry_run` by default).
- `dry_run` is always labeled simulated: execution details include `simulated: true`, `delivered: false`, and `delivery_status: simulated`, and the trace panel shows "simulated — no email or webhook was sent". It is never recorded as a real delivery.
- `resend` sends the approved customer reply through `POST https://api.resend.com/emails` with an `Idempotency-Key`. A delivery row is persisted as `pending` before the request and moved to `sent` or `failed`; `provider_message_id` is stored only after Resend confirms acceptance (2xx). Missing `RESEND_API_KEY`/sender, an empty reply, Resend rejection, or an unconfirmed timeout marks the ticket `FAILED` with a clear error code.
- `webhook` dispatches signed JSON (`HMAC-SHA256` over `<timestamp>.<raw body>` with `X-ResolveOps-Timestamp`, `X-ResolveOps-Signature: sha256=...`, and `Idempotency-Key`). The approval's execution status is explicitly moved to `dispatched` before the request is made and then to `succeeded` or `failed`; timeouts and non-2xx responses are failures.
- Retries are idempotent: `action_deliveries` is uniquely keyed by `(organization_id, idempotency_key)`, and a duplicate attempt replays the recorded `sent` outcome (including the provider message id) or recorded failure without contacting the provider again. The FastAPI `ActionExecutor` supports `dry_run`, `resend`, and `webhook` too, reads workspace integrations, decrypts stored secrets with the same AES-GCM envelope, and persists the same delivery states.

### Public landing page and navigation
- `/` is a public SaaS landing page positioning ResolveOps as **AI-powered support operations with human-controlled execution**, with Sign Up, Sign In, a link to the `/support/demo` public intake demo, and a preview link to the console. Signed-in users are routed directly to `/workspace`.
- `/workspace` hosts the triage dashboard (with `?view=audit` / `?view=metrics` deep links). A shared navigation bar links Triage, Team (`/team`), Integrations (`/integrations`), and Audit Log consistently across the workspace, team, and integration pages.

### Required environment variables

| Variable | Set in | Purpose |
| --- | --- | --- |
| `RESEND_API_KEY` | Vercel (Next.js) and/or FastAPI | Resend API key for real email delivery. Can be omitted if each workspace stores its own key in the encrypted `integrations` row. |
| `RESEND_FROM_EMAIL` | Vercel and/or FastAPI | Sender identity when a workspace has not set its own sender. Accepts `email@domain` or `Display Name <email@domain>`. Default: `ResolveOps <notifications@mail.gentrit.me>` (the `mail.gentrit.me` domain must have SPF/DKIM verified in Resend). |
| `CONTACT_TO_EMAIL` | Vercel and/or FastAPI | Owner inbox for website inquiries (Hero, Pricing, Team plan access, contact) and the Reply-To on customer replies. Default: `gentrit.a.tech@gmail.com`. |
| `FASTAPI_BASE_URL` | Vercel | FastAPI origin (no trailing slash). Optional; when unset, public intake uses the built-in triage pipeline. When set, `/support/[slug]` calls FastAPI's signed `/public/intake/triage`. |
| `FASTAPI_INTERNAL_SECRET` | Vercel **and** FastAPI | Shared 32+ character HMAC secret for the signed internal triage call. Both services must use the same value. |
| `INTEGRATIONS_ENCRYPTION_KEY` | Vercel **and** FastAPI (recommended) | 32+ character key encrypting workspace-stored provider secrets at rest. Both runtimes must use the same value to decrypt each other's rows; if omitted, the Clerk server secret is used as the fallback. |
| `DATABASE_URL`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Vercel | Existing Neon and Clerk wiring. |
| `CLERK_ISSUER`, `CLERK_JWKS_URL`, `CLERK_AUTHORIZED_PARTIES`, `CORS_ORIGINS` | FastAPI | Clerk token verification and exact allowed frontend origins (no wildcards). |
| `ACTION_EXECUTOR_MODE` | FastAPI (optional) | `dry_run` (default), `resend`, or `webhook` when no workspace integration is enabled. Workspace-enabled integrations take precedence. |
| `ACTION_EXECUTOR_WEBHOOK_URL`, `ACTION_EXECUTOR_WEBHOOK_SECRET`, `ACTION_EXECUTOR_TIMEOUT_SECONDS` | FastAPI / Vercel (optional) | Server-level webhook executor configuration and fallback signing secret (32+ bytes). |
| `NEXT_PUBLIC_API_URL` | Vercel (optional) | When set to the FastAPI origin, the dashboard calls FastAPI for ticket actions instead of the same-origin Next.js routes. |

### Deploy Next.js on Vercel and FastAPI separately

1. **Database (Neon):** do not recreate the existing database. Apply the additive Phase 2 schema with `cd api-backend && python -m app.migrate` (or let the Next.js bootstrap apply the same `IF NOT EXISTS` statements on first request). Existing Phase 1 rows, organizations, invitations, tickets, and the strict state machine are preserved.
2. **FastAPI (Render / Railway / Fly.io or any container host):** build from `api-backend/Dockerfile` with `api-backend/` as the build context; expose port `8000` behind HTTPS and set the health check to `GET /healthz`. Configure `DATABASE_URL`, `CLERK_ISSUER`, `CLERK_JWKS_URL`, `CLERK_AUTHORIZED_PARTIES`, `CORS_ORIGINS`, `FASTAPI_INTERNAL_SECRET`, and (if using real delivery from FastAPI) `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `ACTION_EXECUTOR_WEBHOOK_SECRET`, and `INTEGRATIONS_ENCRYPTION_KEY`. The container runs migrations before Uvicorn starts. `ACTION_EXECUTOR_MODE=dry_run` remains a safe default until workspace integrations are enabled.
3. **Next.js (Vercel):** import this repository as the Vercel project (build `pnpm build`, start `pnpm start`). Add `DATABASE_URL`, the Clerk keys, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `INTEGRATIONS_ENCRYPTION_KEY`, and the shared `FASTAPI_BASE_URL` / `FASTAPI_INTERNAL_SECRET`. Optionally set `NEXT_PUBLIC_API_URL` to the FastAPI origin. Add the Vercel production/preview domains to FastAPI's `CLERK_AUTHORIZED_PARTIES` and `CORS_ORIGINS`, then redeploy both services.
4. **Verify:** open `/` (landing), `/support/demo` (public intake demo), sign in and confirm you land on `/workspace`; open `/team` and `/integrations` from the shared nav; as an owner/admin enable Resend or a signed webhook, test the connection, then approve and execute a ticket and confirm the trace shows the delivery state (or an explicit `simulated` dry run) and the audit log records every transition.

## Checks

- Backend: `cd api-backend && python -m pytest tests/`
- TypeScript: `pnpm typecheck`
- Lint: `pnpm lint`
- Production build: `pnpm build`
- Docker/Compose static validation: `cd api-backend && docker compose config` (requires Docker CLI; a daemon is not required for `config`)
