/**
 * Regression tests for the two translation bugs:
 *
 * 1. A batch stopped after a couple of strings: one monolithic Gemini request
 *    meant a transient upstream error, a skipped string or an English answer
 *    could leave the rest of the batch unprocessed with no per-string report.
 * 2. The AI returned the English source text: nothing checked that an answer
 *    was actually written in the target language, so a copy of the source was
 *    stored as a successful translation.
 *
 * `translateBatch` is driven through an injected fetch, so these tests cover
 * chunking, retry, per-string failure reporting and language validation
 * without touching the network.
 */

import {
  translateBatch,
  buildSystemPrompt,
  judgeSlot,
  isEnglishProse,
  isSourceEcho,
  sourceWordList,
} from '../src/lib/translate'

const API_KEY = 'test-key'
const previousKey = process.env.GOOGLE_API_KEY

beforeAll(() => {
  process.env.GOOGLE_API_KEY = API_KEY
})

afterAll(() => {
  if (previousKey === undefined) delete process.env.GOOGLE_API_KEY
  else process.env.GOOGLE_API_KEY = previousKey
})

/** Never sleep in tests: retries must not add wall-clock time. */
const noSleep = async () => {}

/** The JSON array of source strings a request was asked to translate. */
function inputTextsOf(init?: RequestInit): string[] {
  const body = JSON.parse(String(init?.body))
  const text: string = body.contents[0].parts[0].text
  const marker = text.lastIndexOf('Input:\n')
  return JSON.parse(text.slice(marker + 'Input:\n'.length))
}

/** Does the request carry the target language and the index-keyed format? */
function systemPromptOf(init?: RequestInit): string {
  return JSON.parse(String(init?.body)).systemInstruction.parts[0].text
}

/** A successful Gemini answer holding `items` as the parsed candidate text. */
function ok(items: unknown[]): Response {
  return new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(items) }] } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

/** A Gemini HTTP failure, e.g. the "high demand" 503. */
function httpFailure(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/**
 * Build a fetch mock. `handler` receives the texts of one request and may
 * return a Response or throw, and is called once per attempt.
 */
function fetchMock(handler: (texts: string[], call: number) => Response | Promise<Response>) {
  let call = 0
  const impl = jest.fn(async (_input: unknown, init?: RequestInit) => {
    call += 1
    return handler(inputTextsOf(init), call)
  })
  return impl as unknown as typeof fetch & { mock: { calls: unknown[][] } }
}

/** Answer every requested string with a plausible target-language translation. */
const translateEverything = (texts: string[]) =>
  texts.map((text, index) => ({ index, text: `ဘာသာပြန် ${text}` }))

const run = (
  texts: string[],
  fetchImpl: typeof fetch,
  options: Parameters<typeof translateBatch>[4] = {},
) =>
  translateBatch(texts, 'Burmese', 'my', [], {
    chunkSize: 5,
    maxAttempts: 3,
    sleep: noSleep,
    ...options,
    fetchImpl,
  })

// ── Bug 2: the answer must be in the target language ─────────────────

describe('source-language detection', () => {
  it('treats English sentences and labels as prose that has to be translated', () => {
    const prose = [
      "new group '%s' created with GID %d",
      "Adding new user '%s' (%d) with group '%s' (%d) ...",
      'Permission denied',
      'invalid combination of options',
      'Power Off',
      'Suspend',
      'Restart...',
      'Log Out...',
      'Install Updates',
      'Remove Package',
      'Not enough disk space',
      'The file %s could not be opened',
      'Kernel panic',
    ]
    for (const msgid of prose) {
      expect({ msgid, prose: isEnglishProse(msgid) }).toEqual({ msgid, prose: true })
    }
  })

  it('treats comma-separated descriptions as prose and URLs/versions as literal', () => {
    expect(isEnglishProse('IP addresses, comma separated')).toBe(true)
    expect(isEnglishProse('https://example.com/path?x=1')).toBe(false)
    expect(isEnglishProse('22.04')).toBe(false)
    expect(isEnglishProse('ar')).toBe(false)
    expect(isEnglishProse('my')).toBe(false)
    expect(isEnglishProse('no')).toBe(true)
  })

  it('leaves brand names, commands and identifiers alone', () => {
    const literal = [
      'Ubuntu',
      'GNOME Shell',
      'sudo apt-get update',
      "S'gaw Karen",
      'en_US UTF-8',
      'X11 forwarding',
      'OK',
      '%s',
      '...',
    ]
    for (const msgid of literal) {
      expect({ msgid, prose: isEnglishProse(msgid) }).toEqual({ msgid, prose: false })
    }
  })

  it('ignores printf specifiers and locales when judging the source', () => {
    expect(sourceWordList('en_US UTF-8')).toEqual(['UTF'])
    expect(sourceWordList('Permission denied %s')).toEqual(['Permission', 'denied'])
  })

  it('recognises a copy of the source regardless of case and trailing punctuation', () => {
    expect(isSourceEcho('Permission denied', 'permission denied')).toBe(true)
    expect(isSourceEcho('Restart...', 'Restart')).toBe(true)
    expect(isSourceEcho('Permission denied', 'ခွင့်ပြုချက် ပယ်ချက်')).toBe(false)
  })
})

describe('judgeSlot', () => {
  it('rejects the English source text for a Burmese target', () => {
    const verdict = judgeSlot('Permission denied', 'Permission denied', 'my')
    expect(verdict.usable).toBe(false)
    expect(verdict.language).toBe(true)
    expect(verdict.reason).toContain('English source text')
  })

  it('rejects a fresh English sentence, not only a verbatim copy', () => {
    const verdict = judgeSlot('Permission denied', 'Access denied', 'my')
    expect(verdict.usable).toBe(false)
    expect(verdict.language).toBe(true)
  })

  it('rejects the English source of a string with placeholders', () => {
    const msgid = "new group '%s' created with GID %d"
    expect(judgeSlot(msgid, msgid, 'my').usable).toBe(false)
  })

  it('accepts a real Burmese translation that keeps its placeholders', () => {
    const verdict = judgeSlot(
      "new group '%s' created with GID %d",
      "'%s' အမည်ရှိ အုပ်စုအသစ်ကို GID %d ဖြင့် ဖန်တီးပြီးပါပြီ",
      'my',
    )
    expect(verdict).toEqual({ usable: true })
  })

  it('accepts an unchanged brand name, command or identifier', () => {
    expect(judgeSlot('sudo apt-get update', 'sudo apt-get update', 'my')).toEqual({ usable: true })
    expect(judgeSlot('Ubuntu', 'Ubuntu', 'my')).toEqual({ usable: true })
    expect(judgeSlot("S'gaw Karen", "S'gaw Karen", 'my')).toEqual({ usable: true })
    expect(judgeSlot('en_US UTF-8', 'en_US UTF-8', 'my')).toEqual({ usable: true })
  })

  it('never accepts an empty answer', () => {
    expect(judgeSlot('Permission denied', '   ', 'my').usable).toBe(false)
    expect(judgeSlot('Ubuntu', '', 'my').usable).toBe(false)
  })

  it('does not force Burmese onto another target language', () => {
    // A Latin-script target may legitimately answer in ASCII; only a verbatim
    // copy of the English source is refused there.
    expect(judgeSlot('Permission denied', 'Akses ditolak', 'id')).toEqual({ usable: true })
    expect(judgeSlot('Permission denied', 'Permission denied', 'id').usable).toBe(false)
    // A non-Latin target still has to be written in its own script.
    expect(judgeSlot('Permission denied', 'Akses ditolak', 'shn').usable).toBe(false)
    expect(judgeSlot('Permission denied', 'ခွင့်ပြုချက်', 'shn')).toEqual({ usable: true })
  })
})

// ── Issue 1: Mixed-script contamination regression tests ──

describe('mixed-script contamination', () => {
  it('rejects the exact bug-report string (Burmese + Japanese hiragana)', () => {
    const result = judgeSlot('Permission denied', 'ခွင့်ပြုချက် ပယ်ချされました', 'my')
    expect(result.usable).toBe(false)
    expect(result.language).toBe(true)
    expect(result.reason).toMatch(/script|Hiragana/i)
  })

  it('does not reject legitimate Latin technical text inside Myanmar script', () => {
    const result = judgeSlot('Some msgid', 'ခွင့်ပြုချက် ပယ်ပceriaße', 'my')
    expect(result.usable).toBe(true)
  })

  it('rejects Japanese hiragana contamination for Burmese target', () => {
    const verdict = judgeSlot('Permission denied', 'khwin... こんにちは', 'my')
    expect(verdict.usable).toBe(false)
    expect(verdict.language).toBe(true)
  })

  it('rejects Japanese katakana contamination for Burmese target', () => {
    const verdict = judgeSlot('Suspend', 'khwin... アクセス', 'my')
    expect(verdict.usable).toBe(false)
    expect(verdict.language).toBe(true)
  })

  it('rejects Korean Hangul contamination for Burmese target', () => {
    const verdict = judgeSlot('Power Off', 'khwin... 안녕', 'my')
    expect(verdict.usable).toBe(false)
    expect(verdict.language).toBe(true)
  })

  it('rejects CJK ideograph contamination for Burmese target', () => {
    const verdict = judgeSlot('New folder', 'khwin...  folder', 'my')
    expect(verdict.usable).toBe(false)
    expect(verdict.language).toBe(true)
  })

  it('rejects Japanese contamination for Shan target', () => {
    const verdict = judgeSlot('Permission denied', 'khwin... こんにちは', 'shn')
    expect(verdict.usable).toBe(false)
    expect(verdict.language).toBe(true)
  })

  it('rejects Japanese contamination for Mon target', () => {
    const verdict = judgeSlot('Permission denied', 'khwin... こんにちは', 'mnw')
    expect(verdict.usable).toBe(false)
    expect(verdict.language).toBe(true)
  })

  it('rejects Japanese contamination for S\'gaw Karen target', () => {
    const verdict = judgeSlot('Permission denied', 'khwin... こんにちは', 'ksw')
    expect(verdict.usable).toBe(false)
    expect(verdict.language).toBe(true)
  })

  it('accepts legitimate Burmese translation of Suspend', () => {
    const verdict = judgeSlot('Suspend', 'ပယ်ဖြက်ရန်', 'my')
    expect(verdict.usable).toBe(true)
  })

  it('accepts legitimate Shan translation of Suspend', () => {
    const verdict = judgeSlot('Suspend', 'ပယ်ဖြက်ရန်', 'shn')
    expect(verdict.usable).toBe(true)
  })

  it('accepts legitimate technical term unchanged for S\'gaw Karen', () => {
    const verdict = judgeSlot('sudo apt update', 'sudo apt update', 'ksw')
    expect(verdict.usable).toBe(true)
  })

  it('accepts English product name unchanged for non-Latin target', () => {
    const verdict = judgeSlot('Ubuntu', 'Ubuntu', 'my')
    expect(verdict.usable).toBe(true)
  })

  it('does not reject technical terms with placeholders', () => {
    const verdict = judgeSlot("Create group '%s'", "'%s' တည့်ပြုဆုံပြီ", 'my')
    expect(verdict.usable).toBe(true)
  })
})

describe('buildSystemPrompt', () => {
  it('names the target language and forbids returning the source text', () => {
    const prompt = buildSystemPrompt('Burmese', 'my')
    expect(prompt).toContain('Target Language: Burmese (my)')
    expect(prompt).toContain('NEVER return the source text')
    expect(prompt).toContain('written in Burmese')
  })

  it('asks for index-keyed objects rather than a bare array', () => {
    expect(buildSystemPrompt('Shan', 'shn')).toContain('"index"')
    expect(buildSystemPrompt('Shan', 'shn')).toContain('"text"')
  })

  it('uses the script of the selected language, not Burmese for every target', () => {
    const shan = buildSystemPrompt('Shan', 'shn')
    expect(shan).toContain('Target Language: Shan (shn)')
    expect(shan).toContain('Shan Unicode')
    expect(shan).not.toContain('Target Language: Burmese')
    expect(shan).not.toContain('Burmese only')
  })
})

// ── Bug 1: the whole batch must be processed ─────────────────────────

describe('translateBatch batch coverage', () => {
  it('translates every string of a batch larger than two', async () => {
    const texts = Array.from({ length: 10 }, (_, i) => `String ${i}`)
    const fetchImpl = fetchMock(input => ok(translateEverything(input)))

    const { slots, failures } = await run(texts, fetchImpl)

    expect(failures).toEqual([])
    expect(slots).toHaveLength(10)
    expect(slots.every(s => typeof s === 'string')).toBe(true)
    expect(slots[0]).toBe('ဘာသာပြန် String 0')
    expect(slots[9]).toBe('ဘာသာပြန် String 9')
  })

  it('splits a batch into chunks so one request cannot carry the whole batch', async () => {
    const texts = Array.from({ length: 10 }, (_, i) => `String ${i}`)
    const fetchImpl = fetchMock(input => ok(translateEverything(input)))

    await run(texts, fetchImpl)

    const sizes = fetchImpl.mock.calls.map(([, init]) => inputTextsOf(init as RequestInit).length)
    expect(sizes).toEqual([5, 5])
  })

  it('keeps translating the rest of the batch when one chunk never answers', async () => {
    const texts = Array.from({ length: 10 }, (_, i) => `String ${i}`)
    // The first chunk is refused every time; the second chunk is untouched.
    const fetchImpl = fetchMock((input, call) =>
      input[0] === 'String 0'
        ? httpFailure(503, 'This model is currently experiencing high demand.')
        : ok(translateEverything(input)),
    )

    const { slots, failures } = await run(texts, fetchImpl)

    expect(slots.slice(5)).toEqual(texts.slice(5).map(t => `ဘာသာပြန် ${t}`))
    expect(slots.slice(0, 5)).toEqual([null, null, null, null, null])
    expect(failures).toHaveLength(5)
    expect(failures.map(f => f.index)).toEqual([0, 1, 2, 3, 4])
    expect(failures.every(f => f.kind === 'rate_limit')).toBe(true)
    // 3 attempts on the refused chunk, then the second chunk still ran.
    expect(fetchImpl.mock.calls).toHaveLength(4)
  })

  it('retries a transient failure and finishes the batch', async () => {
    const texts = Array.from({ length: 10 }, (_, i) => `String ${i}`)
    const fetchImpl = fetchMock((input, call) =>
      call === 1
        ? httpFailure(503, 'This model is currently experiencing high demand.')
        : ok(translateEverything(input)),
    )

    const { slots, failures } = await run(texts, fetchImpl)

    expect(failures).toEqual([])
    expect(slots.every(s => typeof s === 'string')).toBe(true)
    expect(fetchImpl.mock.calls).toHaveLength(3) // failed chunk retried, then the second chunk
  })

  it('retries a network error instead of dropping the chunk', async () => {
    const texts = ['Permission denied', 'invalid combination of options']
    let call = 0
    const impl = jest.fn(async (_input: unknown, init?: RequestInit) => {
      call += 1
      if (call === 1) throw new TypeError('fetch failed')
      return ok(translateEverything(inputTextsOf(init)))
    })

    const { slots, failures } = await run(texts, impl as unknown as typeof fetch, { chunkSize: 5 })

    expect(failures).toEqual([])
    expect(slots).toHaveLength(2)
    expect(slots.every(s => typeof s === 'string')).toBe(true)
  })

  it('gives up on a non-transient error without retrying it forever', async () => {
    const texts = ['Permission denied', 'invalid combination of options']
    const fetchImpl = fetchMock(() => httpFailure(400, 'Invalid JSON schema'))

    const { slots, failures } = await run(texts, fetchImpl)

    expect(slots).toEqual([null, null])
    expect(failures).toHaveLength(2)
    expect(failures.every(f => f.kind === 'error')).toBe(true)
    expect(failures[0].reason).toContain('Invalid JSON schema')
    expect(fetchImpl.mock.calls).toHaveLength(1)
  })

  it('reports only the strings the model skipped, not the whole batch', async () => {
    const texts = Array.from({ length: 10 }, (_, i) => `String ${i}`)
    // Two specific strings come back empty on every attempt, in every chunk.
    const fetchImpl = fetchMock(input =>
      ok(
        input.map((text, i) => ({
          index: i,
          text: text === 'String 3' || text === 'String 8' ? '' : `ဘာသာပြန် ${text}`,
        })),
      ),
    )

    const { slots, failures } = await run(texts, fetchImpl)

    expect(slots[0]).toBe('ဘာသာပြန် String 0')
    expect(slots[3]).toBeNull()
    expect(slots[8]).toBeNull()
    expect(slots[9]).toBe('ဘာသာပြန် String 9')
    expect(failures.map(f => f.index)).toEqual([3, 8])
    expect(failures.every(f => f.kind === 'untranslated')).toBe(true)
    expect(failures[0].reason).toContain('empty translation')
  })

  it('maps answers by the index the model returns, not by array position', async () => {
    const texts = ['Permission denied', 'invalid combination of options', 'Power Off']
    const fetchImpl = fetchMock(() =>
      ok([
        { index: 2, text: 'စက်ပိတ်ရန်' },
        { index: 0, text: 'ခွင့်ပြုချက် ပယ်ချက်' },
        { index: 1, text: 'ရွေးချယ်စရာများ မမှန်ကန်ပါ' },
      ]),
    )

    const { slots, failures } = await run(texts, fetchImpl, { chunkSize: 5 })

    expect(failures).toEqual([])
    expect(slots).toEqual([
      'ခွင့်ပြုချက် ပယ်ချက်',
      'ရွေးချယ်စရာများ မမှန်ကန်ပါ',
      'စက်ပိတ်ရန်',
    ])
  })

  it('ignores an answer for a string that was never requested', async () => {
    const texts = ['Permission denied', 'Power Off']
    const fetchImpl = fetchMock(() =>
      ok([
        { index: 0, text: 'ခွင့်ပြုချက် ပယ်ချက်' },
        { index: 1, text: 'စက်ပိတ်ရန်' },
        { index: 7, text: 'မမှန်ကန်ပါ' },
      ]),
    )

    const { slots, failures } = await run(texts, fetchImpl, { chunkSize: 5 })

    expect(slots).toEqual(['ခွင့်ပြုချက် ပယ်ချက်', 'စက်ပိတ်ရန်'])
    expect(failures).toEqual([])
  })

  it('stops when the whole call runs out of time instead of hanging', async () => {
    const texts = Array.from({ length: 10 }, (_, i) => `String ${i}`)
    const fetchImpl = fetchMock(input => ok(translateEverything(input)))

    const { slots, failures } = await run(texts, fetchImpl, { totalTimeoutMs: -1 })

    expect(slots.every(s => s === null)).toBe(true)
    expect(failures).toHaveLength(10)
    expect(fetchImpl.mock.calls).toHaveLength(0)
  })

  it('throws when no API key is configured', async () => {
    delete process.env.GOOGLE_API_KEY
    const fetchImpl = fetchMock(input => ok(translateEverything(input)))
    await expect(run(['Permission denied'], fetchImpl)).rejects.toThrow('Google API key not configured')
    process.env.GOOGLE_API_KEY = API_KEY
  })
})

describe('translateBatch language validation', () => {
  it('keeps a string pending when the model answers in English', async () => {
    const texts = ['Permission denied', 'invalid combination of options']
    const fetchImpl = fetchMock(input =>
      ok(input.map((text, index) => ({ index, text }))), // verbatim copies
    )

    const { slots, failures } = await run(texts, fetchImpl, { chunkSize: 5, maxAttempts: 1 })

    expect(slots).toEqual([null, null])
    expect(failures).toHaveLength(2)
    expect(failures[0].reason).toContain('English source text')
    expect(failures.every(f => f.kind === 'untranslated')).toBe(true)
  })

  it('asks the model again in the target language after an English answer', async () => {
    const texts = ['Permission denied', 'Power Off']
    const fetchImpl = fetchMock((input, call) =>
      call === 1
        ? ok(input.map((text, index) => ({ index, text })))
        : ok([
            { index: 0, text: 'ခွင့်ပြုချက် ပယ်ချက်' },
            { index: 1, text: 'စက်ပိတ်ရန်' },
          ]),
    )

    const { slots, failures } = await run(texts, fetchImpl, { chunkSize: 5 })

    expect(failures).toEqual([])
    expect(slots).toEqual(['ခွင့်ပြုချက် ပယ်ချက်', 'စက်ပိတ်ရန်'])

    // The corrective instruction names the failure and the target language on
    // the second try. Echoes get the echo-specific line now.
    const second = fetchImpl.mock.calls[1][1] as RequestInit
    expect(systemPromptOf(second)).toContain('Burmese')
    expect(String(JSON.parse(String(second.body)).contents[0].parts[0].text)).toContain(
      'A previous attempt returned the English source text unchanged',
    )
  })

  it('sends the target language to every request', async () => {
    const texts = Array.from({ length: 10 }, (_, i) => `String ${i}`)
    const fetchImpl = fetchMock(input => ok(translateEverything(input)))

    await translateBatch(texts, "S'gaw Karen", 'ksw', [], {
      chunkSize: 5,
      sleep: noSleep,
      fetchImpl,
    })

    for (const [, init] of fetchImpl.mock.calls) {
      const prompt = systemPromptOf(init as RequestInit)
      expect(prompt).toContain("Target Language: S'gaw Karen (ksw)")
      const body = JSON.parse(String((init as RequestInit).body))
      expect(body.contents[0].parts[0].text).toContain("into S'gaw Karen")
    }
  })

  it('rejects an English answer for every supported target language', () => {
    const targets: Array<[string, string]> = [
      ['my', 'Burmese'],
      ['shn', 'Shan'],
      ['mnw', 'Mon'],
      ['ksw', "S'gaw Karen"],
    ]
    for (const [code, name] of targets) {
      const verdict = judgeSlot('Permission denied', 'Permission denied', code)
      expect({ code, usable: verdict.usable }).toEqual({ code, usable: false })
      expect(verdict.reason).toContain(name)
      // A genuine answer in the target language is usable.
      const sample = code === 'ksw' ? 'တၢ်ပာ်ဖျါ' : 'ခွင့်ပြုချက် ပယ်ချက်'
      expect(judgeSlot('Permission denied', sample, code).usable).toBe(true)
    }
  })
})
