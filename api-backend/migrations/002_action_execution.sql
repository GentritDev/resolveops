ALTER TABLE public.approval_decisions
  ADD COLUMN IF NOT EXISTS execution_status TEXT NOT NULL DEFAULT 'not_requested',
  ADD COLUMN IF NOT EXISTS execution_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS execution_updated_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.approval_decisions'::regclass
      AND conname = 'approval_decisions_execution_status_check'
  ) THEN
    ALTER TABLE public.approval_decisions
      ADD CONSTRAINT approval_decisions_execution_status_check
      CHECK (execution_status IN ('not_requested', 'dispatched', 'succeeded', 'failed'));
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS approval_decisions_execution_status_idx
  ON public.approval_decisions (execution_status, execution_updated_at)
  WHERE decision = 'approve';
