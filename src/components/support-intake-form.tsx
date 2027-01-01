'use client'

import { useState } from 'react'
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  Clock3,
  Copy,
  LoaderCircle,
  MessageSquareText,
  ShieldCheck,
} from 'lucide-react'

const categories = ['Billing', 'Account', 'Access', 'Technical', 'Refund', 'Other'] as const

type IntakeResponse = {
  reference: string
  status: 'TRIAGED' | 'NEW'
  category: string
  triage: {
    status: 'triaged' | 'unavailable'
    provider: string
    message: string
  }
}

const emptyForm = { name: '', email: '', category: '', subject: '', description: '' }

export default function SupportIntakeForm({
  slug,
  organizationName,
}: {
  slug: string
  organizationName: string
}) {
  const [form, setForm] = useState(emptyForm)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<IntakeResponse | null>(null)
  const [copied, setCopied] = useState(false)

  function updateField(field: keyof typeof emptyForm, value: string) {
    setForm((current) => ({ ...current, [field]: value }))
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    setError('')
    setSubmitting(true)
    try {
      const response = await fetch(`/api/support/${encodeURIComponent(slug)}/intake`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = (await response.json().catch(() => null)) as (IntakeResponse & { error?: string }) | null
      if (!response.ok) throw new Error(data?.error ?? 'Your request could not be submitted. Please try again.')
      setResult(data as IntakeResponse)
      setForm(emptyForm)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your request could not be submitted. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  async function copyReference() {
    if (!result) return
    try {
      await navigator.clipboard?.writeText(result.reference)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }

  return (
    <main className="min-h-screen bg-background text-foreground">
      <header className="flex h-[62px] items-center justify-between border-b border-border bg-card px-4 sm:px-7">
        <span className="flex items-center gap-2.5">
          <span className="grid size-8 place-items-center rounded-lg bg-foreground text-background">
            <Activity size={18} strokeWidth={2.4} />
          </span>
          <span className="text-lg font-bold tracking-tight">
            resolve<span className="font-normal text-muted-foreground">ops</span>
          </span>
        </span>
        <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
          Customer support
        </span>
      </header>

      <div className="mx-auto grid max-w-5xl gap-8 px-4 py-9 sm:px-7 sm:py-12 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] md:items-start">
        <section className="max-w-md space-y-4">
          <p className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-primary">
            {organizationName} support
          </p>
          <h1 className="text-balance text-3xl font-semibold leading-tight tracking-tight">
            How can we help today?
          </h1>
          <p className="text-pretty text-sm leading-relaxed text-muted-foreground">
            Share the details of your issue and our support team will follow up by email. Every request gets a reference
            ID you can save for follow-ups.
          </p>
          <ol className="space-y-3 pt-2">
            <li className="flex gap-3">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted font-mono text-[11px] font-bold text-foreground">
                1
              </span>
              <div>
                <p className="text-sm font-medium">Submit your request</p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  You will receive a reference ID immediately after submitting.
                </p>
              </div>
            </li>
            <li className="flex gap-3">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted font-mono text-[11px] font-bold text-foreground">
                2
              </span>
              <div>
                <p className="flex items-center gap-1.5 text-sm font-medium">
                  Automated triage <Bot size={14} className="text-primary" />
                </p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  The request is categorised and a draft resolution is prepared for review.
                </p>
              </div>
            </li>
            <li className="flex gap-3">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted font-mono text-[11px] font-bold text-foreground">
                3
              </span>
              <div>
                <p className="flex items-center gap-1.5 text-sm font-medium">
                  Human review <ShieldCheck size={14} className="text-primary" />
                </p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  A support operator approves any account change before it is executed.
                </p>
              </div>
            </li>
          </ol>
        </section>

        <section aria-live="polite" className="rounded-xl border border-border bg-card p-5 sm:p-6">
          {result ? (
            <div>
              <span className="mb-4 grid size-10 place-items-center rounded-xl bg-muted text-primary">
                <CheckCircle2 size={20} />
              </span>
              <h2 className="text-balance text-xl font-semibold tracking-tight">Request received</h2>
              <p className="mt-1.5 text-pretty text-sm leading-relaxed text-muted-foreground">
                Thanks for reaching out. Keep this reference ID for any follow-up about your request.
              </p>

              <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-dashed border-border bg-background px-4 py-3">
                <div>
                  <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                    Reference ID
                  </p>
                  <p className="mt-0.5 font-mono text-lg font-semibold tracking-tight">{result.reference}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void copyReference()}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs font-semibold hover:bg-muted"
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>

              <dl className="mt-4 space-y-2.5 text-sm">
                <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-background px-3.5 py-2.5">
                  <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Bot size={13} /> AI triage
                  </dt>
                  <dd>
                    {result.triage.status === 'triaged' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                        <Check size={11} /> Completed · {result.category}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-foreground">
                        <Clock3 size={11} /> Queued for manual review
                      </span>
                    )}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-background px-3.5 py-2.5">
                  <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <MessageSquareText size={13} /> Next step
                  </dt>
                  <dd className="text-right text-xs font-medium">We will follow up by email</dd>
                </div>
              </dl>

              {result.triage.status === 'unavailable' && (
                <p className="mt-4 rounded-lg border border-border bg-background px-3.5 py-2.5 text-pretty text-xs leading-relaxed text-muted-foreground">
                  <strong className="font-semibold text-foreground">Automated triage is temporarily unavailable.</strong>{' '}
                  Your request was still saved and is queued for manual review by our team. Your reference ID tracks it.
                </p>
              )}

              <button
                type="button"
                onClick={() => {
                  setResult(null)
                  setCopied(false)
                }}
                className="mt-5 inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-border bg-background px-4 text-sm font-semibold transition hover:bg-muted"
              >
                Submit another request
              </button>
            </div>
          ) : (
            <>
              <h2 className="text-lg font-semibold tracking-tight">Submit a support request</h2>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                All fields are required. We only use these details to respond to your request.
              </p>

              <form onSubmit={submit} className="mt-5 space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor="support-name" className="text-xs font-semibold">
                      Full name
                    </label>
                    <input
                      id="support-name"
                      required
                      maxLength={120}
                      autoComplete="name"
                      value={form.name}
                      onChange={(event) => updateField('name', event.target.value)}
                      placeholder="Jordan Lee"
                      className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="support-email" className="text-xs font-semibold">
                      Email address
                    </label>
                    <input
                      id="support-email"
                      type="email"
                      required
                      maxLength={254}
                      autoComplete="email"
                      value={form.email}
                      onChange={(event) => updateField('email', event.target.value)}
                      placeholder="you@company.com"
                      className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary"
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-[minmax(0,170px)_minmax(0,1fr)]">
                  <div className="space-y-1.5">
                    <label htmlFor="support-category" className="text-xs font-semibold">
                      Category
                    </label>
                    <select
                      id="support-category"
                      required
                      value={form.category}
                      onChange={(event) => updateField('category', event.target.value)}
                      className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary"
                    >
                      <option value="" disabled>
                        Select a category
                      </option>
                      {categories.map((category) => (
                        <option key={category} value={category}>
                          {category}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="support-subject" className="text-xs font-semibold">
                      Subject
                    </label>
                    <input
                      id="support-subject"
                      required
                      maxLength={200}
                      value={form.subject}
                      onChange={(event) => updateField('subject', event.target.value)}
                      placeholder="Brief summary of the issue"
                      className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="support-description" className="text-xs font-semibold">
                      Description
                    </label>
                    <span className="text-[11px] text-muted-foreground">{form.description.length} / 5000</span>
                  </div>
                  <textarea
                    id="support-description"
                    required
                    minLength={10}
                    maxLength={5000}
                    rows={7}
                    value={form.description}
                    onChange={(event) => updateField('description', event.target.value)}
                    placeholder="What happened, what you expected, and anything we should know to help quickly."
                    className="w-full resize-y rounded-lg border border-input bg-background px-3 py-2.5 text-sm leading-relaxed outline-none focus-visible:border-primary"
                  />
                </div>

                {error && (
                  <p role="alert" className="form-error flex items-start gap-2">
                    <AlertCircle size={15} className="mt-0.5 shrink-0" />
                    <span>{error}</span>
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-ink inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold"
                >
                  {submitting ? (
                    <LoaderCircle className="animate-spin" size={16} />
                  ) : (
                    <ArrowRight size={16} />
                  )}
                  {submitting ? 'Submitting request...' : 'Submit request'}
                </button>
              </form>
            </>
          )}
        </section>
      </div>
    </main>
  )
}
