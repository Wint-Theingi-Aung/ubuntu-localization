/** @jest-environment node */

import { _resetRateLimitsForTests } from '../src/lib/api-guard'

const mockGeneratePoContent = jest.fn((..._args: unknown[]) => 'msgid ""\nmsgstr ""\n')
jest.mock('../src/lib/po-parser', () => ({
  ...jest.requireActual('../src/lib/po-parser'),
  generatePoContent: (...args: unknown[]) => mockGeneratePoContent(...args),
}))

function makeJsonRequest(body: unknown, headers?: Record<string, string>) {
  return {
    json: async () => body,
    headers: { get: (name: string) => headers?.[name.toLowerCase()] ?? null },
  } as never
}

describe('POST /api/export validation', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    _resetRateLimitsForTests()
  })

  it('rejects unsupported export language codes', async () => {
    const { POST } = await import('../src/app/api/export/route')
    const response = await POST(makeJsonRequest({
      confirmed: true,
      language_code: 'en',
      entries: [{ index: 0, msgid: 'Hi', msgstr: 'ဟိုင်', status: 'confirmed' }],
    }))
    expect(response.status).toBe(400)
    const body = await response.json()
    expect(body.error).toContain('Unsupported language code')
  })

  it('rate limits export requests', async () => {
    const { POST } = await import('../src/app/api/export/route')
    const req = (ip: string) => makeJsonRequest({
      confirmed: true,
      language_code: 'my',
      entries: [{ index: 0, msgid: 'Hi', msgstr: 'ဟိုင်', status: 'confirmed' }],
    }, { 'x-forwarded-for': ip })

    let lastStatus = 200
    for (let i = 0; i < 31; i++) {
      const res = await POST(req('9.9.9.9'))
      lastStatus = res.status
    }
    expect(lastStatus).toBe(429)
  })
})
