// ═══════════════════════════════════════════════════════════════════
// API GUARD — language validation and lightweight rate limiting
// ═══════════════════════════════════════════════════════════════════

import { NextRequest } from 'next/server'
import { LANGUAGES } from './constants'

export const SUPPORTED_TRANSLATION_LANGS = LANGUAGES.map(l => l.code) as readonly string[]

export function isSupportedTranslationLang(code: unknown): code is string {
  return typeof code === 'string' && SUPPORTED_TRANSLATION_LANGS.includes(code)
}

export function assertSupportedTranslationLang(code: unknown): string {
  if (!isSupportedTranslationLang(code)) {
    throw new Error(
      `Unsupported language code "${String(code ?? '')}". Supported: ${SUPPORTED_TRANSLATION_LANGS.join(', ')}`
    )
  }
  return code
}

export function getClientIp(request: NextRequest): string {
  const headers = (request as unknown as { headers?: { get?: (name: string) => string | null } }).headers
  const get = headers?.get?.bind(headers)
  if (!get) return 'unknown'
  const forwarded = get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }
  const realIp = get('x-real-ip')?.trim()
  if (realIp) return realIp
  return 'unknown'
}

type Bucket = { count: number; resetAt: number }

const buckets = new Map<string, Bucket>()

export interface RateLimitOptions {
  key: string
  limit: number
  windowMs: number
}

export interface RateLimitResult {
  ok: boolean
  remaining: number
  resetAt: number
}

export function checkRateLimit(options: RateLimitOptions): RateLimitResult {
  const now = Date.now()
  const existing = buckets.get(options.key)
  if (!existing || existing.resetAt <= now) {
    const bucket = { count: 1, resetAt: now + options.windowMs }
    buckets.set(options.key, bucket)
    return { ok: true, remaining: Math.max(0, options.limit - 1), resetAt: bucket.resetAt }
  }

  if (existing.count >= options.limit) {
    return { ok: false, remaining: 0, resetAt: existing.resetAt }
  }

  existing.count += 1
  return { ok: true, remaining: Math.max(0, options.limit - existing.count), resetAt: existing.resetAt }
}

export function rateLimitResponse(resetAt: number) {
  const retryAfter = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))
  return {
    status: 429 as const,
    body: { error: 'Too many requests. Please wait and try again.' },
    headers: { 'Retry-After': String(retryAfter) },
  }
}

/** Test helper: clear in-memory buckets. */
export function _resetRateLimitsForTests(): void {
  buckets.clear()
}
