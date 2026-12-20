/**
 * POST /api/translate reporting contract.
 *
 * The batch call returns one slot per requested string plus a reason for every
 * slot that could not be filled. The route must pass the usable translations
 * through, name the strings that failed and why, and never report a batch as
 * fully translated when part of it came back unusable.
 */

const mockInitDB = jest.fn()
const mockGetGlossary = jest.fn()
const mockTranslateBatch = jest.fn()
const mockResetRateLimits = jest.fn()

jest.mock('../src/lib/api-guard', () => {
  const actual = jest.requireActual('../src/lib/api-guard')
  return {
    ...actual,
    _resetRateLimitsForTests: (...args: unknown[]) => mockResetRateLimits(...args),
  }
})

jest.mock('../src/lib/db', () => ({
  initDB: (...args: unknown[]) => mockInitDB(...args),
  getGlossaryForTranslation: (...args: unknown[]) => mockGetGlossary(...args),
}))

jest.mock('../src/lib/translate', () => ({
  ...jest.requireActual('../src/lib/translate'),
  translateBatch: (...args: unknown[]) => mockTranslateBatch(...args),
}))

type Route = typeof import('../src/app/api/translate/route')

let POST: Route['POST']

const ENTRIES = [
  { index: 0, msgid: 'Permission denied' },
  { index: 1, msgid: 'invalid combination of options' },
  { index: 2, msgid: "new group '%s' created with GID %d" },
]

async function call(body: unknown) {
  const request = { json: async () => body } as never
  const response = await POST(request)
  return { status: response.status, body: await response.json() }
}

beforeAll(async () => {
  ;({ POST } = await import('../src/app/api/translate/route'))
})

beforeEach(() => {
  jest.clearAllMocks()
  mockInitDB.mockResolvedValue(undefined)
  mockGetGlossary.mockResolvedValue([])
  // Keep the real rate-limit state clean between tests.
  const actual = jest.requireActual('../src/lib/api-guard')
  actual._resetRateLimitsForTests()
  mockResetRateLimits.mockImplementation(() => actual._resetRateLimitsForTests())
})

describe('POST /api/translate', () => {
  it('rejects an empty batch', async () => {
    const { status, body } = await call({ entries: [], target_lang: 'my' })
    expect(status).toBe(400)
    expect(body.error).toContain('No entries provided')
    expect(mockTranslateBatch).not.toHaveBeenCalled()
  })

  it('passes the selected target language through to the batch call', async () => {
    mockTranslateBatch.mockResolvedValue({ slots: ['တစ်ခု', 'နှစ်ခု', 'သုံးခု'], failures: [] })

    await call({ entries: ENTRIES, target_lang: 'ksw' })

    expect(mockTranslateBatch).toHaveBeenCalledWith(
      ENTRIES.map(e => e.msgid),
      "S'gaw Karen",
      'ksw',
      [],
    )
  })

  it('returns every usable translation with its QA result', async () => {
    mockTranslateBatch.mockResolvedValue({
      slots: ['ခွင့်ပြုချက်', 'ရွေးချယ်စရာ', "အုပ်စု '%s' ကို GID %d ဖြင့် ဖန်တီးပြီး"],
      failures: [],
    })

    const { status, body } = await call({ entries: ENTRIES, target_lang: 'my' })

    expect(status).toBe(200)
    expect(body.translations).toHaveLength(3)
    expect(body.translations.map((t: { index: number }) => t.index)).toEqual([0, 1, 2])
    expect(body.summary).toMatchObject({ total: 3, untranslated: 0 })
    expect(body.failed_indexes).toEqual([])
    expect(body.failures).toEqual([])
  })

  it('reports the strings that failed, with a reason, alongside the ones that worked', async () => {
    mockTranslateBatch.mockResolvedValue({
      slots: ['ခွင့်ပြုချက်', null, null],
      failures: [
        { index: 1, reason: 'the model returned an empty translation', kind: 'untranslated' },
        {
          index: 2,
          reason: 'the model returned the English source text instead of a Burmese translation',
          kind: 'untranslated',
        },
      ],
    })

    const { status, body } = await call({ entries: ENTRIES, target_lang: 'my' })

    expect(status).toBe(200)
    // The answered string is kept; the two that were not are named, not hidden.
    expect(body.translations).toHaveLength(1)
    expect(body.translations[0].msgid).toBe('Permission denied')
    expect(body.failed_indexes).toEqual([1, 2])
    expect(body.failures).toHaveLength(2)
    expect(body.failures[0]).toMatchObject({ index: 1, kind: 'untranslated' })
    expect(body.failures[1].reason).toContain('English source text')
    expect(body.summary.untranslated).toBe(2)
  })

  it('answers 429 when the whole batch was refused for demand', async () => {
    mockTranslateBatch.mockResolvedValue({
      slots: [null, null, null],
      failures: [0, 1, 2].map(index => ({
        index,
        reason: 'Rate limit reached. Please wait a moment and try again.',
        kind: 'rate_limit',
      })),
    })

    const { status, body } = await call({ entries: ENTRIES, target_lang: 'my' })

    expect(status).toBe(429)
    expect(body.error).toContain('Rate limit')
    expect(body.failures).toHaveLength(3)
  })

  it('answers 502 when nothing usable came back', async () => {
    mockTranslateBatch.mockResolvedValue({
      slots: [null, null, null],
      failures: [0, 1, 2].map(index => ({
        index,
        reason: 'the model returned an empty translation',
        kind: 'untranslated',
      })),
    })

    const { status, body } = await call({ entries: ENTRIES, target_lang: 'my' })

    expect(status).toBe(502)
    expect(body.failures).toHaveLength(3)
  })

  it('rate limits excessive translate requests', async () => {
    mockTranslateBatch.mockResolvedValue({ slots: ['ok', 'ok', 'ok'], failures: [] })

    let lastStatus = 200
    for (let i = 0; i < 31; i++) {
      const request = {
        json: async () => ({ entries: ENTRIES, target_lang: 'my' }),
        headers: { get: (name: string) => (name === 'x-real-ip' ? '203.0.113.77' : null) },
      } as never
      const response = await POST(request)
      lastStatus = response.status
    }

    expect(lastStatus).toBe(429)
  })

  it('rejects unsupported target languages', async () => {
    const { status, body } = await call({ entries: ENTRIES, target_lang: 'en' })

    expect(status).toBe(400)
    expect(body.error).toContain('Unsupported language code')
    expect(mockTranslateBatch).not.toHaveBeenCalled()
  })

  it('surfaces a missing API key instead of reporting a silent failure', async () => {
    mockTranslateBatch.mockRejectedValue(
      new Error('Google API key not configured. Set GOOGLE_API_KEY in environment.'),
    )

    const { status, body } = await call({ entries: ENTRIES, target_lang: 'my' })

    expect(status).toBe(500)
    expect(body.error).toContain('Google API key not configured')
  })
})

export {}
