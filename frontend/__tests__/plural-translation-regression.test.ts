/** @jest-environment node */

/**
 * Targeted regression tests for plural translation completeness.
 *
 * Covers the full flow: Gemini response → translatePluralEntry retries →
 * /api/translate response → validateBatchResponse → applyDraftTranslations.
 * An incomplete plural response must never be applied as a completed draft.
 */

import { _resetRateLimitsForTests } from '../src/lib/api-guard'
import { translatePluralEntry, validateBatchResponse, verifyPluralTranslation } from '../src/lib/translate'
import { applyDraftTranslations, buildSessionEntries, entryHasCompleteTranslation, type TranslationEntry } from '../src/lib/session'

const API_KEY = 'test-key'
const previousKey = process.env.GOOGLE_API_KEY
const noSleep = async () => {}

const MY = {
  singular: 'There is %i additional version. Please use the \'-a\' switch to see it',
  plural: 'There are %i additional versions. Please use the \'-a\' switch to see them.',
  form0: "%i ဗားရှင်းပိုရှိပါတယ်။ '-a' ကိုသုံးပြီး ကြည့်ပါ။",
  form1: "%i ဗားရှင်းပိုများရှိပါတယ်။ '-a' ကိုသုံးပြီး ကြည့်ပါ။",
}
const DISAPPEARED = {
  singular: 'The following package disappeared from your system as all files have been overwritten by other packages:',
  plural: 'The following packages disappeared from your system as all files have been overwritten by other packages:',
  form0: 'အောက်ပါ package သည် ဖိုင်အားလုံးကို အခြား package များက ရေးသားထားသောကြောင့် စနစ်မှ ပျောက်ဆုံးသွားပါသည်:',
  form1: 'အောက်ပါ package များသည် ဖိုင်အားလုံးကို အခြား package များက ရေးသားထားသောကြောင့် စနစ်မှ ပျောက်ဆုံးသွားပါသည်:',
}

function geminiResponse(forms: unknown[] | Record<string, unknown>): Response {
  const text = JSON.stringify(forms)
  return new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

function fetchSequence(responses: Array<Response | (() => Response)>): typeof fetch {
  let call = 0
  return jest.fn(async () => {
    const next = responses[call++]
    if (next === undefined) throw new Error('Unexpected extra Gemini call')
    return typeof next === 'function' ? next() : next
  }) as unknown as typeof fetch
}

function pluralEntry(overrides: Partial<TranslationEntry> = {}): TranslationEntry {
  return {
    index: 0,
    msgid: MY.singular,
    msgid_plural: MY.plural,
    msgstr: '',
    msgstr_plural: ['', ''],
    flags: [],
    occurrences: [],
    status: 'pending',
    ...overrides,
  }
}

const pluralReq = {
  index: 0,
  msgid: MY.singular,
  msgid_plural: MY.plural,
  nplurals: 2,
}

beforeAll(() => {
  process.env.GOOGLE_API_KEY = API_KEY
})

afterAll(() => {
  if (previousKey === undefined) delete process.env.GOOGLE_API_KEY
  else process.env.GOOGLE_API_KEY = previousKey
})

beforeEach(() => {
  _resetRateLimitsForTests()
})

describe('translatePluralEntry — retries and completeness', () => {
  it('returns both plural forms when Gemini answers completely', async () => {
    const fetchImpl = fetchSequence([geminiResponse({ forms: [MY.form0, MY.form1] })])
    const result = await translatePluralEntry(pluralReq, 'Burmese', 'my', [], { fetchImpl, sleep: noSleep })
    expect(result.forms).toEqual([MY.form0, MY.form1])
    expect(result.reason).toBeUndefined()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('retries and succeeds when one plural form is missing, then supplied', async () => {
    const fetchImpl = fetchSequence([
      geminiResponse({ forms: [MY.form0] }),
      geminiResponse({ forms: [MY.form0, MY.form1] }),
    ])
    const result = await translatePluralEntry(pluralReq, 'Burmese', 'my', [], { fetchImpl, sleep: noSleep })
    expect(result.forms).toEqual([MY.form0, MY.form1])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const retryBody = JSON.parse(String((fetchImpl as jest.Mock).mock.calls[1][1].body))
    expect(retryBody.contents[0].parts[0].text).toContain('1 plural form(s); expected 2')
  })

  it('retries and succeeds when one plural form is empty whitespace', async () => {
    const fetchImpl = fetchSequence([
      geminiResponse({ forms: [MY.form0, '   '] }),
      geminiResponse({ forms: [MY.form0, MY.form1] }),
    ])
    const result = await translatePluralEntry(pluralReq, 'Burmese', 'my', [], { fetchImpl, sleep: noSleep })
    expect(result.forms).toEqual([MY.form0, MY.form1])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('retries when both plural forms are empty and fails cleanly at the retry limit', async () => {
    const fetchImpl = fetchSequence([
      geminiResponse({ forms: ['', ''] }),
      geminiResponse({ forms: ['', ''] }),
      geminiResponse({ forms: ['', ''] }),
    ])
    const result = await translatePluralEntry(pluralReq, 'Burmese', 'my', [], {
      fetchImpl, sleep: noSleep, maxAttempts: 3,
    })
    expect(result.forms).toBeNull()
    expect(result.reason).toContain('empty plural form(s) [0, 1]')
    expect(result.kind).toBe('untranslated')
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('stops after the retry limit when a form stays missing', async () => {
    const fetchImpl = fetchSequence([
      geminiResponse({ forms: [MY.form0] }),
      geminiResponse({ forms: [MY.form0] }),
      geminiResponse({ forms: [MY.form0] }),
    ])
    const result = await translatePluralEntry(pluralReq, 'Burmese', 'my', [], {
      fetchImpl, sleep: noSleep, maxAttempts: 3,
    })
    expect(result.forms).toBeNull()
    expect(result.reason).toContain('1 plural form(s); expected 2')
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('never fabricates or duplicates a form to fill an empty slot', async () => {
    const fetchImpl = fetchSequence([geminiResponse({ forms: [MY.form0, ''] })])
    const result = await translatePluralEntry(pluralReq, 'Burmese', 'my', [], {
      fetchImpl, sleep: noSleep, maxAttempts: 1,
    })
    expect(result.forms).toBeNull()
    expect(result.reason).toContain('empty plural form(s) [1]')
  })

  it('supports nplurals=1 with exactly one form and rejects two forms', async () => {
    const one = { ...pluralReq, nplurals: 1 }
    const okFetch = fetchSequence([geminiResponse({ forms: [MY.form0] })])
    const result = await translatePluralEntry(one, 'Burmese', 'my', [], { fetchImpl: okFetch, sleep: noSleep })
    expect(result.forms).toEqual([MY.form0])

    const twoForms = fetchSequence([geminiResponse({ forms: [MY.form0, MY.form1] })])
    const rejected = await translatePluralEntry(one, 'Burmese', 'my', [], {
      fetchImpl: twoForms, sleep: noSleep, maxAttempts: 1,
    })
    expect(rejected.forms).toBeNull()
    expect(rejected.reason).toContain('2 plural form(s); expected 1')
  })

  it('preserves %i placeholders and their order in both forms', async () => {
    const good = fetchSequence([geminiResponse({ forms: [MY.form0, MY.form1] })])
    expect((await translatePluralEntry(pluralReq, 'Burmese', 'my', [], { fetchImpl: good, sleep: noSleep })).forms)
      .toEqual([MY.form0, MY.form1])
    expect(verifyPluralTranslation(MY.singular, MY.plural, [MY.form0, MY.form1], 0, 'my').passed).toBe(true)

    // A dropped %i in form 1 must be rejected, not accepted as translated.
    const bad = fetchSequence([geminiResponse({ forms: [MY.form0, 'ဗားရှင်းပိုများရှိပါတယ်။'] })])
    const result = await translatePluralEntry(pluralReq, 'Burmese', 'my', [], {
      fetchImpl: bad, sleep: noSleep, maxAttempts: 1,
    })
    expect(result.forms).toBeNull()
    expect(result.reason).toContain('form 1')
    expect(result.reason).toContain('%i')
  })

  it('rejects wrong-language/echo forms even when both forms are non-empty', async () => {
    const fetchImpl = fetchSequence([
      geminiResponse({ forms: [MY.singular, MY.plural] }),
      geminiResponse({ forms: [MY.form0, MY.form1] }),
    ])
    const result = await translatePluralEntry(pluralReq, 'Burmese', 'my', [], { fetchImpl, sleep: noSleep })
    expect(result.forms).toEqual([MY.form0, MY.form1])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('capped plural timeouts report the failure and stop retrying at the shared deadline', async () => {
    let clock = 0
    const fetchImpl = jest.fn(async (_url: string, init?: RequestInit) => {
      // Real fetch hangs until AbortController fires; advance the fake clock
      // by the timeout the code set, then reject with AbortError.
      const timeoutMs = Number((global.setTimeout as jest.Mock).mock.calls.at(-1)?.[1])
      clock += Math.min(timeoutMs, 20_000)
      init?.signal?.addEventListener('abort', () => {})
      await new Promise(resolve => setTimeout(resolve, 0))
      throw new DOMException('aborted', 'AbortError')
    }) as unknown as typeof fetch
    const realSetTimeout = global.setTimeout
    jest.spyOn(global, 'setTimeout').mockImplementation((fn: any, ms?: number, ...args: any[]) =>
      realSetTimeout(fn, ms === 25_000 || ms === 5_000 ? 1 : ms, ...args),
    )

    const result = await translatePluralEntry(pluralReq, 'Burmese', 'my', [], {
      fetchImpl,
      sleep: noSleep,
      now: () => clock,
      totalTimeoutMs: 25_000,
    })
    expect(result.forms).toBeNull()
    expect(result.reason).toContain('timed out')
    expect(result.reason).toContain('budget')
    // Attempt 1: 20s (< 25s), attempt 2 capped at 5s; then deadline reached.
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(clock).toBe(25_000)
    jest.restoreAllMocks()
  })

  it('shares the deadline across multiple plural entries without exceeding the budget', async () => {
    let clock = 0
    const now = () => clock
    const realSetTimeout = global.setTimeout
    jest.spyOn(global, 'setTimeout').mockImplementation((fn: any, ms?: number, ...args: any[]) =>
      realSetTimeout(fn, ms && ms <= 20_000 ? 1 : ms, ...args),
    )
    // Every Gemini call hangs until its own timeout, consuming the clock.
    const fetchImpl = jest.fn(async () => {
      const timeoutMs = Number((global.setTimeout as jest.Mock).mock.calls.at(-1)?.[1])
      clock += Math.min(timeoutMs, 20_000)
      await new Promise(resolve => realSetTimeout(resolve, 0))
      throw new DOMException('aborted', 'AbortError')
    }) as unknown as typeof fetch
    const deadline = now() + 35_000

    const first = await translatePluralEntry(
      { ...pluralReq, index: 0 }, 'Burmese', 'my', [], { fetchImpl, sleep: noSleep, now }, deadline,
    )
    const second = await translatePluralEntry(
      { ...pluralReq, index: 1 }, 'Burmese', 'my', [], { fetchImpl, sleep: noSleep, now }, deadline,
    )
    expect(clock).toBeLessThanOrEqual(35_000)
    expect(first.forms).toBeNull()
    expect(second.forms).toBeNull()
    expect(second.reason).toContain('budget')
    // First entry: 20s + 15s capped attempt = 35s. Second: deadline passed, 0 calls.
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    jest.restoreAllMocks()
  })
})

describe('validateBatchResponse — plural form count contract', () => {
  it('accepts both forms for nplurals=2', () => {
    const result = validateBatchResponse(
      [{ index: 0, translated: MY.form0, translated_plural: [MY.form0, MY.form1] }],
      [0],
      { requiredPluralForms: new Map([[0, 2]]) },
    )
    expect(result.ok).toBe(true)
    expect(result.translationMap?.get(0)).toEqual({ msgstr: MY.form0, msgstr_plural: [MY.form0, MY.form1] })
    expect(result.failedIndexes).toBeUndefined()
  })

  it('rejects one missing form in partial mode and reports the index as failed', () => {
    const result = validateBatchResponse(
      [{ index: 0, translated: MY.form0, translated_plural: [MY.form0] }],
      [0],
      { allowPartial: true, requiredPluralForms: new Map([[0, 2]]) },
    )
    expect(result.ok).toBe(false)
    expect(result.translationMap).toBeUndefined()
    expect(result.failedIndexes).toEqual([0])
  })

  it('rejects an empty second form in partial mode while keeping other entries', () => {
    const result = validateBatchResponse(
      [
        { index: 0, translated: MY.form0, translated_plural: [MY.form0, ''] },
        { index: 1, translated: 'အမှား', translated_plural: [] },
        { index: 2, translated: 'ပြီးပြီ', translated_plural: ['ပြီးပြီ', 'ပြီးပြီများ'] },
      ],
      [0, 1, 2],
      { allowPartial: true, requiredPluralForms: new Map([[0, 2], [1, 2], [2, 2]]) },
    )
    expect(result.ok).toBe(true)
    expect(result.translationMap?.size).toBe(1)
    expect(result.translationMap?.get(2)).toEqual({ msgstr: 'ပြီးပြီ', msgstr_plural: ['ပြီးပြီ', 'ပြီးပြီများ'] })
    expect(result.failedIndexes).toEqual([0, 1])
  })

  it('rejects incomplete plural in strict mode', () => {
    const result = validateBatchResponse(
      [{ index: 0, translated: MY.form0, translated_plural: [MY.form0, ''] }],
      [0],
      { requiredPluralForms: new Map([[0, 2]]) },
    )
    expect(result.ok).toBe(false)
    expect(result.error).toContain('expected 2')
  })

  it('accepts a single form for nplurals=1', () => {
    const result = validateBatchResponse(
      [{ index: 0, translated: MY.form0, translated_plural: [MY.form0] }],
      [0],
      { requiredPluralForms: new Map([[0, 1]]) },
    )
    expect(result.ok).toBe(true)
    expect(result.translationMap?.get(0)).toEqual({ msgstr: MY.form0, msgstr_plural: [MY.form0] })
  })
})

describe('applyDraftTranslations — incomplete plural drafts never land', () => {
  it('applies both plural forms to the correct fields', () => {
    const entries = [pluralEntry()]
    const next = applyDraftTranslations(entries, new Map([[0, { msgstr: MY.form0, msgstr_plural: [MY.form0, MY.form1] }]]))
    expect(next[0].msgstr).toBe(MY.form0)
    expect(next[0].msgstr_plural).toEqual([MY.form0, MY.form1])
    expect(next[0].status).toBe('reviewing')
    expect(entryHasCompleteTranslation(next[0])).toBe(true)
  })

  it('does not overwrite a pending plural when only form 0 is provided', () => {
    const entries = [pluralEntry()]
    const next = applyDraftTranslations(entries, new Map([[0, { msgstr: MY.form0, msgstr_plural: [MY.form0] }]]))
    expect(next[0].msgstr).toBe('')
    expect(next[0].msgstr_plural).toEqual(['', ''])
    expect(next[0].status).toBe('pending')
  })

  it('does not overwrite a pending plural when form 1 is empty', () => {
    const entries = [pluralEntry()]
    const next = applyDraftTranslations(entries, new Map([[0, { msgstr: MY.form0, msgstr_plural: [MY.form0, ''] }]]))
    expect(next[0].msgstr_plural).toEqual(['', ''])
    expect(next[0].status).toBe('pending')
  })

  it('does not overwrite a pending plural when both forms are empty', () => {
    const entries = [pluralEntry()]
    const next = applyDraftTranslations(entries, new Map([[0, { msgstr: '', msgstr_plural: ['', ''] }]]))
    expect(next[0].msgstr_plural).toEqual(['', ''])
    expect(next[0].status).toBe('pending')
  })

  it('applies a single form for nplurals=1 entries', () => {
    const entries = [pluralEntry({ msgstr_plural: [MY.form0] })]
    const next = applyDraftTranslations(entries, new Map([[0, { msgstr: MY.form0, msgstr_plural: [MY.form0] }]]))
    expect(next[0].msgstr_plural).toEqual([MY.form0])
    expect(next[0].status).toBe('reviewing')
    expect(entryHasCompleteTranslation(next[0])).toBe(true)
  })

  it('never overwrites human-edited or confirmed plural translations', () => {
    const entries = [
      pluralEntry({ index: 0, msgstr: 'စာသား', msgstr_plural: ['စာသား', 'စာသားများ'], status: 'reviewing' }),
      pluralEntry({ index: 1, msgstr: DISAPPEARED.form0, msgstr_plural: [DISAPPEARED.form0, DISAPPEARED.form1], status: 'confirmed' }),
    ]
    const next = applyDraftTranslations(entries, new Map([
      [0, { msgstr: MY.form0, msgstr_plural: [MY.form0, MY.form1] }],
      [1, { msgstr: MY.form0, msgstr_plural: [MY.form0, MY.form1] }],
    ]))
    expect(next[0].msgstr_plural).toEqual(['စာသား', 'စာသားများ'])
    expect(next[0].status).toBe('reviewing')
    expect(next[1].msgstr_plural).toEqual([DISAPPEARED.form0, DISAPPEARED.form1])
    expect(next[1].status).toBe('confirmed')
  })
})

describe('POST /api/translate — plural endpoint contract', () => {
  const mockInitDB = jest.fn()
  const mockGetGlossary = jest.fn()
  const mockTranslateBatch = jest.fn()
  const mockTranslatePluralEntry = jest.fn()

  jest.mock('../src/lib/db', () => ({
    initDB: (...args: unknown[]) => mockInitDB(...args),
    getGlossaryForTranslation: (...args: unknown[]) => mockGetGlossary(...args),
  }))
  jest.mock('../src/lib/translate', () => ({
    ...jest.requireActual('../src/lib/translate'),
    translateBatch: (...args: unknown[]) => mockTranslateBatch(...args),
    translatePluralEntry: (...args: unknown[]) => mockTranslatePluralEntry(...args),
  }))

  let POST: typeof import('../src/app/api/translate/route')['POST']

  beforeAll(async () => {
    ;({ POST } = await import('../src/app/api/translate/route'))
  })

  beforeEach(() => {
    jest.clearAllMocks()
    _resetRateLimitsForTests()
    mockInitDB.mockResolvedValue(undefined)
    mockGetGlossary.mockResolvedValue([])
  })

  async function call(body: unknown) {
    const response = await POST({ json: async () => body } as never)
    const parsed = await response.json()
    // 502 error responses carry `failures` but no `translations`/`failed_indexes`.
    const translations = parsed.translations ?? []
    const failed_indexes = parsed.failed_indexes ?? (parsed.failures || []).map((f: { index: number }) => f.index)
    return { status: response.status, body: { ...parsed, translations, failed_indexes } }
  }

  it('returns both plural forms with passing QA for nplurals=2', async () => {
    mockTranslatePluralEntry.mockResolvedValue({
      index: 0, msgid: MY.singular, forms: [MY.form0, MY.form1],
    })
    const { status, body } = await call({
      entries: [{ index: 0, msgid: MY.singular, msgid_plural: MY.plural, nplurals: 2 }],
      target_lang: 'my',
    })
    expect(status).toBe(200)
    expect(body.translations).toHaveLength(1)
    expect(body.translations[0].translated_plural).toEqual([MY.form0, MY.form1])
    expect(body.translations[0].translated).toBe(MY.form0)
    expect(body.translations[0].qa_passed).toBe(true)
    expect(body.failed_indexes).toEqual([])
    expect(mockTranslatePluralEntry).toHaveBeenCalledWith(
      { index: 0, msgid: MY.singular, msgid_plural: MY.plural, nplurals: 2 },
      'Burmese', 'my', [],
      expect.objectContaining({ totalTimeoutMs: 75_000 }),
      expect.any(Number),
    )
  })

  it('reports a failure when only one plural form comes back', async () => {
    mockTranslatePluralEntry.mockResolvedValue({
      index: 0, msgid: MY.singular, forms: [MY.form0], reason: 'Gemini returned 1 plural form(s); expected 2', kind: 'untranslated',
    })
    const { status, body } = await call({
      entries: [{ index: 0, msgid: MY.singular, msgid_plural: MY.plural, nplurals: 2 }],
      target_lang: 'my',
    })
    expect(status).toBe(502)
    expect(body.translations).toHaveLength(0)
    expect(body.failed_indexes).toEqual([0])
    expect(body.failures[0].reason).toContain('expected 2')
  })

  it('reports a failure when all plural forms are empty', async () => {
    mockTranslatePluralEntry.mockResolvedValue({
      index: 0, msgid: MY.singular, forms: ['', ''], reason: 'empty', kind: 'untranslated',
    })
    const { status, body } = await call({
      entries: [{ index: 0, msgid: MY.singular, msgid_plural: MY.plural, nplurals: 2 }],
      target_lang: 'my',
    })
    expect(status).toBe(502)
    expect(body.translations).toHaveLength(0)
    expect(body.failed_indexes).toEqual([0])
  })

  it('does not emit an incomplete plural array even if translatePluralEntry returns one', async () => {
    mockTranslatePluralEntry.mockResolvedValue({
      index: 0, msgid: MY.singular, forms: [MY.form0, ''],
    })
    const { status, body } = await call({
      entries: [{ index: 0, msgid: MY.singular, msgid_plural: MY.plural, nplurals: 2 }],
      target_lang: 'my',
    })
    expect(status).toBe(502)
    expect(body.translations).toHaveLength(0)
    expect(body.failed_indexes).toEqual([0])
    expect(body.failures[0].reason).toContain('expected 2 non-empty form(s)')
  })

  it('keeps an nplurals=1 plural entry with a single form', async () => {
    mockTranslatePluralEntry.mockResolvedValue({
      index: 0, msgid: MY.singular, forms: [MY.form0],
    })
    const { status, body } = await call({
      entries: [{ index: 0, msgid: MY.singular, msgid_plural: MY.plural, nplurals: 1 }],
      target_lang: 'my',
    })
    expect(status).toBe(200)
    expect(body.translations[0].translated_plural).toEqual([MY.form0])
    expect(body.failed_indexes).toEqual([])
  })

  it('applies complete plurals alongside singular entries without losing either', async () => {
    mockTranslateBatch.mockResolvedValue({ slots: ['ခွင့်ပြုချက်'], failures: [] })
    mockTranslatePluralEntry.mockResolvedValue({
      index: 1, msgid: DISAPPEARED.singular, forms: [DISAPPEARED.form0, DISAPPEARED.form1],
    })
    const { status, body } = await call({
      entries: [
        { index: 0, msgid: 'Permission denied' },
        { index: 1, msgid: DISAPPEARED.singular, msgid_plural: DISAPPEARED.plural, nplurals: 2 },
      ],
      target_lang: 'my',
    })
    expect(status).toBe(200)
    expect(body.translations).toHaveLength(2)
    expect(body.translations[0].translated).toBe('ခွင့်ပြုချက်')
    expect(body.translations[1].translated_plural).toEqual([DISAPPEARED.form0, DISAPPEARED.form1])
    expect(body.failed_indexes).toEqual([])
  })
})

describe('PO header nplurals respected end-to-end', () => {
  it('builds session workload with the exact number of msgstr_plural slots from the PO', () => {
    const po = `msgid ""\nmsgstr ""\n"Plural-Forms: nplurals=2; plural=(n != 1);\\n"\n\n` +
      `msgid "${DISAPPEARED.singular}"\nmsgid_plural "${DISAPPEARED.plural}"\nmsgstr[0] ""\nmsgstr[1] ""\n`
    // Verify getPluralFormsCount agrees with the parsed entry form count.
    const { parsePoFile, getPluralFormsCount } = require('../src/lib/po-parser')
    const parsed = parsePoFile(po, 'test.po')
    expect(getPluralFormsCount(parsed.po_headers, parsed.all_entries[0])).toBe(2)
    const entries = buildSessionEntries(parsed.all_entries)
    expect(entries[0].msgstr_plural).toHaveLength(2)
  })

  it('does not force two forms when nplurals=1', async () => {
    const fetchImpl = fetchSequence([geminiResponse({ forms: [DISAPPEARED.form0] })])
    const result = await translatePluralEntry(
      { index: 0, msgid: DISAPPEARED.singular, msgid_plural: DISAPPEARED.plural, nplurals: 1 },
      'Burmese', 'my', [], { fetchImpl, sleep: noSleep },
    )
    expect(result.forms).toEqual([DISAPPEARED.form0])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
