"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { ClerkProvider, SignInButton, UserButton, useAuth } from "@clerk/nextjs";
import {
  Activity,
  AlertCircle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  Copy,
  Cpu,
  Database,
  FileText,
  Filter,
  Gauge,
  Hash,
  Inbox,
  ListFilter,
  LoaderCircle,
  LockKeyhole,
  MessageSquareText,
  MoreHorizontal,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserRound,
  X,
  Zap,
} from "lucide-react";
import {
  ApiError,
  apiTransport,
  createTicket,
  demoAudit,
  demoMetrics,
  demoTickets,
  getAudit,
  getMetrics,
  getTicketTrace,
  getTickets,
  runTicketOperation,
  transitionTicket,
  type AuditEvent,
  type Ticket,
  type TicketTrace,
  type TraceStep,
  type TokenProvider,
} from "@/src/lib/api";
import {
  STATUS_CLASS,
  STATUS_LABELS,
  TICKET_STATUSES,
  allowedActions,
  canTriage,
  type TicketStatus,
  type TransitionAction,
} from "@/src/lib/ticket-state";
import type { ActiveWorkspaceContext, WorkspaceContext } from "@/src/lib/workspace-types";
import WorkspaceOnboarding, { WorkspaceLoading } from "@/src/components/workspace-onboarding";
import WorkspaceNav from "@/src/components/workspace-nav";

const filters: Array<"ALL" | TicketStatus> = ["ALL", ...TICKET_STATUSES];
const statusLabels: Record<string, string> = { ALL: "All tickets", ...STATUS_LABELS };
const statusClass: Record<string, string> = { ...STATUS_CLASS };
const openStatuses: TicketStatus[] = ["NEW", "TRIAGED", "PENDING_APPROVAL", "APPROVED", "EXECUTING"];
const approvalGuidance: Record<TicketStatus, string> = {
  NEW: "Run triage to classify this request and draft a proposed resolution.",
  TRIAGED: "Triage is complete. Submit the draft for human review when you are ready.",
  PENDING_APPROVAL: "AI has prepared a resolution. Review it before approving execution.",
  APPROVED: "Approved. Execute the action to dispatch it and record the outcome.",
  EXECUTING: "Execution is in progress. Complete execution to record the final outcome.",
  EXECUTED: "Execution completed successfully. This ticket is closed.",
  FAILED: "Execution failed. Review the investigation trace before following up.",
  REJECTED: "This resolution was rejected. No further transitions are available.",
  ESCALATED: "This ticket was escalated to the specialist queue.",
};
const presets = [
  "Billing Outage",
  "Refund Request",
  "Missing Info",
  "Duplicate Submission",
];
const agentSteps = [
  {
    key: "classify_ticket",
    title: "Classified ticket",
    description: "Billing · duplicate charge",
    latency: "142ms",
    icon: Sparkles,
    args: '{"text":"charged twice after plan change","channel":"email"}',
    output:
      '{"category":"billing","intent":"duplicate_charge","confidence":0.97}',
  },
  {
    key: "lookup_customer",
    title: "lookup_customer",
    description: "Retrieved customer profile",
    latency: "86ms",
    icon: UserRound,
    args: '{"email":"maya.chen@example.com"}',
    output: '{"customer_id":"cus_8f21","plan":"Pro","tenure_days":412}',
  },
  {
    key: "check_order_or_subscription",
    title: "check_order_or_subscription",
    description: "Found 2 recent transactions",
    latency: "211ms",
    icon: Database,
    args: '{"customer_id":"cus_8f21","lookback_days":30}',
    output: '{"transactions":2,"duplicate_amount":49.00,"currency":"USD"}',
  },
  {
    key: "search_runbook_kb",
    title: "search_runbook_kb",
    description: "Matched billing runbook",
    latency: "174ms",
    icon: FileText,
    args: '{"query":"duplicate charge after plan change"}',
    output: '{"article":"billing/duplicate-charge","relevance":0.94}',
  },
  {
    key: "draft_resolution",
    title: "draft_resolution",
    description: "Drafted response + refund action",
    latency: "328ms",
    icon: Bot,
    args: '{"policy":"duplicate_charge_v2","customer_tier":"pro"}',
    output: '{"action":"issue_refund","amount":49.00,"requires_approval":true}',
  },
];

function shortStatus(status: string) {
  return status.replaceAll("_", " ");
}
function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`status-badge ${statusClass[status] || ""}`}>
      <span className="status-dot" />
      {shortStatus(status)}
    </span>
  );
}
function SectionLabel({ children }: { children: React.ReactNode }) {
  return <div className="section-label">{children}</div>;
}
function RiskMeter({ value }: { value: number }) {
  return (
    <div className="risk-meter">
      <div className="risk-track">
        <div
          className={`risk-fill ${value >= 75 ? "risk-high" : value >= 50 ? "risk-mid" : "risk-low"}`}
          style={{ width: `${value}%` }}
        />
      </div>
      <span>{value}%</span>
    </div>
  );
}

type DashboardView = "triage" | "audit" | "metrics";

function ClerkDashboard({ initialView = "triage" }: { initialView?: DashboardView }) {
  const { isSignedIn, isLoaded, getToken } = useAuth();
  const {
    data: context,
    error: contextError,
    mutate: mutateContext,
  } = useSWR<WorkspaceContext>(
    isLoaded && isSignedIn ? "/api/workspace/context" : null,
    async (url: string) => {
      const response = await fetch(url, { cache: "no-store" });
      const payload = (await response.json().catch(() => null)) as
        | (WorkspaceContext & { error?: string })
        | null;
      if (!response.ok || !payload) {
        throw new Error(
          payload?.error ?? "Could not load workspace context.",
        );
      }
      return payload;
    },
    { revalidateOnFocus: false },
  );
  if (!isLoaded) return <WorkspaceLoading />;
  if (!isSignedIn) {
    return (
      <DashboardContent
        signedIn={false}
        operator="Read-only preview"
        isLoaded
        getToken={getToken}
        clerkEnabled
        initialView={initialView}
      />
    );
  }
  if (contextError) {
    return (
      <WorkspaceLoading
        error={
          contextError instanceof Error && contextError.message
            ? contextError.message
            : "We could not load your workspace. Refresh the page to try again."
        }
      />
    );
  }
  if (!context) return <WorkspaceLoading />;
  if (!context.authenticated) {
    return <WorkspaceLoading error="Workspace authentication is not configured on the server." />;
  }
  if (!context.organization || !context.role) {
    return (
      <WorkspaceOnboarding
        user={{ email: context.user.email, name: context.user.name }}
        canClaimLegacyWorkspace={context.canClaimLegacyWorkspace}
        onReady={() => mutateContext()}
      />
    );
  }
  const membership: ActiveWorkspaceContext = {
    authenticated: true,
    user: context.user,
    organization: context.organization,
    role: context.role,
    canClaimLegacyWorkspace: false,
  };
  return (
    <DashboardContent
      signedIn
      isLoaded
      getToken={getToken}
      operator={context.user.email || context.user.name}
      membership={membership}
      initialView={initialView}
    />
  );
}

export default function ResolveOpsDashboard({
  publishableKey,
  initialView = "triage",
}: {
  publishableKey?: string;
  initialView?: DashboardView;
}) {
  if (!publishableKey)
    return (
      <DashboardContent
        signedIn={false}
        operator="Read-only preview"
        initialView={initialView}
      />
    );
  return (
    <ClerkProvider publishableKey={publishableKey}>
      <ClerkDashboard initialView={initialView} />
    </ClerkProvider>
  );
}

function DashboardContent({
  signedIn,
  isLoaded = true,
  getToken,
  operator,
  clerkEnabled = false,
  membership,
  initialView = "triage",
}: {
  signedIn: boolean;
  isLoaded?: boolean;
  getToken?: TokenProvider;
  operator?: string;
  clerkEnabled?: boolean;
  membership?: ActiveWorkspaceContext;
  initialView?: DashboardView;
}) {
  const router = useRouter();
  const [view, setView] = useState<DashboardView>(initialView);
  function changeView(next: DashboardView) {
    setView(next);
    // Keep the URL in sync so the shared workspace navigation reflects the
    // active view and Audit Log can be linked directly.
    router.replace(next === "triage" ? "/workspace" : `/workspace?view=${next}`, {
      scroll: false,
    });
  }
  const [filter, setFilter] = useState<"ALL" | TicketStatus>("ALL");
  const [selectedId, setSelectedId] = useState(membership ? "" : "RSL-1842");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string[]>([]);
  const [draft, setDraft] = useState<{
    ticketId: string;
    reply: string;
    action: string;
  } | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [toast, setToast] = useState("");
  const [simulateOpen, setSimulateOpen] = useState(false);
  const [auditFilter, setAuditFilter] = useState("ALL");
  const [auditSearch, setAuditSearch] = useState("");
  const [scored, setScored] = useState(false);
  const [triaging, setTriaging] = useState(false);
  const [actionError, setActionError] = useState("");
  const demoFallback = !signedIn;
  const organizationKey = membership?.organization.id ?? "preview";
  const { data: ticketData, mutate: mutateTickets } = useSWR(
    isLoaded ? ["resolveops-tickets", signedIn, organizationKey] : null,
    () => getTickets(getToken, { demoFallback }),
    {
      fallbackData: signedIn
        ? undefined
        : { tickets: demoTickets, backend: false },
      refreshInterval: signedIn ? 15000 : 0,
    },
  );
  const { data: auditData, mutate: mutateAudit } = useSWR(
    isLoaded ? ["resolveops-audit", signedIn, organizationKey] : null,
    () => getAudit(getToken, { demoFallback }),
    {
      fallbackData: signedIn ? undefined : { events: demoAudit },
      refreshInterval: signedIn ? 15000 : 0,
    },
  );
  const { data: metrics, mutate: mutateMetrics } = useSWR(
    isLoaded ? ["resolveops-metrics", signedIn, organizationKey] : null,
    () => getMetrics(getToken, { demoFallback }),
    {
      fallbackData: signedIn ? undefined : demoMetrics,
      refreshInterval: signedIn ? 15000 : 0,
    },
  );
  const { data: traceData, mutate: mutateTrace } = useSWR<TicketTrace | null>(
    isLoaded
      ? ["resolveops-trace", selectedId, signedIn, organizationKey]
      : null,
    () =>
      selectedId
        ? getTicketTrace(selectedId, getToken).catch(() => null)
        : null,
    { fallbackData: null },
  );
  const loadingTickets = signedIn && !ticketData;
  const tickets = useMemo(
    () => ticketData?.tickets ?? (signedIn ? [] : demoTickets),
    [ticketData, signedIn],
  );
  const audit = useMemo(
    () => auditData?.events ?? (signedIn ? [] : demoAudit),
    [auditData, signedIn],
  );
  const trace = traceData ?? null;
  const backend = ticketData?.backend ?? false;
  const apiError = actionError || ticketData?.error || auditData?.error || "";

  async function refreshData() {
    setActionError("");
    await Promise.all([
      mutateTickets(),
      mutateAudit(),
      mutateMetrics(),
      mutateTrace(),
    ]);
  }
  const selected =
    tickets.find((ticket) => ticket.id === selectedId) ?? tickets[0] ?? null;
  const reply =
    draft && selected && draft.ticketId === selected.id
      ? draft.reply
      : (selected?.reply ?? "");
  const action =
    draft && selected && draft.ticketId === selected.id
      ? draft.action
      : (selected?.action ?? "");
  function updateDraft(patch: Partial<{ reply: string; action: string }>) {
    if (!selected) return;
    const base =
      draft && draft.ticketId === selected.id
        ? draft
        : { ticketId: selected.id, reply: selected.reply, action: selected.action };
    setDraft({ ...base, ...patch });
  }
  const visibleTickets = useMemo(
    () =>
      tickets.filter(
        (t) =>
          (filter === "ALL" || t.status === filter) &&
          `${t.id} ${t.name} ${t.subject}`
            .toLowerCase()
            .includes(query.toLowerCase()),
      ),
    [tickets, filter, query],
  );
  const shownAudit = useMemo(
    () =>
      audit.filter(
        (event) =>
          (auditFilter === "ALL" || event.to === auditFilter) &&
          `${event.ticketId} ${event.actor} ${event.to}`
            .toLowerCase()
            .includes(auditSearch.toLowerCase()),
      ),
    [audit, auditFilter, auditSearch],
  );
  const counts = useMemo(
    () =>
      Object.fromEntries(
        filters.map((key) => [
          key,
          key === "ALL"
            ? tickets.length
            : tickets.filter((t) => t.status === key).length,
        ]),
      ),
    [tickets],
  );
  const availableActions = selected ? allowedActions(selected.status) : [];
  const triageAvailable = selected ? canTriage(selected.status) : false;

  function chooseTicket(ticket: Ticket) {
    setSelectedId(ticket.id);
    setDraft(null);
    setIdempotencyKey("");
    setScored(false);
    setToast("");
  }
  function showToast(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 3600);
  }
  function generateKey() {
    setIdempotencyKey(crypto.randomUUID());
  }
  function requestSignIn() {
    showToast("Sign in to execute this action.");
  }
  async function runTransition(transition: TransitionAction) {
    if (!signedIn) {
      requestSignIn();
      return;
    }
    if (!selected) return;
    const key = idempotencyKey || crypto.randomUUID();
    setIdempotencyKey(key);
    setActionError("");
    let executionOutcome: string | undefined;
    try {
      const result = await transitionTicket(
        selected.id,
        transition,
        reply,
        action,
        key,
        getToken,
      );
      executionOutcome =
        result && "executionStatus" in result
          ? (result.executionStatus ?? undefined)
          : undefined;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "The live API write failed. Retry after checking the connection.";
      setActionError(message);
      showToast(
        error instanceof ApiError && error.status === 409
          ? "Conflict: this ticket changed. Refresh and review it before retrying."
          : "Write failed. No ticket changes were applied.",
      );
      return;
    }
    setDraft(null);
    await refreshData();
    const messages: Record<TransitionAction, string> = {
      submit_for_review: "Submitted for human review.",
      approve: "Approval recorded. The ticket is ready to execute.",
      reject: "Resolution rejected.",
      escalate: "Ticket escalated to the specialist queue.",
      execute:
        executionOutcome === "succeeded"
          ? "Action executed successfully. See execution details in the investigation trace."
          : executionOutcome === "failed"
            ? "Execution failed. Review the details in the investigation trace."
            : "Execution status updated. See the investigation trace for details.",
    };
    showToast(messages[transition]);
  }
  async function runTriage() {
    if (!signedIn) {
      requestSignIn();
      return;
    }
    if (!selected) return;
    setTriaging(true);
    const key = idempotencyKey || crypto.randomUUID();
    setIdempotencyKey(key);
    try {
      await runTicketOperation(selected.id, "triage", key, getToken);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Triage request failed.";
      setActionError(message);
      showToast(
        error instanceof ApiError && error.status === 409
          ? "Conflict: refresh the ticket before retrying."
          : "Triage failed. No changes were applied.",
      );
      setTriaging(false);
      return;
    }
    await refreshData();
    setTriaging(false);
    setDraft(null);
    showToast("Triage complete — ticket moved to TRIAGED.");
  }
  async function scoreTicket() {
    if (!signedIn) {
      requestSignIn();
      return;
    }
    if (!selected) return;
    const key = idempotencyKey || crypto.randomUUID();
    setIdempotencyKey(key);
    try {
      await runTicketOperation(selected.id, "score", key, getToken);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Scoring request failed.";
      setActionError(message);
      showToast(
        error instanceof ApiError && error.status === 409
          ? "Conflict: refresh the ticket before retrying."
          : "Scoring failed. No changes were applied.",
      );
      return;
    }
    setScored(true);
    await refreshData();
    showToast("Risk score refreshed.");
  }
  async function addTicket(preset: string) {
    if (!signedIn) {
      requestSignIn();
      return;
    }
    const seed = demoTickets[presets.indexOf(preset)] ?? demoTickets[0];
    const newTicket: Ticket = {
      ...seed,
      id: "pending-ticket",
      name: "Jordan Lee",
      email: "jordan.lee@example.com",
      subject:
        preset === "Missing Info"
          ? "Need help with my recent request"
          : preset === "Duplicate Submission"
            ? "I submitted this request twice"
            : preset === "Refund Request"
              ? "Requesting a refund for last month"
              : "Billing service outage affecting our team",
      body:
        preset === "Missing Info"
          ? "I need help with my account but forgot to include the workspace details."
          : preset === "Duplicate Submission"
            ? "I accidentally submitted the same support request twice."
            : preset === "Refund Request"
              ? "I would like to request a refund for the latest charge on my account."
              : "Our billing dashboard is unavailable and we cannot review invoices.",
      priority: preset === "Billing Outage" ? "P1" : "P2",
      status: "NEW",
      risk:
        preset === "Billing Outage" ? 94 : preset === "Missing Info" ? 31 : 72,
      created: "just now",
      category:
        preset === "Billing Outage"
          ? "Billing"
          : preset === "Missing Info"
            ? "Account"
            : "Refund",
    };
    const key = idempotencyKey || crypto.randomUUID();
    setIdempotencyKey(key);
    let created: { id: string; status: TicketStatus };
    try {
      created = await createTicket(newTicket, key, getToken);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Ticket creation failed.";
      setActionError(message);
      showToast(
        error instanceof ApiError && error.status === 409
          ? "Conflict: refresh the queue before retrying."
          : "Ticket creation failed. No ticket was added.",
      );
      return;
    }
    const savedTicket = {
      ...newTicket,
      id: created.id,
      status: created.status,
    };
    setFilter("ALL");
    setSelectedId(savedTicket.id);
    setDraft(null);
    setSimulateOpen(false);
    await refreshData();
    showToast(`${preset} added to the queue.`);
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a href="#workspace" className="brand" aria-label="ResolveOps home">
          <div className="brand-mark">
            <Activity size={19} strokeWidth={2.5} />
          </div>
          <span>
            resolve<span className="brand-light">ops</span>
          </span>
          <span className="brand-divider" />
          <span className="brand-caption">SUPPORT INTELLIGENCE</span>
        </a>
        <div className="topbar-right">
          <span className={`environment-pill ${backend ? "is-live" : ""}`}>
            <span className="pulse-dot" />
            {backend
              ? `Live · ${apiTransport}${apiTransport === "FastAPI" ? " + Neon" : " + Neon PostgreSQL"}`
              : signedIn
                ? "Connecting to workspace data"
                : "Demo data · read-only"}
          </span>
          <span className="top-separator" />
          <span className="topbar-date">
            Workspace <b>·</b>{" "}
            {membership ? membership.organization.name : "Production"}
          </span>
          {membership && <WorkspaceNav />}
          {membership && <span className="role-chip">{membership.role}</span>}
          {signedIn ? (
            <>
              <span className="account-email">{operator}</span>
              <UserButton />
            </>
          ) : clerkEnabled ? (
            <SignInButton mode="modal">
              <button className="signin-header-button" aria-label="Sign in">
                Sign in
              </button>
            </SignInButton>
          ) : (
            <span className="avatar" aria-label="Preview mode">
              RO
            </span>
          )}
        </div>
      </header>
      <div className="workspace" id="workspace">
        <aside className="rail">
          <div className="rail-top">
            <div className="workspace-glyph">R</div>
            <div className="rail-caption">WORKSPACE</div>
          </div>
          <nav aria-label="Primary navigation" className="rail-nav">
            <button
              onClick={() => changeView("triage")}
              className={`rail-button ${view === "triage" ? "rail-active" : ""}`}
              aria-label="Triage workspace"
              title="Triage workspace"
            >
              <Inbox size={19} />
            </button>
            <button
              onClick={() => changeView("audit")}
              className={`rail-button ${view === "audit" ? "rail-active" : ""}`}
              aria-label="Audit log"
              title="Audit log"
            >
              <FileText size={19} />
            </button>
            <button
              onClick={() => changeView("metrics")}
              className={`rail-button ${view === "metrics" ? "rail-active" : ""}`}
              aria-label="System and metrics"
              title="System & metrics"
            >
              <Gauge size={19} />
            </button>
          </nav>
          <div className="rail-bottom">
            <button className="rail-button" title="Help" aria-label="Help">
              <CircleHelp size={18} />
            </button>
            <div className="rail-avatar">AM</div>
          </div>
        </aside>
        <div className="main-area">
          <div className="page-head">
            <div>
              <div className="eyebrow">
                <span className="eyebrow-square" /> OPERATIONS /{" "}
                {view === "triage"
                  ? "TICKET QUEUE"
                  : view === "audit"
                    ? "AUDIT LOG"
                    : "SYSTEM HEALTH"}
              </div>
              <h1>
                {view === "triage"
                  ? "Triage workspace"
                  : view === "audit"
                    ? "Audit log"
                    : "System & eval metrics"}
              </h1>
              <p className="page-subtitle">
                {view === "triage"
                  ? "Review, investigate, and resolve customer requests."
                  : view === "audit"
                    ? "A chronological record of all support decisions and state changes."
                    : "Model performance, evaluation signals, and workflow health."}
              </p>
            </div>
            <div className="page-actions">
              {view === "triage" && (
                <button
                  className={`button button-primary ${signedIn ? "" : "button-locked"}`}
                  onClick={() =>
                    signedIn ? setSimulateOpen(true) : requestSignIn()
                  }
                >
                  <Plus size={16} />
                  {signedIn ? "Simulate incoming ticket" : "Sign in to execute"}
                </button>
              )}
              <button className="icon-button" aria-label="More options">
                <MoreHorizontal size={19} />
              </button>
            </div>
          </div>
          {apiError && (
            <div className="api-error-banner" role="alert">
              <AlertCircle size={17} />
              <span>
                <strong>
                  {apiError.includes("changed") ||
                  apiError.toLowerCase().includes("conflict")
                    ? "Conflict detected. "
                    : "Live API request failed. "}
                </strong>
                {apiError}
              </span>
              <button
                className="button button-outline"
                onClick={() => void refreshData()}
              >
                Retry
              </button>
            </div>
          )}
          {!signedIn && (
            <div className="readonly-notice">
              <LockKeyhole size={14} />
              <span>
                Public read-only preview with sample data. Sign in to open your
                company workspace and operate ResolveOps.
              </span>
              {clerkEnabled && (
                <SignInButton mode="modal">
                  <button className="text-action">Sign in</button>
                </SignInButton>
              )}
            </div>
          )}
          <div
            className="view-tabs"
            role="tablist"
            aria-label="Workspace views"
          >
            <button
              role="tab"
              aria-selected={view === "triage"}
              className={view === "triage" ? "tab-active" : ""}
              onClick={() => changeView("triage")}
            >
              <Inbox size={15} />
              Triage workspace
              <span className="tab-count">{tickets.length}</span>
            </button>
            <button
              role="tab"
              aria-selected={view === "audit"}
              className={view === "audit" ? "tab-active" : ""}
              onClick={() => changeView("audit")}
            >
              <FileText size={15} />
              Audit log
            </button>
            <button
              role="tab"
              aria-selected={view === "metrics"}
              className={view === "metrics" ? "tab-active" : ""}
              onClick={() => changeView("metrics")}
            >
              <Gauge size={15} />
              System & metrics
            </button>
          </div>
          {view === "triage" && (
            <div className="triage-layout">
              <aside className="queue-panel">
                <div className="queue-header">
                  <div>
                    <SectionLabel>INBOX QUEUE</SectionLabel>
                    <div className="queue-heading">
                      Open tickets{" "}
                      <span>
                        {
                          tickets.filter((t) => openStatuses.includes(t.status))
                            .length
                        }
                      </span>
                    </div>
                  </div>
                  <button
                    className="icon-button small"
                    aria-label="Filter queue"
                  >
                    <ListFilter size={16} />
                  </button>
                </div>
                <label className="search-box">
                  <Search size={15} />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search tickets..."
                    aria-label="Search tickets"
                  />
                  <kbd>⌘ K</kbd>
                </label>
                <div className="filter-list">
                  {filters.map((key) => (
                    <button
                      key={key}
                      onClick={() => setFilter(key)}
                      className={`filter-item ${filter === key ? "filter-selected" : ""}`}
                    >
                      <span className="filter-name">
                        {key !== "ALL" && (
                          <i className={`filter-dot ${statusClass[key]}`} />
                        )}
                        {statusLabels[key]}
                      </span>
                      <span className="filter-count">{counts[key]}</span>
                    </button>
                  ))}
                </div>
                <div className="queue-subhead">
                  <SectionLabel>RECENT TICKETS</SectionLabel>
                  <button
                    className="text-action"
                    onClick={() => setFilter("ALL")}
                  >
                    View all
                  </button>
                </div>
                <div className="ticket-list">
                  {visibleTickets.map((ticket) => (
                    <button
                      key={ticket.id}
                      onClick={() => chooseTicket(ticket)}
                      className={`ticket-row ${selectedId === ticket.id ? "ticket-selected" : ""}`}
                    >
                      <div className="ticket-top">
                        <span className="ticket-id">{ticket.id}</span>
                        <span
                          className={`priority priority-${ticket.priority.toLowerCase()}`}
                        >
                          {ticket.priority}
                        </span>
                      </div>
                      <div className="ticket-subject">{ticket.subject}</div>
                      <div className="ticket-meta">
                        <span>{ticket.name}</span>
                        <span>·</span>
                        <span>{ticket.created}</span>
                      </div>
                      <div className="ticket-bottom">
                        <StatusBadge status={ticket.status} />
                        <RiskMeter value={ticket.risk} />
                      </div>
                    </button>
                  ))}
                  {visibleTickets.length === 0 && (
                    <div className="queue-empty">
                      No tickets match this view.
                    </div>
                  )}
                </div>
                <div className="queue-footer">
                  <span className="live-dot" /> Queue synced just now{" "}
                  <button
                    aria-label="Refresh queue"
                    onClick={() => void refreshData()}
                  >
                    <Activity size={13} />
                  </button>
                </div>
              </aside>
              {selected ? (
                <section
                  className="detail-area"
                  aria-label="Ticket investigation"
                >
                <div className="ticket-titlebar">
                  <div>
                    <div className="ticket-kicker">
                      <span>{selected.id}</span>
                      <span className="bullet">/</span>
                      <span>{selected.channel}</span>
                      <span className="bullet">/</span>
                      <span>{selected.created}</span>
                    </div>
                    <h2>{selected.subject}</h2>
                  </div>
                  <StatusBadge status={selected.status} />
                </div>
                <div className="investigation-grid">
                  <section className="column-panel customer-column">
                    <div className="panel-heading">
                      <div>
                        <SectionLabel>01 / CUSTOMER CONTEXT</SectionLabel>
                        <h3>Ticket details</h3>
                      </div>
                      <button
                        className="icon-button small"
                        aria-label="More ticket details"
                      >
                        <MoreHorizontal size={17} />
                      </button>
                    </div>
                    <div className="customer-profile">
                      <div className="customer-avatar">
                        {selected.name
                          .split(" ")
                          .map((n) => n[0])
                          .join("")}
                      </div>
                      <div className="customer-ident">
                        <strong>{selected.name}</strong>
                        <span>{selected.email}</span>
                      </div>
                      <button
                        aria-label="Open customer profile"
                        className="external-link"
                      >
                        <ArrowUpRight size={15} />
                      </button>
                    </div>
                    <div className="detail-fields">
                      <div>
                        <span>Customer since</span>
                        <strong>
                          Mar 14, 2024 <em>· 412d</em>
                        </strong>
                      </div>
                      <div>
                        <span>Plan</span>
                        <strong>
                          <span className="plan-dot" />
                          Pro · Monthly
                        </strong>
                      </div>
                      <div>
                        <span>Order / subscription</span>
                        <strong className="mono-link">
                          {selected.order} <ArrowUpRight size={12} />
                        </strong>
                      </div>
                      <div>
                        <span>Channel</span>
                        <strong>{selected.channel}</strong>
                      </div>
                    </div>
                    <div className="message-preview">
                      <div className="message-label">
                        <MessageSquareText size={13} /> CUSTOMER MESSAGE
                      </div>
                      <p>“{selected.body}”</p>
                    </div>
                    <div className="risk-card">
                      <div className="risk-card-header">
                        <div>
                          <div className="risk-title">
                            <ShieldAlert size={15} /> ML escalation risk
                          </div>
                          <span className="risk-caption">
                            ResolveRisk v3.2 · scored 2m ago
                          </span>
                        </div>
                        <span
                          className={`risk-number ${selected.risk >= 75 ? "high" : ""}`}
                        >
                          {selected.risk}
                          <small>%</small>
                        </span>
                      </div>
                      <div className="risk-progress">
                        <div
                          style={{ width: `${selected.risk}%` }}
                          className={selected.risk >= 75 ? "high" : ""}
                        />
                      </div>
                      <div className="risk-footer">
                        <span>Resolution estimate</span>
                        <strong>{selected.hours.toFixed(1)}h</strong>
                      </div>
                      <div className="reason-list">
                        {selected.reasons.map((reason) => (
                          <div key={reason}>
                            <span className="reason-dot" />
                            {reason}
                          </div>
                        ))}
                      </div>
                      <div className="risk-actions">
                        <button
                          className="button button-outline"
                          onClick={() => void scoreTicket()}
                        >
                          <Cpu size={14} />
                          {!signedIn
                            ? "Sign in to execute"
                            : scored
                              ? "Scored just now"
                              : "Score ML"}
                        </button>
                        <button
                          className="button button-dark"
                          onClick={() => void runTriage()}
                          disabled={triaging || selected.status !== "NEW"}
                        >
                          {triaging ? (
                            <LoaderCircle className="spin" size={14} />
                          ) : (
                            <Zap size={14} />
                          )}{" "}
                          {!signedIn
                            ? "Sign in to execute"
                            : selected.status === "NEW"
                              ? "Run triage"
                              : "Triage complete"}
                        </button>
                      </div>
                    </div>
                  </section>
                  <TracePanel
                    steps={trace?.steps ?? []}
                    model={trace?.model ?? null}
                    execution={trace?.execution ?? null}
                    demo={!backend}
                    expanded={expanded}
                    onToggle={(key) =>
                      setExpanded((current) =>
                        current.includes(key)
                          ? current.filter((item) => item !== key)
                          : [...current, key],
                      )
                    }
                  />
                  <section className="column-panel approval-column">
                    <div className="panel-heading">
                      <div>
                        <SectionLabel>03 / HUMAN REVIEW</SectionLabel>
                        <h3>Review & resolve</h3>
                      </div>
                      <span className="review-required">
                        <span />
                        {selected.status === "PENDING_APPROVAL"
                          ? "REVIEW REQUIRED"
                          : selected.status === "TRIAGED"
                            ? "READY FOR REVIEW"
                            : selected.status === "APPROVED"
                              ? "APPROVED"
                              : selected.status === "EXECUTING"
                                ? "EXECUTING"
                                : selected.status === "NEW"
                                  ? "AWAITING TRIAGE"
                                  : "CLOSED"}
                      </span>
                    </div>
                    <div className="approval-callout">
                      <ShieldCheck size={16} />
                      <span>{approvalGuidance[selected.status]}</span>
                    </div>
                    <label className="field-label" htmlFor="proposed-reply">
                      PROPOSED CUSTOMER REPLY
                    </label>
                    <textarea
                      id="proposed-reply"
                      className="reply-input"
                      value={reply}
                      onChange={(e) => updateDraft({ reply: e.target.value })}
                      rows={6}
                      readOnly={!signedIn}
                      aria-readonly={!signedIn}
                    />
                    <div className="reply-meta">
                      <span>Customer-facing · editable</span>
                      <span>{reply.length} chars</span>
                    </div>
                    <label
                      className="field-label action-label"
                      htmlFor="proposed-action"
                    >
                      PROPOSED ACTION
                    </label>
                    <div className="select-wrap">
                      <select
                        id="proposed-action"
                        value={action}
                        onChange={(e) => updateDraft({ action: e.target.value })}
                        disabled={!signedIn}
                      >
                        {[
                          "issue_refund",
                          "reset_workspace_access",
                          "check_refund_status",
                          "correct_invoice_tax",
                          "cancel_renewal",
                          "restore_team_access",
                          "verify_payment",
                          "update_billing_email",
                          "merge_accounts",
                          "rebuild_export",
                          "sync_subscription",
                          "review_sso_config",
                          "send_invoice_receipt",
                        ].map((item) => (
                          <option key={item} value={item}>
                            {item}
                          </option>
                        ))}
                      </select>
                      <ChevronDown size={14} />
                    </div>
                    <div className="action-note">
                      <LockKeyhole size={12} /> Approve moves the ticket to
                      APPROVED. Executing dispatches through the configured
                      action executor and records each state change in the
                      trace and audit log.
                    </div>
                    <div className="field-label key-label">
                      IDEMPOTENCY KEY{" "}
                      <button
                        onClick={generateKey}
                        className="generate-key"
                        disabled={!signedIn}
                      >
                        <Sparkles size={12} />
                        Generate
                      </button>
                    </div>
                    <div className="key-input-wrap">
                      <Hash size={13} />
                      <input
                        aria-label="Idempotency key"
                        value={idempotencyKey}
                        onChange={(e) => setIdempotencyKey(e.target.value)}
                        placeholder="Generated for each action"
                        readOnly
                      />
                      <button
                        onClick={() =>
                          idempotencyKey &&
                          void navigator.clipboard?.writeText(idempotencyKey)
                        }
                        aria-label="Copy idempotency key"
                      >
                        <Copy size={13} />
                      </button>
                    </div>
                    <div className="approval-actions">
                      {!signedIn ? (
                        <button
                          className="button button-approve"
                          onClick={requestSignIn}
                        >
                          <Check size={15} />
                          Sign in to execute
                        </button>
                      ) : availableActions.length > 0 ? (
                        <>
                          {availableActions.includes("submit_for_review") && (
                            <button
                              className="button button-approve"
                              onClick={() =>
                                void runTransition("submit_for_review")
                              }
                            >
                              <Check size={15} />
                              Submit for review
                            </button>
                          )}
                          {availableActions.includes("approve") && (
                            <button
                              className="button button-approve"
                              onClick={() => void runTransition("approve")}
                            >
                              <Check size={15} />
                              Approve
                            </button>
                          )}
                          {availableActions.includes("execute") && (
                            <button
                              className="button button-approve"
                              onClick={() => void runTransition("execute")}
                            >
                              <Zap size={15} />
                              {selected.status === "EXECUTING"
                                ? "Complete execution"
                                : "Execute action"}
                            </button>
                          )}
                          {(availableActions.includes("reject") ||
                            availableActions.includes("escalate")) && (
                            <div className="secondary-actions">
                              {availableActions.includes("reject") && (
                                <button
                                  className="button button-reject"
                                  onClick={() => void runTransition("reject")}
                                >
                                  <X size={14} />
                                  Reject
                                </button>
                              )}
                              {availableActions.includes("escalate") && (
                                <button
                                  className="button button-escalate"
                                  onClick={() => void runTransition("escalate")}
                                >
                                  <ArrowUpRight size={14} />
                                  Escalate
                                </button>
                              )}
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="approval-closed">
                          <LockKeyhole size={14} />
                          <span>
                            {triageAvailable
                              ? "Run triage from the risk panel to move this ticket to TRIAGED."
                              : "No further transitions are available from this state."}
                          </span>
                        </div>
                      )}
                    </div>
                    <p className="approval-footnote">
                      <ShieldCheck size={12} /> All actions are recorded in the
                      audit log.
                    </p>
                  </section>
                </div>
                </section>
              ) : (
                <section
                  className="detail-area detail-empty"
                  aria-label="Ticket investigation"
                >
                  <div className="empty-panel">
                    <div className="empty-icon">
                      {loadingTickets ? (
                        <LoaderCircle className="spin" size={19} />
                      ) : (
                        <Inbox size={19} />
                      )}
                    </div>
                    <h2>
                      {loadingTickets
                        ? "Loading tickets..."
                        : "No tickets in this workspace yet"}
                    </h2>
                    <p>
                      {loadingTickets
                        ? "Fetching the queue from Neon PostgreSQL."
                        : "Customer requests submitted through your public support portal will appear here. Use Simulate incoming ticket to create a sample request."}
                    </p>
                  </div>
                </section>
              )}
            </div>
          )}
          {view === "audit" && (
            <section className="standalone-view">
              <div className="audit-toolbar">
                <div className="audit-summary">
                  <div className="summary-icon">
                    <Activity size={17} />
                  </div>
                  <div>
                    <strong>{audit.length} events</strong>
                    <span>Immutable · newest first</span>
                  </div>
                </div>
                <div className="audit-controls">
                  <label className="search-box audit-search">
                    <Search size={15} />
                    <input
                      value={auditSearch}
                      onChange={(e) => setAuditSearch(e.target.value)}
                      placeholder="Search events..."
                      aria-label="Search audit events"
                    />
                  </label>
                  <label className="audit-select">
                    <Filter size={14} />
                    <select
                      aria-label="Filter by transition"
                      value={auditFilter}
                      onChange={(e) => setAuditFilter(e.target.value)}
                    >
                      <option value="ALL">All transitions</option>
                      {filters.slice(1).map((s) => (
                        <option key={s} value={s}>
                          {statusLabels[s]}
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={13} />
                  </label>
                </div>
              </div>
              <div className="table-wrap">
                <table className="audit-table">
                  <thead>
                    <tr>
                      <th>EVENT</th>
                      <th>TICKET</th>
                      <th>ACTOR</th>
                      <th>TRANSITION</th>
                      <th>TIME</th>
                      <th>PAYLOAD</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownAudit.map((event) => (
                      <AuditRow key={event.id} event={event} />
                    ))}
                    {shownAudit.length === 0 && (
                      <tr>
                        <td colSpan={6} className="table-empty">
                          No audit events match your filters.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="table-footer">
                <span>
                  Showing {shownAudit.length} of {audit.length} events
                </span>
                <span>
                  <LockKeyhole size={12} /> Audit events are append-only
                </span>
              </div>
            </section>
          )}
          {view === "metrics" && (
            <section className="standalone-view metrics-view">
              <div className="metrics-section-head">
                <div>
                  <SectionLabel>MODEL PERFORMANCE</SectionLabel>
                  <h2>{metrics?.model.name ?? "Model metrics unavailable"}</h2>
                  <p>
                    {metrics?.model.metricsSource ??
                      "Waiting for metrics from the configured API."}
                  </p>
                </div>
                <span className="model-chip">
                  <span className="live-dot" />
                  {metrics?.model.source === "artifact"
                    ? "ARTIFACT MODEL"
                    : metrics?.model.source === "heuristic-baseline"
                      ? "HEURISTIC BASELINE"
                      : metrics?.model.source === "demo"
                        ? "DEMO METRICS"
                        : "METRICS UNAVAILABLE"}
                </span>
              </div>
              <div className="metric-cards">
                <MetricCard
                  icon={<Gauge size={17} />}
                  label="ROC-AUC"
                  value={metrics ? metrics.model.rocAuc.toFixed(4) : "—"}
                  delta="reported"
                  detail="offline validation"
                  tone="green"
                />
                <MetricCard
                  icon={<TargetIcon />}
                  label="F1 SCORE"
                  value={metrics ? metrics.model.f1.toFixed(4) : "—"}
                  delta="reported"
                  detail="offline validation"
                  tone="green"
                />
                <MetricCard
                  icon={<Clock3 size={17} />}
                  label="RESOLUTION MAE"
                  value={
                    metrics
                      ? `${metrics.model.resolutionMaeHours.toFixed(2)}h`
                      : "—"
                  }
                  delta="reported"
                  detail="offline validation"
                  tone="green"
                />
                <MetricCard
                  icon={<Zap size={17} />}
                  label="ROUTING ACCURACY"
                  value={
                    metrics
                      ? `${(metrics.model.routingAccuracy * 100).toFixed(1)}%`
                      : "—"
                  }
                  delta="reported"
                  detail="offline validation"
                  tone="green"
                />
              </div>
              <div className="metrics-grid">
                <div className="metric-panel">
                  <div className="metric-panel-heading">
                    <div>
                      <SectionLabel>OFFLINE EVALUATION</SectionLabel>
                      <h3>Routing quality</h3>
                    </div>
                    <span className="eval-tag">EVAL-2025-12-14</span>
                  </div>
                  <div className="eval-bars">
                    {[
                      ["Billing classification", 96],
                      ["Priority assignment", 92],
                      ["Escalation prediction", 89],
                      ["Resolution action", 94],
                    ].map(([label, value]) => (
                      <div className="eval-row" key={label as string}>
                        <div>
                          <span>{label}</span>
                          <strong>{value}%</strong>
                        </div>
                        <div className="eval-track">
                          <i style={{ width: `${value}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="latency-strip">
                    <span>Median inference latency</span>
                    <strong>182ms</strong>
                    <span>p95</span>
                    <strong>416ms</strong>
                  </div>
                </div>
                <div className="metric-panel state-panel">
                  <div className="metric-panel-heading">
                    <div>
                      <SectionLabel>WORKFLOW INTEGRITY</SectionLabel>
                      <h3>State machine</h3>
                    </div>
                    <span className="integrity-chip">
                      <CheckCircle2 size={13} />
                      Enforced
                    </span>
                  </div>
                  <div className="state-flow">
                    <div className="state-node state-new">NEW</div>
                    <ArrowRight />
                    <div className="state-node state-triaged">TRIAGED</div>
                    <ArrowRight />
                    <div className="state-node state-pending">
                      PENDING
                      <br />
                      APPROVAL
                    </div>
                    <ArrowRight />
                    <div className="state-node state-approved">APPROVED</div>
                    <ArrowRight />
                    <div className="state-node state-approved">EXECUTING</div>
                    <ArrowRight />
                    <div className="state-node state-done">EXECUTED</div>
                  </div>
                  <div className="transition-list">
                    {[
                      ["NEW", "TRIAGED", "Triage pipeline"],
                      ["TRIAGED", "PENDING_APPROVAL", "Submit for review"],
                      ["PENDING_APPROVAL", "APPROVED", "Human approval"],
                      ["APPROVED", "EXECUTING", "Execution dispatch"],
                      ["EXECUTING", "EXECUTED", "Executor result (or FAILED)"],
                      ["PENDING_APPROVAL", "REJECTED", "Human rejection"],
                      ["TRIAGED", "ESCALATED", "Risk threshold"],
                    ].map(([from, to, actor]) => (
                      <div key={`${from}-${to}`} className="transition-row">
                        <span className="transition-pair">
                          {from} <ArrowRight size={11} /> {to}
                        </span>
                        <span>{actor}</span>
                        <CheckCircle2 size={13} />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              <div className="metrics-footer">
                <span>
                  <ShieldCheck size={14} /> Decisions requiring human approval:{" "}
                  <strong>100%</strong>
                </span>
                <span>
                  <Database size={14} /> Evaluation dataset:{" "}
                  <strong>1,240 labeled tickets</strong>
                </span>
              </div>
            </section>
          )}
        </div>
      </div>
      {toast && (
        <div className="toast-banner" role="status">
          <CheckCircle2 size={17} />
          {toast}
          <button
            aria-label="Dismiss notification"
            onClick={() => setToast("")}
          >
            <X size={15} />
          </button>
        </div>
      )}
      {simulateOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSimulateOpen(false);
          }}
        >
          <section
            className="simulate-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="simulate-title"
          >
            <div className="modal-heading">
              <div>
                <div className="eyebrow">
                  <span className="eyebrow-square" /> DEMO CONTROLS
                </div>
                <h2 id="simulate-title">Simulate incoming ticket</h2>
                <p>
                  Choose a scenario to add a realistic ticket to the live queue.
                </p>
              </div>
              <button
                className="icon-button"
                onClick={() => setSimulateOpen(false)}
                aria-label="Close modal"
              >
                <X size={18} />
              </button>
            </div>
            <div className="preset-list">
              {presets.map((preset, index) => (
                <button
                  key={preset}
                  className="preset-button"
                  onClick={() => addTicket(preset)}
                >
                  <span className="preset-icon">
                    {index === 0 ? (
                      <AlertCircle size={17} />
                    ) : index === 1 ? (
                      <ArrowDownRight size={17} />
                    ) : index === 2 ? (
                      <MessageSquareText size={17} />
                    ) : (
                      <Copy size={17} />
                    )}
                  </span>
                  <span>
                    <strong>{preset}</strong>
                    <small>
                      {
                        [
                          "High severity · billing impact",
                          "Customer requests funds returned",
                          "Missing account details",
                          "Repeated support request",
                        ][index]
                      }
                    </small>
                  </span>
                  <ChevronRight size={16} />
                </button>
              ))}
            </div>
            <div className="modal-foot">
              <span>
                <Sparkles size={13} />
                Sample ticket content is saved through the active API
              </span>
              <button
                className="button button-outline"
                onClick={() => setSimulateOpen(false)}
              >
                Cancel
              </button>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
function TracePanel({
  steps,
  model,
  execution,
  demo,
  expanded,
  onToggle,
}: {
  steps: TraceStep[];
  model: string | null;
  execution: TicketTrace["execution"];
  demo: boolean;
  expanded: string[];
  onToggle: (key: string) => void;
}) {
  const demoSteps = demo && steps.length === 0;
  const executionDetails = execution?.details ?? {};
  const executionSimulated = executionDetails.simulated === true;
  const deliveryStatus =
    typeof executionDetails.delivery_status === "string"
      ? executionDetails.delivery_status
      : null;
  const providerMessageId =
    typeof executionDetails.provider_message_id === "string"
      ? executionDetails.provider_message_id
      : null;
  const failureMessage =
    execution &&
    execution.status === "failed" &&
    typeof executionDetails.message === "string"
      ? executionDetails.message
      : null;
  const displayedSteps = steps.length
    ? steps.map((step, index) => ({
        key: `${step.tool}-${index}`,
        title: step.tool,
        description: "Stored tool input and output",
        input: step.input,
        output: step.output,
        latency: "logged",
      }))
    : demoSteps
      ? agentSteps.map((step) => ({
          key: step.key,
          title: step.title,
          description: step.description,
          input: JSON.parse(step.args) as Record<string, unknown>,
          output: JSON.parse(step.output) as Record<string, unknown>,
          latency: step.latency,
        }))
      : [];
  return (
    <section className="column-panel trace-column">
      <div className="panel-heading">
        <div>
          <SectionLabel>02 / AGENT TRACE</SectionLabel>
          <h3>
            Investigation{" "}
            <span className="trace-count">{displayedSteps.length} steps</span>
          </h3>
        </div>
        <span className="trace-status">
          <span className={displayedSteps.length ? "live-dot" : ""} />
          {displayedSteps.length
            ? demoSteps
              ? "Demo sample"
              : "Recorded"
            : "No trace"}
        </span>
      </div>
      <div className="trace-summary">
        <div className="trace-summary-icon">
          <Bot size={16} />
        </div>
        <div>
          <strong>
            {model ??
              (demoSteps ? "Sample triage trace" : "Ticket investigation")}
          </strong>
          <span>
            {demoSteps
              ? "Illustrative demo data"
              : `${displayedSteps.length} persisted trace entries`}
          </span>
        </div>
      </div>
      {execution && (
        <div className={`execution-outcome execution-${execution.status}`}>
          <div>
            <strong>Action execution</strong>
            <span>
              {execution.action} ·{" "}
              {execution.updatedAt
                ? new Date(execution.updatedAt).toLocaleString()
                : "status recorded"}
            </span>
          </div>
          <b className={executionSimulated ? "execution-simulated" : undefined}>
            {executionSimulated ? "simulated" : execution.status}
          </b>
          {executionSimulated && (
            <p className="execution-note">
              Dry run — no email or webhook was sent. This outcome is simulated,
              not a real delivery.
            </p>
          )}
          {!executionSimulated && deliveryStatus && (
            <p className="execution-provider">
              Delivery <code>{deliveryStatus}</code>
              {providerMessageId ? (
                <>
                  {" · provider message "}
                  <code>{providerMessageId}</code>
                </>
              ) : null}
            </p>
          )}
          {failureMessage && <p className="execution-note">{failureMessage}</p>}
          <details>
            <summary>Details</summary>
            <pre>{JSON.stringify(execution.details, null, 2)}</pre>
          </details>
        </div>
      )}
      {displayedSteps.length ? (
        <div className="timeline">
          {displayedSteps.map((step) => {
            const isOpen = expanded.includes(step.key);
            return (
              <article
                key={step.key}
                className={`trace-step ${isOpen ? "trace-open" : ""}`}
              >
                <div className="timeline-line" />
                <button
                  className="step-toggle"
                  onClick={() => onToggle(step.key)}
                  aria-expanded={isOpen}
                >
                  <span className="step-icon">
                    <Bot size={14} />
                  </span>
                  <span className="step-copy">
                    <strong>{step.title}</strong>
                    <small>{step.description}</small>
                  </span>
                  <span className="step-latency">{step.latency}</span>
                  {isOpen ? (
                    <ChevronDown size={14} />
                  ) : (
                    <ChevronRight size={14} />
                  )}
                </button>
                {isOpen && (
                  <div className="step-details">
                    <div>
                      <span>INPUT</span>
                      <code>{JSON.stringify(step.input, null, 2)}</code>
                    </div>
                    <div>
                      <span>OUTPUT</span>
                      <code>{JSON.stringify(step.output, null, 2)}</code>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        <div className="queue-empty">
          No investigation trace has been recorded for this ticket.
        </div>
      )}
      {displayedSteps.length > 0 && (
        <div className="trace-footer">
          <span>
            <Clock3 size={13} />
            Trace entries
          </span>
          <strong>{displayedSteps.length}</strong>
          <span className="trace-divider" />
          <span>{demoSteps ? "Source" : "Model"}</span>
          <strong>{demoSteps ? "demo" : (model ?? "unavailable")}</strong>
        </div>
      )}
    </section>
  );
}

function AuditRow({ event }: { event: AuditEvent }) {
  const [open, setOpen] = useState(false);
  const executionStatus =
    typeof event.payload.execution_status === "string"
      ? event.payload.execution_status
      : null;
  return (
    <>
      <tr>
        <td>
          <span className="event-id">{event.eventType ?? event.id}</span>
          {executionStatus && (
            <span className={`execution-badge execution-${executionStatus}`}>
              {executionStatus}
            </span>
          )}
        </td>
        <td>
          <span className="mono-link">{event.ticketId}</span>
        </td>
        <td>
          <span className="actor-name">
            <span className="actor-dot">
              {event.actor.startsWith("A.") ? "AM" : "AI"}
            </span>
            {event.actor}
          </span>
        </td>
        <td>
          <span className="transition-badge">
            {event.from}
            <ArrowRight size={12} />
            <b>{shortStatus(event.to)}</b>
          </span>
        </td>
        <td className="time-cell">{event.time}</td>
        <td>
          <button
            className="payload-toggle"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
          >
            {open ? "Hide" : "View"} JSON <ChevronDown size={12} />
          </button>
        </td>
      </tr>
      {open && (
        <tr className="payload-row">
          <td colSpan={6}>
            <pre>{JSON.stringify(event.payload, null, 2)}</pre>
          </td>
        </tr>
      )}
    </>
  );
}
function MetricCard({
  icon,
  label,
  value,
  delta,
  detail,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  delta: string;
  detail: string;
  tone: string;
}) {
  return (
    <div className="metric-card">
      <div className="metric-card-top">
        <span className="metric-icon">{icon}</span>
        <span className="metric-label">{label}</span>
      </div>
      <strong className="metric-value">{value}</strong>
      <div className="metric-delta">
        <span className={`delta-${tone}`}>{delta}</span>
        <span>{detail}</span>
      </div>
      <div className="sparkline" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
function TargetIcon() {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="10" cy="10" r="3" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M10 1v3M19 10h-3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
