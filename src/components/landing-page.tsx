'use client'

import { Fragment, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ClerkProvider, SignInButton, SignUpButton, useAuth } from '@clerk/nextjs'
import { ArrowRight, ArrowUpRight, Check, Mail, Menu, RotateCcw } from 'lucide-react'
import {
  CAPABILITIES,
  DEMO_TICKET,
  PLANS,
  PRICING_NOTE,
  STATE_CHAIN,
  SUPPORT_EMAIL,
  USE_CASES,
  WORKFLOW_STEPS,
  type DemoAuditEvent,
} from '@/src/lib/concept-content'
import InquiryDialog, { type InquiryRequest } from './inquiry-dialog'
import styles from './landing-page.module.css'

const NAV_LINKS = [
  { href: '#demo', label: 'Product demo' },
  { href: '#workflow', label: 'Workflow' },
  { href: '#approval', label: 'Approval' },
  { href: '#capabilities', label: 'Capabilities' },
  { href: '#pricing', label: 'Pricing' },
]

type GateStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'EXECUTING' | 'EXECUTED' | 'REJECTED'

const EXECUTION_COPY: Record<GateStatus, { outcome: string; label: string; detail: string }> = {
  PENDING_APPROVAL: {
    outcome: 'held',
    label: DEMO_TICKET.execution.label,
    detail: DEMO_TICKET.execution.detail,
  },
  APPROVED: {
    outcome: 'starting',
    label: 'Approved — executor starting',
    detail: 'The approved action and reply are queued for delivery in this demo walkthrough.',
  },
  EXECUTING: {
    outcome: 'in progress',
    label: 'Executing — delivery in progress',
    detail: 'Sending once with an idempotency key; retries will not create a duplicate send.',
  },
  EXECUTED: {
    outcome: 'succeeded',
    label: 'Executed — simulated dry run',
    detail: 'Demo walkthrough only: no real email or webhook left this page.',
  },
  REJECTED: {
    outcome: 'not requested',
    label: 'Not executed — rejected at the gate',
    detail: 'No reply, email, webhook, or customer-visible change was made.',
  },
}

const BOUNDARY_COPY: Record<GateStatus, { title: string; note: string }> = {
  PENDING_APPROVAL: {
    title: 'Execution paused at the approval boundary',
    note: 'Human decision required',
  },
  APPROVED: {
    title: 'Approved — execution starting',
    note: 'Human decision recorded',
  },
  EXECUTING: {
    title: 'Executing — delivery in progress',
    note: 'Idempotent send, once',
  },
  EXECUTED: {
    title: 'Executed — simulated dry run',
    note: 'No email or webhook sent',
  },
  REJECTED: {
    title: 'Rejected — execution stopped',
    note: 'Nothing was sent',
  },
}

const GATE_COPY: Record<GateStatus, { title: string; note: string }> = {
  PENDING_APPROVAL: {
    title: DEMO_TICKET.gate.title,
    note: DEMO_TICKET.gate.note,
  },
  APPROVED: {
    title: 'Gate passed — approved',
    note: 'The reviewer approved the action and reply. Execution is recorded below.',
  },
  EXECUTING: {
    title: 'Gate passed — approved',
    note: 'The reviewer approved the action and reply. Execution is recorded below.',
  },
  EXECUTED: {
    title: 'Gate passed — approved',
    note: 'The reviewer approved the action and reply. Execution is recorded below.',
  },
  REJECTED: {
    title: 'Gate closed — rejected',
    note: 'The reviewer rejected the proposal. Nothing was executed and the ticket is closed.',
  },
}

type AuthVariant = 'header' | 'menu'

function Brand() {
  return (
    <Link href="/" className={styles.brand} aria-label="ResolveOps home">
      <span className={styles.brandMark} aria-hidden="true">
        R
      </span>
      <span className={styles.brandName}>ResolveOps</span>
    </Link>
  )
}

function ClerkAuthActions({ variant, onSelect }: { variant: AuthVariant; onSelect?: () => void }) {
  const { isLoaded, isSignedIn } = useAuth()

  if (!isLoaded) return null

  const isMenu = variant === 'menu'
  const signInClass = isMenu
    ? `${styles.btn} ${styles.btnOutlineDark} ${styles.btnBlock}`
    : `${styles.btn} ${styles.btnOutlineWhite} ${styles.btnSmall}`
  const signUpClass = isMenu
    ? `${styles.btn} ${styles.btnInk} ${styles.btnBlock}`
    : `${styles.btn} ${styles.btnWhite} ${styles.btnSmall} ${styles.headerCta}`
  const consoleClass = isMenu
    ? `${styles.btn} ${styles.btnInk} ${styles.btnBlock}`
    : `${styles.btn} ${styles.btnWhite} ${styles.btnSmall} ${styles.headerCta}`

  if (isSignedIn) {
    return (
      <Link href="/workspace" className={consoleClass} onClick={onSelect}>
        Open console
      </Link>
    )
  }

  return (
    <>
      <SignInButton mode="modal">
        <button type="button" className={signInClass} onClick={onSelect}>
          Sign in
        </button>
      </SignInButton>
      <SignUpButton mode="modal">
        <button type="button" className={signUpClass} onClick={onSelect}>
          Sign up
        </button>
      </SignUpButton>
    </>
  )
}

function AuthActions({
  authEnabled,
  variant,
  onSelect,
}: {
  authEnabled: boolean
  variant: AuthVariant
  onSelect?: () => void
}) {
  if (!authEnabled) {
    const className =
      variant === 'menu'
        ? `${styles.btn} ${styles.btnInk} ${styles.btnBlock}`
        : `${styles.btn} ${styles.btnWhite} ${styles.btnSmall} ${styles.headerCta}`
    return (
      <Link href="/workspace" className={className} onClick={onSelect}>
        Open console
      </Link>
    )
  }

  return <ClerkAuthActions variant={variant} onSelect={onSelect} />
}

function HeroPlate() {
  const t = DEMO_TICKET
  const [status, setStatus] = useState<GateStatus>('PENDING_APPROVAL')
  const [events, setEvents] = useState<DemoAuditEvent[]>(() => [...t.auditPending])
  const [reply, setReply] = useState(t.draftResponse)
  const [editing, setEditing] = useState(false)
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])
  const logRef = useRef<HTMLDivElement | null>(null)

  const pending = status === 'PENDING_APPROVAL'
  const execution = EXECUTION_COPY[status]
  const boundary = BOUNDARY_COPY[status]
  const gate = GATE_COPY[status]
  const draftLabel = pending
    ? 'Draft response — prepared by AI, not sent'
    : status === 'REJECTED'
      ? 'Draft response — rejected, not sent'
      : 'Draft response — approved, still simulated'

  useEffect(() => {
    const scheduled = timers.current
    return () => {
      scheduled.forEach((timer) => clearTimeout(timer))
      scheduled.length = 0
    }
  }, [])

  useEffect(() => {
    const log = logRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [events])

  function clearTimers() {
    timers.current.forEach((timer) => clearTimeout(timer))
    timers.current = []
  }

  function appendEvents(...lines: DemoAuditEvent[]) {
    setEvents((previous) => [...previous, ...lines])
  }

  function commitEdit() {
    if (reply !== t.draftResponse) {
      appendEvents({
        time: '14:41:24',
        event: 'reply_edited',
        detail: 'human_operator · reply edited before approval · simulated (demo)',
      })
    }
    setEditing(false)
  }

  function handleApprove() {
    if (!pending) return
    if (editing) commitEdit()
    appendEvents({
      time: '14:41:26',
      event: 'status_transition',
      detail: 'PENDING_APPROVAL → APPROVED · human_operator',
    })
    setStatus('APPROVED')
    const start = setTimeout(() => {
      appendEvents({
        time: '14:41:26',
        event: 'status_transition',
        detail: 'APPROVED → EXECUTING · system',
      })
      setStatus('EXECUTING')
      const finish = setTimeout(() => {
        appendEvents(
          { time: '14:41:28', event: 'status_transition', detail: 'EXECUTING → EXECUTED · system' },
          { time: '14:41:28', event: 'execution_succeeded', detail: 'provider: resend · simulated (demo)' },
        )
        setStatus('EXECUTED')
      }, 700)
      timers.current.push(finish)
    }, 600)
    timers.current.push(start)
  }

  function handleEdit() {
    if (!pending) return
    if (editing) {
      commitEdit()
      return
    }
    setEditing(true)
  }

  function handleReject() {
    if (!pending) return
    clearTimers()
    setEditing(false)
    appendEvents({
      time: '14:41:26',
      event: 'status_transition',
      detail: 'PENDING_APPROVAL → REJECTED · human_operator',
    })
    setStatus('REJECTED')
  }

  function handleReset() {
    clearTimers()
    setStatus('PENDING_APPROVAL')
    setReply(t.draftResponse)
    setEditing(false)
    setEvents([...t.auditPending])
  }

  return (
    <figure className={styles.plateFigure}>
      <div className={styles.plate}>
        <div className={styles.plateTop}>
          <div className={styles.plateIdGroup}>
            <span className={styles.mono}>{t.requestId}</span>
            <span className={styles.demoTag}>{t.demoLabel}</span>
          </div>
          <span className={styles.plateState}>{status}</span>
        </div>

        <div className={styles.proposalGrid}>
          <div className={styles.propCell}>
            <p className={styles.plateLabel}>Classification</p>
            <p className={styles.propBig}>{t.classification}</p>
            <p className={styles.plateMeta}>{t.priority}</p>
            <p className={styles.plateMeta}>
              <span className={styles.monoSmall}>{t.receivedAt}</span> · {t.channel}
            </p>
          </div>
          <div className={styles.propCell}>
            <p className={styles.plateLabel}>Customer request</p>
            <p className={styles.propQuote}>&ldquo;{t.customerRequest}&rdquo;</p>
          </div>
          <div className={styles.propCell}>
            <p className={styles.plateLabel}>Proposed action</p>
            <p className={styles.propBig}>{t.proposedAction.label}</p>
            <p className={styles.plateMeta}>
              <span className={styles.monoSmall}>{t.proposedAction.id}</span>
            </p>
            <p className={styles.plateMeta}>{t.proposedAction.note}</p>
          </div>
        </div>

        <div className={styles.draftRow}>
          {editing ? (
            <>
              <label htmlFor="hero-draft-reply" className={styles.plateLabel}>
                Draft response — editing as reviewer, not sent
              </label>
              <textarea
                id="hero-draft-reply"
                className={styles.draftInput}
                rows={3}
                value={reply}
                onChange={(event) => setReply(event.target.value)}
                spellCheck={false}
              />
              <p className={styles.plateMeta}>
                Your edit stays on this plate. Nothing is sent until a person approves.
              </p>
            </>
          ) : (
            <>
              <p className={styles.plateLabel}>{draftLabel}</p>
              <p className={styles.draftText}>&ldquo;{reply}&rdquo;</p>
            </>
          )}
        </div>

        <div className={styles.boundaryBand}>
          <span className={styles.boundaryState}>{status}</span>
          <span className={styles.boundaryTitle}>{boundary.title}</span>
          <span className={styles.boundaryNote}>{boundary.note}</span>
        </div>

        <div className={styles.humanGrid}>
          <div className={styles.gateCell}>
            <p className={styles.plateLabel}>Approval gate</p>
            <p className={styles.gateTitle}>{gate.title}</p>
            <p className={styles.plateMeta}>{gate.note}</p>
            <div className={styles.gateButtons}>
              {pending ? (
                <>
                  <button
                    type="button"
                    className={`${styles.gateBtn} ${styles.gateBtnPrimary}`}
                    onClick={handleApprove}
                  >
                    Approve &amp; execute
                  </button>
                  <button
                    type="button"
                    className={`${styles.gateBtn} ${styles.gateBtnOutline}`}
                    onClick={handleEdit}
                  >
                    {editing ? 'Save edit' : 'Edit reply'}
                  </button>
                  <button
                    type="button"
                    className={`${styles.gateBtn} ${styles.gateBtnOutline}`}
                    onClick={handleReject}
                  >
                    Reject
                  </button>
                </>
              ) : null}
              <button type="button" className={`${styles.gateBtn} ${styles.gateBtnReset}`} onClick={handleReset}>
                <RotateCcw size={13} aria-hidden="true" /> Reset
              </button>
            </div>
          </div>
          <div className={styles.execCell} aria-live="polite">
            <p className={styles.plateLabel}>
              Execution status <span className={styles.execOutcome}>{execution.outcome}</span>
            </p>
            <p className={styles.execValue}>{execution.label}</p>
            <p className={styles.plateMeta}>{execution.detail}</p>
          </div>
          <div className={styles.auditCell}>
            <p className={styles.plateLabel}>Audit record — simulated</p>
            <div
              ref={logRef}
              className={styles.plateAuditScroll}
              role="log"
              aria-live="polite"
              aria-label="Simulated audit record for demo ticket RSL-8F2A"
              tabIndex={0}
            >
              <ul className={styles.plateAudit}>
                {events.map((line, index) => (
                  <li key={`${line.time}-${line.event}-${line.detail}-${index}`}>
                    <span className={styles.auditTime}>{line.time}</span> {line.event} · {line.detail}
                  </li>
                ))}
              </ul>
            </div>
            <p className={styles.plateMeta}>
              Append-only. Simulated locally — no email or webhook is sent.
            </p>
          </div>
        </div>
      </div>
      <figcaption className={styles.plateCaption}>
        {t.demoNote} These controls run a local demo walkthrough — no real email, webhook, or customer-visible change
        is sent.
      </figcaption>
    </figure>
  )
}

function LandingContent({ authEnabled }: { authEnabled: boolean }) {
  const t = DEMO_TICKET
  const menuRef = useRef<HTMLDetailsElement>(null)
  const [inquiry, setInquiry] = useState<InquiryRequest | null>(null)

  function closeMenu() {
    menuRef.current?.removeAttribute('open')
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Brand />
          <nav className={styles.nav} aria-label="Primary">
            {NAV_LINKS.map((link) => (
              <a key={link.href} href={link.href}>
                {link.label}
              </a>
            ))}
          </nav>
          <div className={styles.headerActions}>
            <div className={styles.headerAuth}>
              <AuthActions authEnabled={authEnabled} variant="header" />
            </div>
            <details className={styles.menu} ref={menuRef}>
              <summary className={styles.menuSummary} aria-label="Toggle navigation menu">
                <Menu size={18} aria-hidden="true" />
              </summary>
              <div className={styles.menuPanel}>
                <nav aria-label="Mobile sections">
                  {NAV_LINKS.map((link) => (
                    <a key={link.href} href={link.href} onClick={closeMenu}>
                      {link.label}
                    </a>
                  ))}
                </nav>
                <div className={styles.menuAuth}>
                  <AuthActions authEnabled={authEnabled} variant="menu" onSelect={closeMenu} />
                </div>
              </div>
            </details>
          </div>
        </div>
      </header>

      <main>
        <section className={styles.hero} aria-labelledby="hero-title">
          <div className={styles.container}>
            <p className={styles.eyebrow}>ResolveOps / AI support operations</p>
            <h1 id="hero-title" className={styles.heroTitle}>
              The machine proposes.
              <br />
              <span>The human approves.</span>
            </h1>
            <p className={styles.heroLede}>
              ResolveOps sorts every support request, proposes the action, and drafts the reply. Then it stops — at a
              hard boundary only a person on your team can cross. Nothing is sent until someone approves it.
            </p>
            <div className={styles.heroActions}>
              <Link href="/workspace" className={`${styles.btn} ${styles.btnWhite} ${styles.btnLarge}`}>
                Open the console <ArrowRight size={16} aria-hidden="true" />
              </Link>
              <button
                type="button"
                onClick={() => setInquiry({ topic: 'Team plan access', source: 'hero' })}
                className={`${styles.btn} ${styles.btnOutlineWhite} ${styles.btnLarge}`}
              >
                Request Team access <Mail size={16} aria-hidden="true" />
              </button>
              <Link href="/support/demo" className={`${styles.btn} ${styles.btnOutlineWhite} ${styles.btnLarge}`}>
                Try the intake demo <ArrowUpRight size={16} aria-hidden="true" />
              </Link>
            </div>
            <p className={styles.heroNote}>
              Approval required by default · Resend email and signed webhooks · Append-only audit trail
            </p>
          </div>
          <div className={`${styles.container} ${styles.plateWrap}`}>
            <HeroPlate />
          </div>
        </section>

        <section id="demo" className={`${styles.section} ${styles.sectionWhite}`} aria-labelledby="demo-title">
          <div className={styles.container}>
            <div className={styles.splitHead}>
              <div>
                <p className={styles.kicker}>Product demonstration</p>
                <h2 id="demo-title" className={styles.h2}>
                  One request.
                  <br />
                  One gate.
                  <br />
                  One record.
                </h2>
              </div>
              <p className={styles.headLede}>
                Follow sample ticket RSL-8F2A across the boundary. Everything shown is demo data — a sample record, not
                a live customer request.
              </p>
            </div>

            <div className={styles.ledgerBar}>
              <span className={styles.ledgerBarTitle}>Sample record — RSL-8F2A</span>
              <span className={styles.demoTagLight}>{t.demoLabel}</span>
            </div>
            <ol className={styles.ledger}>
              <li className={styles.ledgerCol}>
                <div className={styles.ledgerTop}>
                  <span className={styles.colLabel}>Intake and triage</span>
                  <span className={styles.monoSmall}>{t.receivedAt}</span>
                </div>
                <p className={styles.colState}>NEW → TRIAGED</p>
                <p className={styles.colQuote}>&ldquo;{t.customerRequest}&rdquo;</p>
                <dl className={styles.colMeta}>
                  <div>
                    <dt>Classification</dt>
                    <dd>{t.classification}</dd>
                  </div>
                  <div>
                    <dt>Proposed action</dt>
                    <dd>
                      {t.proposedAction.label} <span className={styles.monoSmall}>{t.proposedAction.id}</span>
                    </dd>
                  </div>
                </dl>
              </li>
              <li className={styles.ledgerCol}>
                <div className={styles.ledgerTop}>
                  <span className={styles.colLabel}>The gate</span>
                  <span className={styles.monoSmall}>14:32:12</span>
                </div>
                <p className={styles.colState}>PENDING_APPROVAL</p>
                <p className={styles.colBody}>{t.gate.note}</p>
                <p className={styles.colQuote}>&ldquo;{t.draftResponse}&rdquo;</p>
                <p className={styles.colNote}>A reviewer can edit the reply or action, then approve, reject, or escalate.</p>
              </li>
              <li className={styles.ledgerCol}>
                <div className={styles.ledgerTop}>
                  <span className={styles.colLabel}>Decision and delivery</span>
                  <span className={styles.monoSmall}>14:41:26</span>
                </div>
                <p className={styles.colState}>PENDING_APPROVAL → APPROVED → EXECUTING → EXECUTED</p>
                <p className={styles.colBody}>
                  A person approves. The executor sends once with an idempotency key, then records the provider result.
                  Retries reuse the key and never duplicate the send.
                </p>
                <p className={styles.colNote}>
                  Shown as a simulated dry run (demo) — no email, webhook, or customer-visible change leaves this page.
                </p>
              </li>
              <li className={styles.ledgerCol}>
                <div className={styles.ledgerTop}>
                  <span className={styles.colLabel}>The record</span>
                  <span className={styles.monoSmall}>append-only</span>
                </div>
                <ul className={styles.colAudit} aria-label="Sample audit record (demo data)">
                  {t.auditResolved.map((line) => (
                    <li key={line.time + line.event + line.detail}>
                      <span className={styles.auditTime}>{line.time}</span>
                      <span>{line.event}</span>
                      <span>{line.detail}</span>
                    </li>
                  ))}
                </ul>
              </li>
            </ol>
          </div>
        </section>

        <section id="workflow" className={`${styles.section} ${styles.sectionPaper}`} aria-labelledby="workflow-title">
          <div className={styles.container}>
            <div className={styles.splitHead}>
              <div>
                <p className={styles.kicker}>Workflow</p>
                <h2 id="workflow-title" className={styles.h2}>
                  Four moves.
                  <br />
                  No bypass.
                </h2>
              </div>
              <p className={styles.headLede}>
                Each step has one owner and one legal outcome. The server refuses any transition that tries to skip the
                gate.
              </p>
            </div>
            <ol className={styles.workflowGrid}>
              {WORKFLOW_STEPS.map((step, index) => (
                <li key={step.id} className={styles.workflowStep}>
                  <span className={styles.workflowNum} aria-hidden="true">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <h3 className={styles.workflowTitle}>{step.title}</h3>
                  <p className={styles.workflowBody}>{step.body}</p>
                  <p className={styles.workflowState}>{step.stateLine}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="approval" className={styles.inkSection} aria-labelledby="approval-title">
          <div className={styles.container}>
            <div className={styles.approvalGrid}>
              <div>
                <p className={styles.kickerLight}>Human approval and execution</p>
                <h2 id="approval-title" className={styles.approvalTitle}>
                  A gate,
                  <br />
                  not a
                  <br />
                  <span>checkbox.</span>
                </h2>
              </div>
              <div className={styles.approvalRules}>
                <div className={styles.ruleBlock}>
                  <h3 className={styles.ruleTitle}>AI proposes</h3>
                  <ul className={styles.ruleList}>
                    <li>Classification, risk score, and runbook match</li>
                    <li>One proposed action with a tool trace</li>
                    <li>A drafted reply a reviewer can edit</li>
                  </ul>
                </div>
                <div className={styles.ruleBlock}>
                  <h3 className={styles.ruleTitle}>Human decides</h3>
                  <ul className={styles.ruleList}>
                    <li>Approve the action and reply together</li>
                    <li>Edit either, or reject and escalate</li>
                    <li>Nothing is sent on the model&apos;s authority</li>
                  </ul>
                </div>
                <div className={styles.ruleBlock}>
                  <h3 className={styles.ruleTitle}>System executes once</h3>
                  <ul className={styles.ruleList}>
                    <li>APPROVED → EXECUTING → EXECUTED or FAILED</li>
                    <li>Resend email or HMAC-signed webhook, never duplicated</li>
                    <li>Result and provider id appended to the audit record</li>
                  </ul>
                </div>
                <p className={styles.approvalNote}>
                  The boundary lives in the state machine. A transition that skips approval is refused, not logged and
                  allowed.
                </p>
              </div>
            </div>
            <div className={styles.stateStrip}>
              <p className={styles.stripLabel}>Ticket state machine</p>
              <div className={styles.stateChips}>
                {STATE_CHAIN.map((state, index) => (
                  <Fragment key={state}>
                    <span
                      className={`${styles.stateChip}${state === 'PENDING_APPROVAL' ? ` ${styles.stateChipGate}` : ''}`}
                    >
                      {state}
                    </span>
                    {index < STATE_CHAIN.length - 1 ? (
                      <span className={styles.stateArrow} aria-hidden="true">
                        →
                      </span>
                    ) : null}
                  </Fragment>
                ))}
              </div>
              <p className={styles.stateBranches}>
                REJECTED · ESCALATED from TRIAGED or PENDING_APPROVAL&nbsp;&nbsp;/&nbsp;&nbsp;FAILED from EXECUTING
              </p>
            </div>
          </div>
        </section>

        <section id="capabilities" className={`${styles.section} ${styles.sectionWhite}`} aria-labelledby="capabilities-title">
          <div className={styles.container}>
            <div className={styles.splitHead}>
              <div>
                <p className={styles.kicker}>Capabilities</p>
                <h2 id="capabilities-title" className={styles.h2}>
                  Accountable
                  <br />
                  by construction.
                </h2>
              </div>
              <p className={styles.headLede}>
                Multi-tenant by default, with organization-scoped integrations and a strict state machine at the core.
              </p>
            </div>
            <ul className={styles.capList}>
              {CAPABILITIES.map((capability) => (
                <li key={capability.id} className={styles.capRow}>
                  <span className={styles.capMark} aria-hidden="true" />
                  <h3 className={styles.capTitle}>{capability.title}</h3>
                  <p className={styles.capBody}>{capability.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="use-cases" className={`${styles.section} ${styles.sectionPaper}`} aria-labelledby="usecases-title">
          <div className={styles.container}>
            <div className={styles.splitHead}>
              <div>
                <p className={styles.kicker}>Use cases</p>
                <h2 id="usecases-title" className={styles.h2}>
                  Where the gate
                  <br />
                  belongs.
                </h2>
              </div>
              <p className={styles.headLede}>
                Anywhere a wrong reply or an unwanted action would cost trust, time, or money.
              </p>
            </div>
            <ul className={styles.useCaseGrid}>
              {USE_CASES.map((useCase) => (
                <li key={useCase.id} className={styles.useCaseCard}>
                  <p className={styles.useCaseAudience}>{useCase.audience}</p>
                  <h3 className={styles.useCaseTitle}>{useCase.title}</h3>
                  <dl className={styles.useCaseMeta}>
                    <div>
                      <dt>AI proposes</dt>
                      <dd>{useCase.ai}</dd>
                    </div>
                    <div>
                      <dt>A person approves</dt>
                      <dd>{useCase.human}</dd>
                    </div>
                    <div>
                      <dt>Delivery</dt>
                      <dd>{useCase.delivery}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="pricing" className={`${styles.section} ${styles.sectionWhite}`} aria-labelledby="pricing-title">
          <div className={styles.container}>
            <div className={styles.splitHead}>
              <div>
                <p className={styles.kicker}>Pricing</p>
                <h2 id="pricing-title" className={styles.h2}>
                  Start in the Sandbox.
                  <br />
                  Go live when ready.
                </h2>
              </div>
              <p className={styles.headLede}>
                Every plan keeps the same promise: nothing reaches a customer without a person approving it, and every
                decision is written to the audit trail.
              </p>
            </div>
            <div className={styles.pricingGrid}>
              {PLANS.map((plan) => (
                <article
                  key={plan.id}
                  className={`${styles.plan}${plan.id === 'team' ? ` ${styles.planInverted}` : ''}`}
                  aria-labelledby={`plan-${plan.id}`}
                >
                  <div className={styles.planHead}>
                    <p className={styles.planDescriptor}>{plan.descriptor}</p>
                    {plan.badge ? <span className={styles.planBadge}>{plan.badge}</span> : null}
                  </div>
                  <h3 id={`plan-${plan.id}`} className={styles.planName}>
                    {plan.name}
                  </h3>
                  <p className={styles.planPrice}>
                    <span className={styles.priceValue}>{plan.price}</span>
                    <span className={styles.planCadence}>{plan.cadence}</span>
                  </p>
                  <p className={styles.planSummary}>{plan.summary}</p>
                  <div className={styles.planAction}>
                    {plan.contact ? (
                      <button
                        type="button"
                        onClick={() =>
                          setInquiry({
                            topic: plan.id === 'team' ? 'Team plan access' : 'Enterprise',
                            source: 'pricing',
                          })
                        }
                        className={`${styles.btn} ${plan.id === 'team' ? styles.btnWhite : styles.btnOutlineDark} ${styles.btnBlock}`}
                      >
                        {plan.cta} <Mail size={15} aria-hidden="true" />
                      </button>
                    ) : (
                      <Link href="/workspace" className={`${styles.btn} ${styles.btnOutlineDark} ${styles.btnBlock}`}>
                        {plan.cta} <ArrowRight size={15} aria-hidden="true" />
                      </Link>
                    )}
                  </div>
                  <ul className={styles.planFeatures}>
                    {plan.features.map((feature) => (
                      <li key={feature}>
                        <Check size={15} strokeWidth={2.6} aria-hidden="true" />
                        {feature}
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
            <p className={styles.pricingNote}>
              {PRICING_NOTE}{' '}
              <button
                type="button"
                className={styles.linkButton}
                onClick={() => setInquiry({ topic: 'General question', source: 'pricing' })}
              >
                {SUPPORT_EMAIL}
              </button>
            </p>
          </div>
        </section>

        <section id="get-started" className={styles.ctaSection} aria-labelledby="cta-title">
          <div className={styles.container}>
            <p className={styles.kickerLight}>Start with the Sandbox</p>
            <h2 id="cta-title" className={styles.ctaTitle}>
              Put <span>a person</span> between the AI and the send button.
            </h2>
            <p className={styles.ctaText}>
              Open a workspace, send a request through the public intake portal, and watch it stop at the gate. Billing
              is not enabled during early access.
            </p>
            <div className={styles.ctaActions}>
              <Link href="/workspace" className={`${styles.btn} ${styles.btnWhite} ${styles.btnLarge}`}>
                Open the console <ArrowRight size={16} aria-hidden="true" />
              </Link>
              <Link href="/support/demo" className={`${styles.btn} ${styles.btnOutlineWhite} ${styles.btnLarge}`}>
                Try the intake demo <ArrowUpRight size={16} aria-hidden="true" />
              </Link>
            </div>
            <p className={styles.ctaMail}>
              Prefer to talk first?{' '}
              <button
                type="button"
                className={styles.linkButton}
                onClick={() => setInquiry({ topic: 'General question', source: 'contact' })}
              >
                {SUPPORT_EMAIL}
              </button>
            </p>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <div className={styles.container}>
          <div className={styles.footerGrid}>
            <div className={styles.footerBrand}>
              <Brand />
              <p className={styles.footerTagline}>AI support operations with human-controlled execution.</p>
              <p className={styles.footerNote}>
                Demo data on this page is illustrative. Ticket RSL-8F2A is a sample, not a live request.
              </p>
            </div>
            <nav className={styles.footerCol} aria-label="Product links">
              <p className={styles.footerHeading}>Product</p>
              <Link href="/workspace">Triage console</Link>
              <Link href="/workspace?view=audit">Audit log</Link>
              <Link href="/support/demo">Intake demo</Link>
              <Link href="/integrations">Integrations</Link>
              <Link href="/team">Team</Link>
            </nav>
            <nav className={styles.footerCol} aria-label="Plan links">
              <p className={styles.footerHeading}>Plans</p>
              <a href="#pricing">Sandbox — $0</a>
              <a href="#pricing">Team — $49</a>
              <a href="#pricing">Enterprise — Custom</a>
              <button
                type="button"
                className={styles.linkButton}
                onClick={() => setInquiry({ topic: 'General question', source: 'contact' })}
              >
                {SUPPORT_EMAIL}
              </button>
            </nav>
            <nav className={styles.footerCol} aria-label="Company links">
              <p className={styles.footerHeading}>Company</p>
              <a href="#approval">Approval gate</a>
              <a href="#capabilities">Capabilities</a>
              <a href="#get-started">Get started</a>
              <button
                type="button"
                className={styles.linkButton}
                onClick={() => setInquiry({ topic: 'General question', source: 'contact' })}
              >
                Contact
              </button>
            </nav>
          </div>
          <div className={styles.footerBottom}>
            <span>© 2026 ResolveOps</span>
            <span>Human approval required by default</span>
          </div>
        </div>
      </footer>

      {inquiry ? (
        <InquiryDialog
          key={`${inquiry.topic}:${inquiry.source}`}
          request={inquiry}
          onClose={() => setInquiry(null)}
        />
      ) : null}
    </div>
  )
}

export default function LandingPage({ publishableKey }: { publishableKey?: string }) {
  if (!publishableKey) return <LandingContent authEnabled={false} />
  return (
    <ClerkProvider publishableKey={publishableKey}>
      <LandingContent authEnabled={true} />
    </ClerkProvider>
  )
}
