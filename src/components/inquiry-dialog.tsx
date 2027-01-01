'use client'

import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react'
import { ArrowRight, LoaderCircle, X } from 'lucide-react'
import { RESEND_OWNER_EMAIL } from '@/src/lib/resend-preset'
import {
  INQUIRY_TOPICS,
  type InquiryResponse,
  type InquirySource,
  type InquiryTopic,
} from '@/src/lib/inquiry-types'
import styles from './landing-page.module.css'

export type InquiryRequest = { topic: InquiryTopic; source: InquirySource }

const TITLES: Record<InquiryTopic, string> = {
  'Team plan access': 'Request Team access',
  Enterprise: 'Talk to us about Enterprise',
  'General question': 'Send an inquiry',
}

export default function InquiryDialog({
  request,
  onClose,
}: {
  request: InquiryRequest
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [company, setCompany] = useState('')
  const [topic, setTopic] = useState<InquiryTopic>(request.topic)
  const [message, setMessage] = useState('')
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent'>('idle')
  const [error, setError] = useState('')

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
    nameRef.current?.focus()
  }, [])

  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === event.currentTarget) onClose()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (status === 'sending') return
    setError('')
    setStatus('sending')
    try {
      const response = await fetch('/api/inquiries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, company, topic, message, source: request.source }),
      })
      const payload = (await response.json().catch(() => null)) as (InquiryResponse & { error?: string }) | null
      if (!response.ok || !payload || !('ok' in payload)) {
        throw new Error(payload?.error ?? 'Could not send your message. Please try again.')
      }
      setStatus('sent')
    } catch (err) {
      setStatus('idle')
      setError(err instanceof Error ? err.message : 'Could not send your message. Please try again.')
    }
  }

  const sending = status === 'sending'

  return (
    <dialog
      ref={dialogRef}
      className={styles.inquiryDialog}
      aria-labelledby="inquiry-title"
      aria-describedby="inquiry-desc"
      onClick={handleBackdropClick}
      onClose={onClose}
    >
      <div className={styles.inquiryPanel}>
        <div className={styles.inquiryHead}>
          <div>
            <p className={styles.kicker}>Early access</p>
            <h2 id="inquiry-title" className={styles.inquiryTitle}>
              {TITLES[request.topic]}
            </h2>
          </div>
          <button type="button" className={styles.inquiryClose} onClick={onClose} aria-label="Close inquiry form">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <p id="inquiry-desc" className={styles.inquiryLede}>
          Goes straight to the ResolveOps founder. We reply from {RESEND_OWNER_EMAIL}.
        </p>

        {status === 'sent' ? (
          <div className={styles.inquirySuccess} role="status">
            <p className={styles.inquirySuccessTitle}>Thanks — your inquiry is on its way.</p>
            <p className={styles.inquiryLede}>
              Expect a reply to <strong>{email}</strong> from {RESEND_OWNER_EMAIL}.
            </p>
            <button type="button" className={`${styles.btn} ${styles.btnInk} ${styles.btnBlock}`} onClick={onClose}>
              Close
            </button>
          </div>
        ) : (
          <form className={styles.inquiryForm} onSubmit={submit}>
            <div className={styles.inquiryRow}>
              <div className={styles.inquiryField}>
                <label htmlFor="inquiry-name" className={styles.inquiryLabel}>
                  Name
                </label>
                <input
                  ref={nameRef}
                  id="inquiry-name"
                  name="name"
                  type="text"
                  required
                  maxLength={120}
                  autoComplete="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  disabled={sending}
                  className={styles.inquiryInput}
                />
              </div>
              <div className={styles.inquiryField}>
                <label htmlFor="inquiry-email" className={styles.inquiryLabel}>
                  Work email
                </label>
                <input
                  id="inquiry-email"
                  name="email"
                  type="email"
                  required
                  maxLength={254}
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  disabled={sending}
                  className={styles.inquiryInput}
                />
              </div>
            </div>
            <div className={styles.inquiryRow}>
              <div className={styles.inquiryField}>
                <label htmlFor="inquiry-company" className={styles.inquiryLabel}>
                  Company <span>optional</span>
                </label>
                <input
                  id="inquiry-company"
                  name="company"
                  type="text"
                  maxLength={160}
                  autoComplete="organization"
                  value={company}
                  onChange={(event) => setCompany(event.target.value)}
                  disabled={sending}
                  className={styles.inquiryInput}
                />
              </div>
              <div className={styles.inquiryField}>
                <label htmlFor="inquiry-topic" className={styles.inquiryLabel}>
                  Topic
                </label>
                <select
                  id="inquiry-topic"
                  name="topic"
                  value={topic}
                  onChange={(event) => setTopic(event.target.value as InquiryTopic)}
                  disabled={sending}
                  className={styles.inquirySelect}
                >
                  {INQUIRY_TOPICS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className={styles.inquiryField}>
              <label htmlFor="inquiry-message" className={styles.inquiryLabel}>
                Message
              </label>
              <textarea
                id="inquiry-message"
                name="message"
                required
                minLength={10}
                maxLength={5000}
                rows={5}
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                disabled={sending}
                placeholder="What are you trying to solve, and roughly how many operators would be involved?"
                className={styles.inquiryTextarea}
              />
            </div>
            {error ? (
              <p role="alert" className={styles.inquiryError}>
                {error}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={sending}
              className={`${styles.btn} ${styles.btnInk} ${styles.btnBlock}`}
            >
              {sending ? (
                <LoaderCircle size={16} className={styles.spin} aria-hidden="true" />
              ) : (
                <ArrowRight size={16} aria-hidden="true" />
              )}
              {sending ? 'Sending…' : 'Send inquiry'}
            </button>
          </form>
        )}

        <p className={styles.inquiryFootnote}>
          Prefer your own inbox? Write to <a href={`mailto:${RESEND_OWNER_EMAIL}`}>{RESEND_OWNER_EMAIL}</a>.
        </p>
      </div>
    </dialog>
  )
}
