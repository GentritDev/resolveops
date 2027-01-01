export const INQUIRY_TOPICS = ['Team plan access', 'Enterprise', 'General question'] as const
export type InquiryTopic = (typeof INQUIRY_TOPICS)[number]

export const INQUIRY_SOURCES = ['hero', 'pricing', 'contact'] as const
export type InquirySource = (typeof INQUIRY_SOURCES)[number]

export type InquiryResponse = { ok: true } | { error: string }
