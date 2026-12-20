import { checkRateLimit, getClientIp, isSupportedTranslationLang, _resetRateLimitsForTests } from '../src/lib/api-guard'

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
})

describe('getClientIp', () => {
  it('returns unknown when headers are unavailable', () => {
    expect(getClientIp({} as never)).toBe('unknown')
  })

  it('reads the first x-forwarded-for value', () => {
    const req = { headers: { get: (name: string) => name === 'x-forwarded-for' ? '1.2.3.4, 5.6.7.8' : null } }
    expect(getClientIp(req as never)).toBe('1.2.3.4')
  })
})
