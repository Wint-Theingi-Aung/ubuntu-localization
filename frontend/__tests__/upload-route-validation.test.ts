/** @jest-environment node */

import { _resetRateLimitsForTests } from '../src/lib/api-guard'

function makeUploadRequest(fields: Record<string, unknown>, headers?: Record<string, string>) {
  return {
    headers: { get: (name: string) => headers?.[name.toLowerCase()] ?? null },
    formData: async () => ({
      get: (key: string) => (Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : null),
    }),
  } as never
}

describe('POST /api/upload validation', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    _resetRateLimitsForTests()
  })

  it('rejects unsupported target language', async () => {
    const { POST } = await import('../src/app/api/upload/route')
    const fakeFile = { name: 'test.po', size: 10, text: async () => 'msgid "Hi"\nmsgstr ""\n' }
    const res = await POST(makeUploadRequest({ file: fakeFile, target_lang: 'en' }))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toContain('Unsupported language code')
  })
})
