import {
  checkRateLimit,
  checkRequestRateLimit,
  getClientIp,
  isSupportedTranslationLang,
  _resetRateLimitsForTests,
} from '../src/lib/api-guard'

describe('api-guard language validation', () => {
  it('accepts only the four supported translation languages', () => {
    expect(isSupportedTranslationLang('my')).toBe(true)
    expect(isSupportedTranslationLang('shn')).toBe(true)
    expect(isSupportedTranslationLang('mnw')).toBe(true)
    expect(isSupportedTranslationLang('ksw')).toBe(true)
  })

  it('rejects unsupported or missing language codes', () => {
    expect(isSupportedTranslationLang('en')).toBe(false)
    expect(isSupportedTranslationLang('fr')).toBe(false)
    expect(isSupportedTranslationLang('')).toBe(false)
    expect(isSupportedTranslationLang(undefined)).toBe(false)
    expect(isSupportedTranslationLang(null)).toBe(false)
  })
})

describe('api-guard rate limiting', () => {
  beforeEach(() => {
    _resetRateLimitsForTests()
  })

  it('allows requests up to the limit then blocks', () => {
    const opts = { key: 'test:ip', limit: 2, windowMs: 60_000 }
    expect(checkRateLimit(opts).ok).toBe(true)
    expect(checkRateLimit(opts).ok).toBe(true)
    const blocked = checkRateLimit(opts)
    expect(blocked.ok).toBe(false)
    expect(blocked.remaining).toBe(0)
  })

  it('tracks keys independently', () => {
    const a = { key: 'a', limit: 1, windowMs: 60_000 }
    const b = { key: 'b', limit: 1, windowMs: 60_000 }
    expect(checkRateLimit(a).ok).toBe(true)
    expect(checkRateLimit(b).ok).toBe(true)
    expect(checkRateLimit(a).ok).toBe(false)
    expect(checkRateLimit(b).ok).toBe(false)
  })

  it('prunes expired buckets so old keys do not accumulate', () => {
    const now = Date.now()
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now)
    try {
      expect(checkRateLimit({ key: 'old', limit: 1, windowMs: 10 }).ok).toBe(true)
      nowSpy.mockReturnValue(now + 11)
      // New key triggers pruning; old window is expired.
      expect(checkRateLimit({ key: 'new', limit: 1, windowMs: 10 }).ok).toBe(true)
      // Old key should have been pruned and thus be allowed again in a fresh window.
      expect(checkRateLimit({ key: 'old', limit: 1, windowMs: 10 }).ok).toBe(true)
    } finally {
      nowSpy.mockRestore()
    }
  })
})

describe('getClientIp', () => {
  it('returns null when headers are unavailable', () => {
    expect(getClientIp({} as never)).toBeNull()
  })

  it('prefers trusted x-real-ip over x-forwarded-for', () => {
    const req = {
      headers: {
        get: (name: string) => {
          if (name === 'x-real-ip') return '203.0.113.9'
          if (name === 'x-forwarded-for') return '198.51.100.1, 203.0.113.9'
          return null
        },
      },
    }
    expect(getClientIp(req as never)).toBe('203.0.113.9')
  })

  it('uses right-most x-forwarded-for value (closest proxy hop), not spoofed left-most', () => {
    const req = {
      headers: {
        get: (name: string) => (name === 'x-forwarded-for' ? '198.51.100.99, 203.0.113.10' : null),
      },
    }
    expect(getClientIp(req as never)).toBe('203.0.113.10')
  })

  it('returns null for invalid IP header values', () => {
    const req = { headers: { get: (name: string) => (name === 'x-forwarded-for' ? 'not-an-ip' : null) } }
    expect(getClientIp(req as never)).toBeNull()
  })
})

describe('checkRequestRateLimit', () => {
  beforeEach(() => {
    _resetRateLimitsForTests()
  })

  it('fails open (no shared bucket) when client IP is missing', () => {
    const req = { headers: { get: () => null } } as never
    const a = checkRequestRateLimit(req, { scope: 'translate', limit: 1, windowMs: 60_000 })
    const b = checkRequestRateLimit(req, { scope: 'translate', limit: 1, windowMs: 60_000 })
    expect(a.ok).toBe(true)
    expect(a.skipped).toBe(true)
    expect(b.ok).toBe(true)
    expect(b.skipped).toBe(true)
  })
})
