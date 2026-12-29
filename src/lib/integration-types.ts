import type { MemberRole, WorkspaceOrganization } from './workspace-types'

export const INTEGRATION_PROVIDERS = ['resend', 'webhook'] as const
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number]

export type IntegrationStatus = 'not_configured' | 'configured' | 'active' | 'failed'

export type IntegrationConfig = {
  fromEmail?: string
  fromName?: string
  url?: string
  timeoutSeconds?: number
}

// Safe client-facing shape. Secrets are represented only by labels and booleans.
export type IntegrationView = {
  provider: IntegrationProvider
  enabled: boolean
  configured: boolean
  hasStoredSecret: boolean
  secretSource: 'organization' | 'environment' | 'none'
  config: IntegrationConfig
  lastStatus: IntegrationStatus
  lastMessage: string
  lastCheckedAt: string | null
  updatedAt: string | null
}

export type ActiveExecutorSummary = {
  mode: 'dry_run' | 'resend' | 'webhook'
  provider: 'resend' | 'webhook' | null
  detail: string
}

export type IntegrationEnvStatus = {
  resendApiKeyConfigured: boolean
  resendFromConfigured: boolean
  webhookEnvConfigured: boolean
  encryptionConfigured: boolean
}

export type IntegrationsResponse = {
  organization: WorkspaceOrganization
  role: MemberRole
  canManage: boolean
  activeExecutor: ActiveExecutorSummary
  env: IntegrationEnvStatus
  integrations: IntegrationView[]
}

export type IntegrationTestResponse = {
  ok: boolean
  status: IntegrationStatus
  message: string
  integration: IntegrationView
}
