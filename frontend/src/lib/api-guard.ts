// ═══════════════════════════════════════════════════════════════════
// API GUARD — language validation and lightweight rate limiting
//
// Rate limiting is an in-memory, best-effort guard for a single server
// instance/process. Cross-instance shared rate limiting is intentionally
// deferred (no Redis/KV/Postgres shared limiter in this phase).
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

function readHeader(request: NextRequest, name: string): string | null {
  const headers = (request as unknown as { headers?: { get?: (name: string) => string | null } }).headers
  const get = headers?.get?.bind(headers)
  if (!get) return null
  const value = get(name)
  return typeof value === 'string' ? value : null
}

function normalizeIp(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  let ip = value.trim()
  if (!ip) return null
  // x-forwarded-for may contain "client, proxy1, proxy2"
  if (ip.includes(',')) ip = ip.split(',').map(s => s.trim()).filter(Boolean).at(-1) || ''
  // Strip IPv6 bracket/port forms conservatively.
  if (ip.startsWith('[')) {
    const end = ip.indexOf(']')
    ip = end > -1 ? ip.slice(1, end) : ip
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(ip)) {
    ip = ip.slice(0, ip.lastIndexOf(':'))
  }
  // Basic sanity: reject obviously invalid header values.
  if (!/^[a-fA-F0-9.:]+$/.test(ip)) return null
  return ip || null
}

/**
 * Resolve the client IP from trusted platform headers.
 *
 * On Vercel, `x-real-ip` is set by the platform edge. We prefer it over
 * `x-forwarded-for`, whose left-most value is client-controlled and
 * spoofable. When only XFF is present, use the right-most value (closest
 * proxy hop) rather than the left-most.
 */
export function getClientIp(request: NextRequest): string | null {
  const realIp = normalizeIp(readHeader(request, 'x-real-ip'))
  if (realIp) return realIp

  const vercelForwarded = normalizeIp(readHeader(request, 'x-vercel-forwarded-for'))
  if (vercelForwarded) return vercelForwarded

  const forwarded = normalizeIp(readHeader(request, 'x-forwarded-for'))
  if (forwarded) return forwarded

  return null
}

type Bucket = { count: number; resetAt: number }

const buckets = new Map<string, Bucket>()
const MAX_BUCKETS = 5000

export interface RateLimitOptions {
  key: string
  limit: number
  windowMs: number
}

export interface RateLimitResult {
  ok: boolean
  remaining: number
  resetAt: number
  /** True when rate limiting was skipped because client identity is unavailable. */
  skipped?: boolean
}

function pruneBuckets(now: number): void {
  if (buckets.size === 0) return
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key)
  }
  if (buckets.size <= MAX_BUCKETS) return
  // Emergency cap: drop oldest insertion-order entries.
  const overflow = buckets.size - MAX_BUCKETS
  let removed = 0
  for (const key of buckets.keys()) {
    buckets.delete(key)
    removed++
    if (removed >= overflow) break
  }
}

export function checkRateLimit(options: RateLimitOptions): RateLimitResult {
  const now = Date.now()
  pruneBuckets(now)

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

export function checkRequestRateLimit(
  request: NextRequest,
  options: Omit<RateLimitOptions, 'key'> & { scope: string },
): RateLimitResult {
  const ip = getClientIp(request)
  if (!ip) {
    // Do not collapse unknown clients into one shared bucket (accidental DoS).
    // Fail open for this request; platform/network controls still apply.
    return { ok: true, remaining: options.limit, resetAt: Date.now() + options.windowMs, skipped: true }
  }
  return checkRateLimit({ key: `${options.scope}:${ip}`, limit: options.limit, windowMs: options.windowMs })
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
