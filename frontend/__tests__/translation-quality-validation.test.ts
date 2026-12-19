/**
 * Regression tests for translation quality validation:
 * - language-aware script validation for my, shn, mnw and ksw
 * - mixed-script contamination without rejecting technical Latin terms
 * - standalone/short English UI labels (e.g. "Suspend")
 * - glossary-aware validation and safe retries
 */

import {
  analyzeScriptUsage,
  collectTranslationIssues,
  describeScriptIssue,
  describeTranslationIssues,
  isEnglishProse,
  judgeSlot,
  translateBatch,
  verifyTranslation,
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

const noSleep = async () => {}

const VALID_SAMPLES: Record<string, string> = {
  my: 'ခွင့်ပြုချက် ပယ်ချလိုက်ပါ',
  shn: 'လွင်ႈပိၼ်ႇၽၢႆႇ',
  mnw: 'လွင်ႈပြာပ်ပြံၚ်',
  ksw: 'တၢ်ပာ်ဖျါ',
}

const TARGETS: Array<[string, string]> = [
  ['my', 'Burmese'],
  ['shn', 'Shan'],
  ['mnw', 'Mon'],
  ['ksw', "S'gaw Karen"],
]

function inputTextsOf(init?: RequestInit): string[] {
  const body = JSON.parse(String(init?.body))
  const text: string = body.contents[0].parts[0].text
  const marker = text.lastIndexOf('Input:\n')
  return JSON.parse(text.slice(marker + 'Input:\n'.length))
}

function ok(items: unknown[]): Response {
  return new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(items) }] } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

function fetchMock(handler: (texts: string[], call: number) => Response | Promise<Response>) {
  let call = 0
  const impl = jest.fn(async (_input: unknown, init?: RequestInit) => {
    call += 1
    return handler(inputTextsOf(init), call)
  })
  return impl as unknown as typeof fetch & { mock: { calls: unknown[][] } }
}

describe('language-aware script validation', () => {
  it.each(TARGETS)('accepts a valid %s (%s) translation', (code, name) => {
    const verdict = judgeSlot('Permission denied', VALID_SAMPLES[code], code)
    expect({ code, name, usable: verdict.usable }).toEqual({ code, name, usable: true })
    expect(analyzeScriptUsage(VALID_SAMPLES[code], code).targetChars).toBeGreaterThan(0)
    expect(analyzeScriptUsage(VALID_SAMPLES[code], code).foreignScripts).toEqual([])
  })

  it.each(TARGETS)('rejects the mixed Burmese + Japanese output for %s', (code) => {
    const verdict = judgeSlot('Permission denied', 'ခွင့်ပြုချက် ပယ်ချされました', code)
    expect(verdict.usable).toBe(false)
    expect(verdict.language).toBe(true)
    expect(verdict.reason).toMatch(/Hiragana/i)
    expect(verdict.reason).toMatch(/script/i)
  })

  it.each(TARGETS)('rejects foreign-script contamination added to a valid %s string', (code) => {
    const mixed = `${VALID_SAMPLES[code]} されました`
    const verdict = judgeSlot('Permission denied', mixed, code)
    expect(verdict.usable).toBe(false)
    expect(verdict.language).toBe(true)
  })

  it('does not force Burmese-only validation onto Shan, Mon or S\'gaw Karen', () => {
    // Shan, Mon and Karen characters live in Myanmar-family blocks, including
    // Shan/Mon extensions; each language sample must be accepted as itself.
    expect(describeScriptIssue('Permission denied', VALID_SAMPLES.shn, 'shn')).toBeNull()
    expect(describeScriptIssue('Permission denied', VALID_SAMPLES.mnw, 'mnw')).toBeNull()
    expect(describeScriptIssue('Permission denied', VALID_SAMPLES.ksw, 'ksw')).toBeNull()
    // A Mon/Shan extension character (Myanmar Extended-A/B) counts as target
    // script rather than foreign contamination.
    expect(analyzeScriptUsage('ꩠ', 'shn').foreignScripts).toEqual([])
    expect(judgeSlot('Permission denied', 'ꩠ', 'shn').usable).toBe(true)
  })

  it('detects Japanese, Korean, Han and Thai scripts', () => {
    for (const bad of ['されました', 'アクセス', '안녕하세요', '你好世界', 'สวัสดี']) {
      const verdict = judgeSlot('Permission denied', `ခွင့်ပြုချက် ${bad}`, 'my')
      expect({ bad, usable: verdict.usable }).toEqual({ bad, usable: false })
      expect(verdict.language).toBe(true)
    }
  })

  it('rejects contamination even when the source is a brand/technical token', () => {
    expect(judgeSlot('Ubuntu', 'Ubuntu されました', 'my').usable).toBe(false)
    expect(judgeSlot('sudo apt update', 'sudo apt update されました', 'my').usable).toBe(false)
  })
})

describe('foreign characters embedded inside a single word', () => {
  // Built from code points so the test cannot silently degrade into a copy of
  // the character it is trying to reject.
  const charAt = (cp: number) => String.fromCharCode(cp)
  const LAO_BO = charAt(0x0e9a) // Lao BO — must never appear in Burmese output
  const BURMESE_HEAD = 'ခွင့်ပြုချက်ပယ်ချ'
  const BURMESE_TAIL = 'လိုက်ပါ'

  it('rejects a single Lao character spliced into the middle of a Burmese word', () => {
    const mixed = BURMESE_HEAD + LAO_BO + BURMESE_TAIL

    const analysis = analyzeScriptUsage(mixed, 'my')
    expect(analysis.targetChars).toBeGreaterThan(0)
    expect(analysis.foreignChars).toEqual([LAO_BO])
    expect(analysis.foreignScripts).toEqual(['Lao'])

    const verdict = judgeSlot('Permission denied', mixed, 'my')
    expect(verdict.usable).toBe(false)
    expect(verdict.language).toBe(true)
    expect(verdict.reason).toMatch(/Lao/i)

    expect(describeScriptIssue('Permission denied', mixed, 'my')).toMatch(/Mixed script.*Lao/i)
    expect(describeTranslationIssues('Permission denied', mixed, 'my')).toMatch(/Mixed script/i)

    const qa = verifyTranslation('Permission denied', mixed, 0, 'my')
    expect(qa.passed).toBe(false)
    expect(qa.checks.find(c => c.name === 'Target Script')!.passed).toBe(false)
  })

  it('flags batch-applied contamination only when the language code is passed', () => {
    // The translate page applies model output through collectTranslationIssues;
    // without the language code the script check is silently skipped, which is
    // exactly the batch-apply gap this guards against.
    const mixed = BURMESE_HEAD + LAO_BO + BURMESE_TAIL
    const batch = [{ index: 0, msgid: 'Permission denied' }]
    const map = new Map([[0, mixed]])

    expect(collectTranslationIssues(batch, map, 'my')[0]).toMatch(/Mixed script/i)
    expect(collectTranslationIssues(batch, map)[0]).toBeUndefined()

    // A clean batch with the language code reports nothing for any target.
    for (const code of ['my', 'shn', 'mnw', 'ksw']) {
      const clean = new Map([[0, VALID_SAMPLES[code]]])
      expect({ code, issue: collectTranslationIssues(batch, clean, code)[0] }).toEqual({
        code,
        issue: undefined,
      })
    }
  })

  it('rejects on any foreign character even when the string is almost entirely Myanmar', () => {
    // 90%+ target script is not a pass: acceptance is per character, never a
    // majority vote over the block.
    for (const code of ['my', 'shn', 'mnw', 'ksw']) {
      const sample = VALID_SAMPLES[code]
      const mixed = `${sample} ${LAO_BO}`

      const analysis = analyzeScriptUsage(mixed, code)
      expect(analysis.foreignChars).toEqual([LAO_BO])
      expect(analysis.targetChars).toBeGreaterThan(analysis.foreignChars.length * 5)

      expect({ code, usable: judgeSlot('Permission denied', mixed, code).usable }).toEqual({
        code,
        usable: false,
      })
      expect(describeScriptIssue('Permission denied', mixed, code)).toMatch(/Lao/i)
    }
  })

  it('rejects other unrelated scripts spliced mid-word for Burmese output', () => {
    const foreign: Array<[string, number]> = [
      ['Thai', 0x0e01],
      ['Khmer', 0x1780],
      ['Cyrillic', 0x0410],
      ['Arabic', 0x0627],
      ['Greek', 0x03b1],
      ['Korean (Hangul)', 0xac00],
      ['Japanese (Hiragana)', 0x304b],
      ['Hebrew', 0x05d0],
      // These sit inside the neutral CJK-punctuation window (U+3000–U+303F)
      // and used to be accepted as punctuation before the foreign check ran.
      ['Han (ideographic iteration mark)', 0x3005],
      ['Korean (Hangul tone mark)', 0x302e],
      // Syriac is not in the named foreign-script table — an unlisted script
      // must still be rejected rather than silently accepted.
      ['foreign', 0x0710],
    ]
    for (const [name, cp] of foreign) {
      const mixed = BURMESE_HEAD + charAt(cp) + BURMESE_TAIL
      const verdict = judgeSlot('Permission denied', mixed, 'my')
      expect({ name, usable: verdict.usable }).toEqual({ name, usable: false })
      expect(verdict.language).toBe(true)
      expect(describeScriptIssue('Permission denied', mixed, 'my')).toMatch(/Mixed script/i)
    }
  })

  it('still accepts the same word when the inserted token is a Latin technical term', () => {
    const clean = `${BURMESE_HEAD} sudo ${BURMESE_TAIL}`
    expect(analyzeScriptUsage(clean, 'my').foreignScripts).toEqual([])
    expect(judgeSlot('Permission denied', clean, 'my')).toEqual({ usable: true })
    expect(describeScriptIssue('Permission denied', clean, 'my')).toBeNull()
  })

  it('rejects a Lao character attached to a brand or technical source token', () => {
    expect(judgeSlot('Ubuntu', 'Ubuntu' + LAO_BO, 'my').usable).toBe(false)
    expect(judgeSlot('sudo apt update', 'sudo apt update ' + LAO_BO, 'my').usable).toBe(false)
  })
})

describe('legitimate technical terms and formatting', () => {
  it('accepts approved technical terms and Ubuntu names inside Burmese output', () => {
    const verdict = judgeSlot(
      'Permission denied',
      'ခွင့်ပြုချက် ပယ်ချပါ — sudo apt, Ubuntu, GNOME, AppArmor, PipeWire',
      'my',
    )
    expect(verdict).toEqual({ usable: true })
  })

  it('accepts placeholders, HTML tags, Markdown, newlines and punctuation', () => {
    const cases: Array<[string, string, string]> = [
      ["new group '%s' created with GID %d", "'%s' အမည်ရှိ အုပ်စုအသစ်ကို GID %d ဖြင့် ဖန်တီးပြီးပါပြီ", 'my'],
      ['<b>Suspend</b>', '<b>ဆိုင်းငံ့</b>', 'my'],
      ['Hello {name}, run `apt update`', 'မင်္ဂလာပါ {name}၊ `apt update` ကို လုပ်ဆောင်ပါ', 'my'],
      ['Suspend\nNow...', 'ဆိုင်းငံ့\nယခု...', 'my'],
      ['Suspend', 'ဆိုင်းငံ့', 'shn'],
      ['Suspend', 'ဆိုင်းငံ့', 'mnw'],
      ['Suspend', 'ဆိုင်းငံ့', 'ksw'],
    ]
    for (const [msgid, translated, code] of cases) {
      expect({ msgid, code, usable: judgeSlot(msgid, translated, code).usable }).toEqual({
        msgid,
        code,
        usable: true,
      })
    }
  })

  it('treats symbols, digits, quotes, dashes and emoji as script-neutral', () => {
    const analysis = analyzeScriptUsage('ဆိုင်းငံ့ — “%s” … → 100% 😀', 'my')
    expect(analysis.targetChars).toBeGreaterThan(0)
    expect(analysis.foreignScripts).toEqual([])
    expect(analysis.foreignChars).toEqual([])
    // CJK punctuation and the ideographic space stay neutral — only Han
    // *letters* (々, 〇 …) are rejected, not the bracket characters next to them.
    const punct = analyzeScriptUsage('ဆိုင်းငံ့ 。、「」〈〉', 'my')
    expect(punct.foreignScripts).toEqual([])
    expect(punct.foreignChars).toEqual([])
  })

  it('keeps placeholder and formatting validation active with script validation', () => {
    const mixed = 'ခွင့်ပြုချက် ပယ်ချされました'
    expect(describeScriptIssue('Permission denied', mixed, 'my')).toMatch(/Mixed script/i)
    expect(describeTranslationIssues('Permission denied', mixed, 'my')).toMatch(/Mixed script/i)

    const qa = verifyTranslation('Permission denied', mixed, 1, 'my')
    expect(qa.passed).toBe(false)
    expect(qa.checks.find(c => c.name === 'Target Script')!.passed).toBe(false)

    const clean = verifyTranslation('Permission denied', 'ခွင့်ပြုချက် ပယ်ချပါ sudo', 2, 'my')
    expect(clean.checks.find(c => c.name === 'Target Script')!.passed).toBe(true)

    const missingPlaceholder = verifyTranslation('%s files', '%s ဖိုင်များ', 3, 'my')
    expect(missingPlaceholder.passed).toBe(true)
    const droppedPlaceholder = verifyTranslation('%s files', 'ဖိုင်များ', 4, 'my')
    expect(droppedPlaceholder.passed).toBe(false)
  })
})

describe('short UI labels and standalone English words', () => {
  it('treats single English UI labels, including ones outside the old list, as translatable', () => {
    for (const label of ['Suspend', 'Quit', 'Apply', 'Enable', 'Frobnicate', 'Sync Now', 'Mount', 'Kill', 'Service']) {
      expect({ label, prose: isEnglishProse(label) }).toEqual({ label, prose: true })
    }
  })

  it('preserves brands, product names, commands and identifiers', () => {
    for (const source of [
      'Ubuntu',
      'Firefox',
      'LibreOffice',
      'GNOME Shell',
      'sudo apt-get update',
      'git status',
      'make',
      'ls -la',
      'X11 forwarding',
      "S'gaw Karen",
      'OK',
      'en_US UTF-8',
      '--help',
    ]) {
      expect({ source, prose: isEnglishProse(source) }).toEqual({ source, prose: false })
    }
  })

  it('rejects an unchanged short label as a source echo and accepts a real translation', () => {
    for (const label of ['Suspend', 'Quit', 'Frobnicate']) {
      const echo = judgeSlot(label, label, 'my')
      expect(echo.usable).toBe(false)
      expect(echo.language).toBe(true)
      expect(echo.reason).toContain('English source text')
      expect(judgeSlot(label, 'ဆိုင်းငံ့', 'my').usable).toBe(true)
    }
  })

  it('uses glossary context for single terms and approved unchanged terms', () => {
    const glossary = [
      { en: 'OK', translated: 'အိုကေ', note: '' },
      { en: 'Root', translated: 'root', note: '' },
    ]
    expect(isEnglishProse('OK')).toBe(false)
    expect(isEnglishProse('OK', { glossaryTerms: glossary })).toBe(true)
    expect(judgeSlot('OK', 'OK', 'my', { glossaryTerms: glossary }).usable).toBe(false)
    expect(judgeSlot('OK', 'အိုကေ', 'my', { glossaryTerms: glossary }).usable).toBe(true)
    // Glossary-approved unchanged term stays allowed.
    expect(isEnglishProse('Root', { glossaryTerms: glossary })).toBe(false)
    expect(judgeSlot('Root', 'root', 'my', { glossaryTerms: glossary }).usable).toBe(true)
  })
})

describe('retry behavior for invalid model output', () => {
  const run = (
    texts: string[],
    fetchImpl: typeof fetch,
    glossaryTerms: Array<{ en: string; translated: string; note: string }> = [],
    options: Parameters<typeof translateBatch>[4] = {},
  ) =>
    translateBatch(texts, 'Burmese', 'my', glossaryTerms, {
      chunkSize: 5,
      maxAttempts: 3,
      sleep: noSleep,
      ...options,
      fetchImpl,
    })

  it('retries mixed-script output and keeps only the clean retry', async () => {
    const fetchImpl = fetchMock((_input, call) =>
      ok([
        {
          index: 0,
          text: call === 1 ? 'ခွင့်ပြုချက် ပယ်ချされました' : 'ခွင့်ပြုချက် ပယ်ချပါ',
        },
      ]),
    )

    const { slots, failures } = await run(['Permission denied'], fetchImpl)

    expect(failures).toEqual([])
    expect(slots).toEqual(['ခွင့်ပြုချက် ပယ်ချပါ'])
    expect(fetchImpl.mock.calls).toHaveLength(2)
    // Existing free-tier Gemini endpoint is still used.
    expect(String(fetchImpl.mock.calls[0][0])).toContain('gemini-2.5-flash')
    const secondRequest = JSON.parse(String((fetchImpl.mock.calls[1][1] as RequestInit).body))
    const secondUserText: string = secondRequest.contents[0].parts[0].text
    expect(secondUserText).toContain('wrong script')
    expect(secondUserText).toContain('Burmese')
    expect(secondUserText).toContain('Myanmar Unicode')
  })

  it('never marks a contaminated translation as successful after retries are exhausted', async () => {
    const fetchImpl = fetchMock(input =>
      ok(input.map((_, index) => ({ index, text: 'ခွင့်ပြုချက် ပယ်ချされました' }))),
    )

    const { slots, failures } = await run(['Permission denied'], fetchImpl, [], {
      maxAttempts: 2,
    })

    expect(slots).toEqual([null])
    expect(failures).toHaveLength(1)
    expect(failures[0].kind).toBe('untranslated')
    expect(failures[0].reason).toMatch(/Hiragana/i)
    expect(fetchImpl.mock.calls).toHaveLength(2)
  })

  it('retries an unchanged standalone label and reports it if still English', async () => {
    const retry = fetchMock((_input, call) =>
      ok([{ index: 0, text: call === 1 ? 'Frobnicate' : 'ဖရော့ဘ်' }]),
    )
    const recovered = await run(['Frobnicate'], retry)
    expect(recovered.failures).toEqual([])
    expect(recovered.slots).toEqual(['ဖရော့ဘ်'])

    const alwaysEcho = fetchMock(input => ok(input.map((text, index) => ({ index, text }))))
    const failed = await run(['Frobnicate'], alwaysEcho, [], { maxAttempts: 2 })
    expect(failed.slots).toEqual([null])
    expect(failed.failures).toHaveLength(1)
    expect(failed.failures[0].kind).toBe('untranslated')
    expect(failed.failures[0].reason).toContain('English source text')
  })

  it('uses glossary context to reject an English echo of a protected-looking term', async () => {
    const glossary = [{ en: 'OK', translated: 'အိုကေ', note: '' }]
    const fetchImpl = fetchMock(input => ok(input.map((text, index) => ({ index, text }))))

    const { slots, failures } = await run(['OK'], fetchImpl, glossary, { maxAttempts: 1 })

    expect(slots).toEqual([null])
    expect(failures).toHaveLength(1)
    expect(failures[0].reason).toContain('English source text')
  })
})
