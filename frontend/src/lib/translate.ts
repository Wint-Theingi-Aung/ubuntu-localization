/**
 * Translation service using Google Gemini API
 */

import { PoEntry } from './po-parser'

/** Language metadata for translation prompts */
const LANGUAGES: Record<string, { name: string; script: string; word_order: string }> = {
  my: { name: 'Burmese', script: 'Myanmar Unicode', word_order: 'SOV' },
  shn: { name: 'Shan', script: 'Shan Unicode', word_order: 'SVO' },
  mnw: { name: 'Mon', script: 'Mon Unicode', word_order: 'SVO' },
  ksw: { name: 'S\'gaw Karen', script: 'S\'gaw Karen Unicode', word_order: 'SVO' },
}

export interface TranslationRequest {
  entries: Array<{ index: number; msgid: string }>
  target_lang: string
}

export interface TranslationResult {
  index: number
  msgid: string
  translated: string
}

export interface GlossaryTerm {
  en: string
  translated: string
  note: string
}

export interface BatchValidationResult {
  ok: boolean
  error?: string
  translationMap?: Map<number, string>
  /**
   * Requested indexes whose result could not be used (partial mode only):
   * the model returned an empty translation for them, or did not return them
   * at all. They are never applied — they stay pending for a retry.
   */
  failedIndexes?: number[]
}

export interface BatchValidationOptions {
  /**
   * Accept a response that only covers part of the request. Every well-formed
   * result is still applied (results carry their own index, so there is no
   * ambiguity), while missing or empty ones are reported through
   * `failedIndexes` instead of discarding the whole batch.
   *
   * Structural problems — malformed objects, duplicate indexes, indexes that
   * were never requested — are rejected in both modes: those cannot be mapped
   * back onto entries safely.
   */
  allowPartial?: boolean
}

/** Minimal entry shape needed to decide review eligibility. */
export interface ReviewEligibleEntry {
  msgstr: string
  status: string
}

/**
 * An entry is review-eligible when it holds a non-empty translation that is
 * either awaiting review or already confirmed. Empty and pending strings are
 * skipped — never treated as completed translations.
 */
export function isReviewEligible(entry: ReviewEligibleEntry): boolean {
  return (
    (entry.status === 'reviewing' || entry.status === 'confirmed') &&
    entry.msgstr.trim().length > 0
  )
}

/**
 * A batch can enter review as soon as at least one entry is review-eligible.
 * A batch where every string is empty cannot be reviewed.
 */
export function canReviewBatch(entries: ReviewEligibleEntry[]): boolean {
  return entries.some(isReviewEligible)
}

/**
 * Validate a batch translation response from the API.
 *
 * Always rejects (in both modes) when:
 * - response is not an array
 * - any result object is malformed (missing numeric index or string translated)
 * - duplicate indexes
 * - unexpected indexes (in response but not requested)
 *
 * Strict mode (default) additionally rejects the whole batch when:
 * - count doesn't match the requested count
 * - any requested index is missing from the response
 * - any translated value is empty or whitespace-only
 *
 * Partial mode (`allowPartial`) keeps every usable result and reports the rest
 * through `failedIndexes`, so one bad string can no longer wipe out a batch.
 *
 * On success, returns a Map of index → translated string.
 */
export function validateBatchResponse(
  response: unknown,
  requestedIndexes: number[],
  options: BatchValidationOptions = {},
): BatchValidationResult {
  const allowPartial = options.allowPartial === true

  if (!response || !Array.isArray(response)) {
    return { ok: false, error: 'Invalid translation response: expected an array' }
  }

  for (const t of response) {
    if (!t || typeof t !== 'object' || typeof t.index !== 'number' || typeof t.translated !== 'string') {
      return { ok: false, error: 'Invalid translation result object: each result must have numeric index and string translated' }
    }
  }

  if (!allowPartial && response.length !== requestedIndexes.length) {
    return {
      ok: false,
      error: `Incomplete batch response: expected ${requestedIndexes.length} results, got ${response.length}. No translations applied.`,
    }
  }

  const responseIndexes = response.map((t: { index: number }) => t.index)
  const responseSet = new Set(responseIndexes)

  if (responseSet.size !== responseIndexes.length) {
    const seen = new Set<number>()
    const dupes = responseIndexes.filter((i: number) => seen.has(i) || (seen.add(i), false))
    return {
      ok: false,
      error: `Duplicate indexes in response: [${dupes.join(', ')}]. No translations applied.`,
    }
  }

  const requestedSet = new Set(requestedIndexes)

  if (!allowPartial) {
    for (const idx of requestedIndexes) {
      if (!responseSet.has(idx)) {
        return {
          ok: false,
          error: `Missing index ${idx} in batch response. No translations applied.`,
        }
      }
    }
  }

  for (const idx of responseSet) {
    if (!requestedSet.has(idx)) {
      return {
        ok: false,
        error: `Unexpected index ${idx} in batch response. No translations applied.`,
      }
    }
  }

  const translationMap = new Map<number, string>()
  const failedIndexes: number[] = []

  for (const t of response) {
    if (!t.translated || t.translated.trim().length === 0) {
      if (!allowPartial) {
        return {
          ok: false,
          error: `Empty translation for index ${t.index}. No translations applied.`,
        }
      }
      failedIndexes.push(t.index)
      continue
    }
    translationMap.set(t.index, t.translated)
  }

  if (allowPartial) {
    for (const idx of requestedIndexes) {
      if (!responseSet.has(idx)) failedIndexes.push(idx)
    }
    if (translationMap.size === 0) {
      return {
        ok: false,
        failedIndexes,
        error:
          failedIndexes.length > 0
            ? `No usable translations returned for indexes [${failedIndexes.join(', ')}]. Nothing was applied.`
            : 'Invalid translation response: no usable translations.',
      }
    }
    return { ok: true, translationMap, failedIndexes }
  }

  return { ok: true, translationMap }
}

export function buildSystemPrompt(
  targetLang: string,
  langCode: string,
  glossaryTerms?: GlossaryTerm[],
): string {
  const langInfo = LANGUAGES[langCode] || LANGUAGES.my

  let prompt = `You are a professional Ubuntu Linux localization engine.

Target Language: ${targetLang} (${langCode})
Script: ${langInfo.script}
Word Order: ${langInfo.word_order}

Rules:
- CRITICAL: Preserve ALL printf-style format specifiers EXACTLY as they appear in the source. Do NOT translate, modify, reorder, or remove them. This includes:
  Simple: %s, %d, %f, %u, %c, %e, %g, %o, %x, %p
  With length: %ld, %lu, %lld, %llu, %hd, %hu, %Lf, %zu, %td
  With flags/width/precision: %02d, %-20s, %.16s, %.*s, %+10.5f, %#x
  Named: %(name)s, %(count)d
  Positional: %1$s, %2$d
  Escaped literal: %% (literal percent sign — keep as %%)
- Preserve HTML tags exactly as they appear: <strong>, </strong>, <b>, </b>, <em>, </em>, <i>, </i>, <span>, </span>, <p>, </p>, <br/>, <a>, </a>, <code>, </code>, <pre>, </pre>, <ul>, </ul>, <ol>, </ol>, <li>, </li>, <div>, </div>, <h1>–<h6>, etc. Do NOT rename, remove, or invent tags. Opening and closing tags must remain correctly matched. Only translate text content between tags. Also preserve XML entities: &amp; &#160; etc.
- CRITICAL: Preserve mnemonic underscores EXACTLY as they appear. A mnemonic is an underscore followed by a single letter (e.g. _E, _F, _S). These mark keyboard accelerator keys in GTK/Qt UIs. Do NOT remove, translate, reorder, or alter them. Keep the underscore and the letter exactly as-is in the original. Example: "_Edit Selected Profile" → "_E တည်းဖြတ်ပါ" (the _E stays unchanged)
- Preserve newlines (\\n) and whitespace patterns character-for-character
- Keep Ubuntu/Linux technical terms UNTRANSLATED:
  Kernel, GNOME, sudo, apt, repository, GRUB, X11, Wayland, ext4, Btrfs,
  LVM, DHCP, DNS, SSH, VPN, TCP, systemd, dbus, PulseAudio, PipeWire,
  AppArmor, Ubuntu, Canonical, Debian, Firefox, LibreOffice
- CRITICAL: Preserve language codes, locale identifiers and technical identifiers EXACTLY: ar, my, en_US, en_GB, zh_CN, pt_BR, keyboard layout ids, country codes. Do NOT translate, transliterate, expand, change case, or replace them with the localized language name. If the whole source string is an identifier (e.g. "ar"), return that identifier unchanged.
- CRITICAL: Preserve placeholders and escaped sequences exactly: %s %d %(name)s {name} \${variable} {{N}}, XML/HTML tags, Markdown code spans, and \\n. Do not modify Ubuntu or package names, keyboard layout names, or other protected technical terms unless the glossary gives an approved localized form.
- Translate ONLY natural language text
- Maintain the OS/software context — this is NOT general text
- For menu items and button labels: use concise imperative form
- For help text and descriptions: use natural explanatory language
- For error messages: clear, actionable, respectful tone
- CRITICAL: every natural-language string must come back written in ${targetLang}. NEVER return the source text in English (or any other source language) — copying the input is a failure, not an answer. If you are about to echo the input, translate it instead.
- Return ONLY a JSON array of objects, one per input string, in the same order as the input:
    {"index": <0-based position of that string in the input>, "text": "<translation written in ${targetLang}>"}
  "text" must never be empty.
- If a string must NOT be translated at all (brand names, code, identifiers, symbols), return its "text" unchanged — but never for an English sentence: sentences are always written in ${targetLang}.
- NEVER use Zawgyi encoding, and never write in another language's script — always use ${langInfo.script}.

Input is a JSON array of msgid strings to translate.`

  // Append glossary terms if available
  if (glossaryTerms && glossaryTerms.length > 0) {
    const glossaryLines = glossaryTerms
      .map(t => {
        let line = `  "${t.en}" → "${t.translated}"`
        if (t.note) line += ` (note: ${t.note})`
        return line
      })
      .join('\n')

    prompt += `\n\nGlossary (${glossaryTerms.length} terms) — use these exact translations consistently:\n${glossaryLines}`
  }

  return prompt
}

// ── Source-language detection ────────────────────────────────────────
//
// The model sometimes answers an English source string with that same English
// text. Storing it would mark an untranslated string as translated, so a
// returned value is only usable when it is genuinely written in the target
// language. The test is about the *source*: a string that is not English
// natural language (brand names, shell commands, locale identifiers) is
// allowed to come back unchanged, because keeping it is the correct result.

/** English function words. They almost never occur in a command or an identifier. */
const ENGLISH_FUNCTION_WORDS = new Set(
  ('the and of to in for with from into on at by as is are was were be been being a an no not ' +
    'this that these those it its or if when where which what who why how all any some more most ' +
    'other only also than then there here they them their our your you we can will would should ' +
    'must may do does did have has had after before while about because until under over out up ' +
    'down so such').split(/\s+/),
)

/**
 * Frequent English UI words. Two of them (or one, in a one-word string) mean
 * the source is an English label or sentence that has to be translated.
 */
const ENGLISH_UI_WORDS = new Set(
  ('error errors failed failure unsuccessful success successfully invalid valid permission denied ' +
    'access allowed refuse refused option options combination file files folder directory ' +
    'directories path name names user users group groups account password login logout log ' +
    'system settings configuration configure install installed installing remove removed uninstall ' +
    'update updated updates upgrade upgraded new old add added create created delete deleted edit ' +
    'edited start started stop stopped restart reboot shutdown suspend hibernate power off close ' +
    'closed window windows open opened search found missing unknown default change changed save ' +
    'saved cancel confirm retry again already unable cannot enough space disk memory warning ' +
    'information message messages kernel panic string keyboard mouse network server client ' +
    'version package packages repository daemon service services process processes command ' +
    'commands terminal shell prompt select selected loading waiting please help about').split(/\s+/),
)

/** Tokens that stay as they are, so they never count as English prose. */
const TECHNICAL_SOURCE_WORDS = new Set(
  ('sudo apt repo grub x11 wayland ext4 btrfs lvm dhcp dns ssh vpn tcp udp systemd dbus ' +
    'pulseaudio pipewire apparmor firefox thunderbird libreoffice snap snapd flatpak docker ' +
    'canonical debian gnome kde xfce linux').split(/\s+/),
)

/** Language names: "S'gaw Karen" is not an English sentence. */
const LANGUAGE_NAME_WORDS = new Set(
  ('karen shan mon burmese myanmar english thai lao korean japanese chinese vietnamese tamil ' +
    'hindi arabic french german spanish portuguese russian italian dutch polish turkish urdu ' +
    'bangla bengali khmer').split(/\s+/),
)

/**
 * Targets this tool ships with that are not written in the Latin script, so a
 * pure-ASCII answer for them is the model writing English. Unknown codes are
 * left out: a future Latin-script target must not be rejected by this rule.
 */
const NON_LATIN_TARGETS = new Set(['my', 'shn', 'mnw', 'ksw'])

/**
 * English-looking words of a source string, with protected tokens (printf
 * specs, locales, markup, bare language codes) removed first so an identifier
 * such as `en_US` cannot be mistaken for prose.
 */
export function sourceWordList(msgid: string): string[] {
  if (!msgid) return []
  let masked = msgid
  for (const token of extractProtectedTokens(msgid)) {
    masked = masked.split(token).join(' ')
  }
  return masked
    .replace(/[^A-Za-z]+/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2)
}

/**
 * True when `msgid` is English natural language that has to be translated —
 * a sentence, a label, an error message. False for brand names, shell
 * commands, locale identifiers and other strings whose correct translation
 * really is the original text.
 */
export function isEnglishProse(msgid: string): boolean {
  const words = sourceWordList(msgid)
  if (words.length === 0) return false

  const lower = words.map(w => w.toLowerCase())
  if (lower.some(w => ENGLISH_FUNCTION_WORDS.has(w))) return true

  const uiHits = lower.filter(
    w => ENGLISH_UI_WORDS.has(w) && !TECHNICAL_SOURCE_WORDS.has(w) && !LANGUAGE_NAME_WORDS.has(w),
  ).length
  if (uiHits >= 2) return true

  return words.length === 1 && uiHits === 1
}

/** Case- and trailing-punctuation-insensitive comparison used to spot a copy. */
function normalizeForEcho(s: string): string {
  return s.trim().replace(/\s+/g, ' ').replace(/[.!?…,:;]+$/g, '').toLowerCase()
}

/**
 * Checks if a string contains Myanmar (Burmese) Unicode script characters (U+1000-U+109F).
 */
function hasMyanmarScript(str: string): boolean {
  return /[\u1000-\u109F]/.test(str)
}

/**
 * Checks if a string contains Shan Unicode script characters (U+A900-U+A9FF).
 */
function hasShanScript(str: string): boolean {
  return /[\uA900-\uA9FF]/.test(str)
}

/**
 * Checks if a string contains Mon Unicode script characters (U+AA00-U+AAFF).
 */
function hasMonScript(str: string): boolean {
  return /[\uAA00-\uAAFF]/.test(str)
}

/**
 * Checks if a string contains S'gaw Karen Unicode script characters.
 * S'gaw Karen uses characters in the Shan + Mon Unicode ranges.
 */
function hasKarenScript(str: string): boolean {
  return /[\uA900-\uA9FF]/.test(str) || /[\uAA00-\uAAFF]/.test(str)
}

/**
 * Detects whether the translated text uses the script expected for the target language.
 * Returns true when the translation contains characters from the target script.
 * @param translated - The translated string
 * @param langCode - The target language code (my, shn, mnw, ksw)
 */
function detectTargetScript(translated: string, langCode: string): boolean {
  if (!translated) return false
  switch (langCode) {
    case 'my': return hasMyanmarScript(translated)
    case 'shn': return hasShanScript(translated)
    case 'mnw': return hasMonScript(translated)
    case 'ksw': return hasKarenScript(translated)
    default: return false
  }
}

/** True when the model answered with the source text itself. */
export function isSourceEcho(msgid: string, translated: string): boolean {
  return normalizeForEcho(msgid) === normalizeForEcho(translated)
}

/** True when every character of `s` is 7-bit ASCII. */
function isAsciiOnly(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return !/[^\x00-\x7F]/.test(s)
}

/**
 * Checks if a string contains characters from foreign scripts that are
 * incompatible with the target languages (Myanmar, Shan, Mon, S'gaw Karen).
 * Specifically detects Japanese (hiragana/katakana), Korean (Hangul), and
 * CJK Unified Ideographs which should never appear in translations for these
 * indigenous Ubuntu languages.
 *
 * This is separate from the target-script check because we want to allow
 * legitimate non-Latin translations (e.g., Myanmar script for Shan target)
 * while rejecting contamination from completely different writing systems.
 */
function hasForeignScriptContamination(translated: string): boolean {
  // Japanese Hiragana: U+3040-U+309F
  const hasJapaneseHiragana = /[\u3040-\u309F]/.test(translated)
  // Japanese Katakana: U+30A0-U+30FF
  const hasJapaneseKatakana = /[\u30A0-\u30FF]/.test(translated)
  // Korean Hangul (syllables): U+AC00-U+D7AF
  const hasKoreanHangul = /[\uAC00-\uD7AF]/.test(translated)
  // CJK Unified Ideographs: U+4E00-U+9FFF
  const hasCJKIdeographs = /[\u4E00-\u9FFF]/.test(translated)

  return hasJapaneseHiragana || hasJapaneseKatakana || hasKoreanHangul || hasCJKIdeographs
}

/**
 * True when the translation for a non-Latin target language contains
 * characters from a foreign script that is incompatible with the target
 * languages. This detects mixed-script contamination (e.g. Burmese + Japanese)
 * without requiring every character to belong to the target script.
 *
 * For Latin-script targets, this check is not applied (returns false so as not
 * to interfere with Latin-target validation).
 */
function hasIncompatibleScript(translated: string, langCode: string): boolean {
  // For non-Latin targets, check for foreign script contamination
  if (NON_LATIN_TARGETS.has(langCode)) {
    return hasForeignScriptContamination(translated)
  }
  // For Latin-script targets, no incompatible script check
  return false
}



export interface SlotVerdict {
  usable: boolean
  /** Human-readable reason the string must stay pending. */
  reason?: string
  /** True when the model answered in the source language instead of the target. */
  language?: boolean
}

/**
 * Decide whether one model output may be stored as the translation of `msgid`.
 *
 * Empty output is never usable. When the source is English prose the output
 * must actually be in the target language: an exact copy of the source, or
 * plain ASCII for a target that is not written in the Latin script, means the
 * model answered in English — the string stays pending for a retry instead of
 * being marked translated.
 */
export function judgeSlot(msgid: string, translated: string, langCode: string): SlotVerdict {
  if (translated.trim().length === 0) {
    return { usable: false, reason: 'the model returned an empty translation' }
  }
  if (!isEnglishProse(msgid)) return { usable: true }

  const langName = LANGUAGES[langCode]?.name || langCode
  if (isSourceEcho(msgid, translated)) {
    return {
      usable: false,
      language: true,
      reason: `the model returned the English source text instead of a ${langName} translation`,
    }
  }
  if (NON_LATIN_TARGETS.has(langCode) && (isAsciiOnly(translated) || hasIncompatibleScript(translated, langCode))) {
    return {
      usable: false,
      language: true,
      reason: `the model returned English text instead of a ${langName} translation`,
    }
  }
  return { usable: true }
}

// ── Batch translation ────────────────────────────────────────────────

export type BatchFailureKind = 'rate_limit' | 'error' | 'untranslated'

export interface BatchFailure {
  /** Position within the `texts` array passed to `translateBatch`. */
  index: number
  reason: string
  kind: BatchFailureKind
}

export interface BatchTranslateResult {
  /** One slot per input string, aligned with `texts`; `null` = no usable translation. */
  slots: (string | null)[]
  failures: BatchFailure[]
}

export interface TranslateBatchOptions {
  /** Strings per Gemini request. Smaller chunks stop one failure taking the batch with it. */
  chunkSize?: number
  /** Attempts per chunk before its remaining strings are reported as failed. */
  maxAttempts?: number
  attemptTimeoutMs?: number
  /** Whole-call budget; kept under the caller's HTTP timeout. */
  totalTimeoutMs?: number
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
}

/** An upstream failure that decides whether a chunk is worth retrying. */
class TranslationError extends Error {
  kind: BatchFailureKind
  transient: boolean

  constructor(message: string, kind: BatchFailureKind, transient: boolean) {
    super(message)
    // `target: es5` compiles `extends Error` down to a plain function call,
    // which leaves the instance without the right prototype — without this,
    // `err instanceof TranslationError` is always false and every transient
    // failure would be mistaken for a permanent one (or the reverse).
    Object.setPrototypeOf(this, TranslationError.prototype)
    this.name = 'TranslationError'
    this.kind = kind
    this.transient = transient
  }
}

/**
 * Classify an HTTP status from Gemini. 429 and the 503 "high demand" answer
 * are transient demand problems worth retrying; a 400/401 is not.
 */
function httpError(status: number, message: string): TranslationError {
  if (status === 429) {
    return new TranslationError('Rate limit reached. Please wait a moment and try again.', 'rate_limit', true)
  }
  if (status === 503) {
    return new TranslationError(
      'The translation service is under heavy demand. Please try again in a moment.',
      'rate_limit',
      true,
    )
  }
  if (status >= 500 || status === 408) {
    return new TranslationError(message || `Gemini API error (HTTP ${status})`, 'error', true)
  }
  return new TranslationError(message || `Gemini API error (HTTP ${status})`, 'error', false)
}

/** One Gemini call for a chunk of strings, returning the parsed JSON array. */
async function requestChunk(
  apiKey: string,
  systemPrompt: string,
  inputTexts: string[],
  targetLang: string,
  corrective: boolean,
  attemptTimeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const userText = [
    `Translate each string of the following JSON array into ${targetLang}.`,
    `Return a JSON array of objects: {"index": <position of the string in this input>, "text": "<translation written in ${targetLang}>"}.`,
    corrective
      ? `A previous attempt answered some strings with the English source text. That is wrong: every "text" must be written in ${targetLang}.`
      : null,
    `Input:\n${JSON.stringify(inputTexts)}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n')

  // No silent hangs: a stuck upstream call must surface as a failure the UI
  // can show, not as a spinner that never resolves.
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), attemptTimeoutMs)

  let response: Response
  try {
    response = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ parts: [{ text: userText }] }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 8192,
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  index: { type: 'INTEGER' },
                  text: { type: 'STRING' },
                },
                required: ['index', 'text'],
              },
            },
          },
        }),
      },
    )
  } catch (err) {
    if (controller.signal.aborted) {
      throw new TranslationError(
        `Gemini API timed out after ${Math.round(attemptTimeoutMs / 1000)}s. Please try again.`,
        'error',
        true,
      )
    }
    throw new TranslationError(
      err instanceof Error ? err.message : 'Gemini API request failed',
      'error',
      true,
    )
  } finally {
    clearTimeout(timeout)
  }

  if (!response.ok) {
    const error = await response.json().catch(() => ({}) as { error?: { message?: string } })
    throw httpError(response.status, error?.error?.message || response.statusText)
  }

  const data = await response.json()
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new TranslationError('Gemini returned an empty response. Please try again.', 'error', true)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new TranslationError('Gemini returned malformed output. Please try again.', 'error', true)
  }

  if (!Array.isArray(parsed)) {
    throw new TranslationError('Invalid response format from Gemini API', 'error', false)
  }
  return parsed
}

interface SlotOutcome {
  ok: boolean
  text?: string
  reason?: string
  language?: boolean
}

/**
 * Map one response onto the strings of this chunk.
 *
 * Results are keyed by the `index` the model returns (validated against this
 * request), never by array position, so a reordered or partial answer can
 * never land on the wrong source string. Strings the model skipped are
 * reported individually instead of discarding the answers that did arrive.
 */
function judgeChunk(
  items: unknown,
  requestPositions: number[],
  texts: string[],
  langCode: string,
): { applied: Array<[number, string]>; failed: Array<{ index: number; reason: string; language: boolean }> } {
  const outcome = new Map<number, SlotOutcome>()

  if (Array.isArray(items)) {
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue
      const pos = (raw as { index?: unknown }).index
      const text = (raw as { text?: unknown }).text
      if (typeof pos !== 'number' || !Number.isInteger(pos)) continue
      if (pos < 0 || pos >= requestPositions.length) continue

      const globalIndex = requestPositions[pos]
      const previous = outcome.get(globalIndex)
      if (previous?.ok) continue // already holding a usable translation

      if (typeof text !== 'string') {
        outcome.set(globalIndex, { ok: false, reason: 'the model returned a non-text value' })
        continue
      }
      const verdict = judgeSlot(texts[globalIndex], text, langCode)
      outcome.set(
        globalIndex,
        verdict.usable
          ? { ok: true, text }
          : { ok: false, reason: verdict.reason, language: verdict.language === true },
      )
    }
  }

  const applied: Array<[number, string]> = []
  const failed: Array<{ index: number; reason: string; language: boolean }> = []
  for (const pos of requestPositions) {
    const result = outcome.get(pos)
    if (result?.ok && typeof result.text === 'string') {
      applied.push([pos, result.text])
    } else {
      failed.push({
        index: pos,
        reason: result?.reason || 'the model did not return this string',
        language: result?.language === true,
      })
    }
  }
  return { applied, failed }
}

/**
 * Translate `texts` with Gemini, chunk by chunk, retrying what failed.
 *
 * Every input string gets its own outcome:
 * - a usable translation lands in its slot,
 * - anything else is reported in `failures` with the reason, so the caller can
 *   show it and let the user retry just those strings.
 *
 * A chunk that cannot be answered never stops the chunks after it, a transient
 * upstream error (429, 503, timeout, network) is retried with backoff, and a
 * chunk whose model output came back in English is retried once with an
 * explicit instruction to write in the target language.
 *
 * Indexes are positions within `texts`. Throws only when nothing can run at
 * all (missing API key).
 */
export async function translateBatch(
  texts: string[],
  targetLang: string,
  langCode: string,
  glossaryTerms?: GlossaryTerm[],
  options: TranslateBatchOptions = {},
): Promise<BatchTranslateResult> {
  const apiKey = process.env.GOOGLE_API_KEY
  if (!apiKey) {
    throw new Error('Google API key not configured. Set GOOGLE_API_KEY in environment.')
  }

  const chunkSize = Math.max(1, options.chunkSize ?? 5)
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3)
  const attemptTimeoutMs = options.attemptTimeoutMs ?? 45_000
  const totalTimeoutMs = options.totalTimeoutMs ?? 80_000
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))

  const systemPrompt = buildSystemPrompt(targetLang, langCode, glossaryTerms)
  const slots: (string | null)[] = texts.map(() => null)
  const failures: BatchFailure[] = []
  const deadline = Date.now() + totalTimeoutMs

  const chunks: number[][] = []
  for (let i = 0; i < texts.length; i += chunkSize) {
    chunks.push(Array.from({ length: Math.min(chunkSize, texts.length - i) }, (_, k) => i + k))
  }

  for (const chunk of chunks) {
    let pending = chunk
    let corrective = false
    let lastTransport: TranslationError | null = null
    const pendingReasons = new Map<number, { reason: string; language: boolean }>()

    for (let attempt = 1; attempt <= maxAttempts && pending.length > 0; attempt++) {
      if (attempt > 1) {
        if (Date.now() >= deadline) break
        await sleep(400 * 2 ** (attempt - 2))
      }
      if (Date.now() >= deadline) break

      let items: unknown
      try {
        items = await requestChunk(
          apiKey,
          systemPrompt,
          pending.map(p => texts[p]),
          targetLang,
          corrective,
          attemptTimeoutMs,
          fetchImpl,
        )
      } catch (err) {
        const failure =
          err instanceof TranslationError
            ? err
            : new TranslationError(
                err instanceof Error ? err.message : 'Translation request failed',
                'error',
                true,
              )
        if (!failure.transient) {
          for (const position of pending) {
            failures.push({ index: position, reason: failure.message, kind: failure.kind })
          }
          pending = []
          lastTransport = null
          break
        }
        lastTransport = failure
        continue
      }

      lastTransport = null
      pendingReasons.clear()
      const verdict = judgeChunk(items, pending, texts, langCode)
      for (const [position, text] of verdict.applied) slots[position] = text
      corrective = verdict.failed.some(f => f.language)
      for (const failed of verdict.failed) {
        pendingReasons.set(failed.index, { reason: failed.reason, language: failed.language })
      }
      pending = verdict.failed.map(f => f.index)
    }

    for (const position of pending) {
      if (lastTransport) {
        failures.push({ index: position, reason: lastTransport.message, kind: lastTransport.kind })
      } else {
        const recorded = pendingReasons.get(position)
        failures.push({
          index: position,
          reason: recorded?.reason || 'the translation request ran out of time',
          kind: 'untranslated',
        })
      }
    }
  }

  return { slots, failures }
}

export interface QACheck {
  name: string
  passed: boolean
  detail: string
}

export interface QAResult {
  index: number
  msgid: string
  translated: string
  checks: QACheck[]
  passed: boolean
}

/**
 * Extract all printf-style format specifiers and i18n placeholders from a string.
 * Returns them in order of appearance.
 *
 * Covers: %s %d %f %u %c %e %g %o %x %p,
 * length modifiers (%ld %lld %hd %Lf %zu %td etc.),
 * flags/width/precision (%02d %-20s %.16s %.*s %+10.5f %#x),
 * named (%(name)s), positional (%1$s), escaped (%%).
 */
export function extractFormatSpecifiers(str: string): string[] {
  // eslint-disable-next-line no-control-regex
  const printfRegex = /%(?:%\$|\d+\$|\(.*?\))?[+#-0 *]*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh?|ll?|[Lqjzt])?[diouxXeEfFgGaAcspn%]/g
  const specifiers = str.match(printfRegex) || []
  // Filter out %% (literal percent) — it's not a data placeholder
  return specifiers.filter(s => s !== '%%')
}

/**
 * Compare format specifiers between source and translation.
 * Returns an object with missing, extra, orderMismatch, and whether they match.
 *
 * Order matters: printf-style specifiers are positional — %s %d is different
 * from %d %s.  Launchpad rejects translations where argument order changes.
 */
export function compareFormatSpecifiers(
  msgid: string,
  msgstr: string
): { missing: string[]; extra: string[]; orderMismatch: boolean; match: boolean } {
  const srcSpecs = extractFormatSpecifiers(msgid)
  const tgtSpecs = extractFormatSpecifiers(msgstr)

  const srcCounts = new Map<string, number>()
  for (const s of srcSpecs) srcCounts.set(s, (srcCounts.get(s) || 0) + 1)

  const tgtCounts = new Map<string, number>()
  for (const s of tgtSpecs) tgtCounts.set(s, (tgtCounts.get(s) || 0) + 1)

  const missing: string[] = []
  for (const [spec, count] of srcCounts) {
    const tgtCount = tgtCounts.get(spec) || 0
    if (tgtCount < count) {
      for (let i = 0; i < count - tgtCount; i++) missing.push(spec)
    }
  }

  const extra: string[] = []
  for (const [spec, count] of tgtCounts) {
    const srcCount = srcCounts.get(spec) || 0
    if (count > srcCount) {
      for (let i = 0; i < count - srcCount; i++) extra.push(spec)
    }
  }

  // Check positional order: each matched specifier must appear in the same
  // sequence.  We walk both lists in parallel, greedily matching specifiers
  // that exist in both.  If the remaining matched sequences differ, the
  // argument order has changed and Launchpad will reject the translation.
  let orderMismatch = false
  if (missing.length === 0 && extra.length === 0 && srcSpecs.length > 0) {
    const matchedSrc = srcSpecs.filter(s => tgtCounts.has(s))
    const matchedTgt = tgtSpecs.filter(s => srcCounts.has(s))
    if (matchedSrc.length !== matchedTgt.length ||
        matchedSrc.some((s, i) => s !== matchedTgt[i])) {
      orderMismatch = true
    }
  }

  return {
    missing,
    extra,
    orderMismatch,
    match: missing.length === 0 && extra.length === 0 && !orderMismatch,
  }
}

// ── Protected technical tokens ────────────────────────────────────────
//
// Language codes, locale identifiers, markup and placeholders must survive
// translation byte-for-byte. Prompt instructions alone are not enough, so
// these extractors give us something concrete to validate against.

/** printf specifiers including the literal `%%`. */
// eslint-disable-next-line no-control-regex
const PROTECTED_PRINTF_RE = /%(?:%\$|\d+\$|\(.*?\))?[+#-0 *]*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh?|ll?|[Lqjzt])?[diouxXeEfFgGaAcspn%]/g

/** `{name}`, `${name}` and `{{N}}` style placeholders. */
const BRACE_PLACEHOLDER_RE = /\$\{[^}]+\}|\{\{[^{}]+\}\}|\{[A-Za-z_][\w.]*\}/g

/** HTML/XML tags with attributes, plus named and numeric entities. */
const MARKUP_RE = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*?)?\/?>|&[A-Za-z][A-Za-z0-9]{1,31};|&#x?[0-9A-Fa-f]+;/g

/** Markdown inline code spans and link targets. */
const MARKDOWN_RE = /`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)/g

/**
 * Locale identifiers: en_US, en-GB, zh_CN, pt_BR, sr_Latn_RS.
 * The region/script segment must be capitalised, so ordinary snake_case words
 * such as `pkg_name` are not mistaken for locales.
 */
const LOCALE_RE = /\b[A-Za-z]{2,3}(?:_[A-Z]{2}|-[A-Z]{2}|_[A-Z][a-z]{3}|-[A-Z][a-z]{3})+\b/g

/** Standalone 2–3 letter tokens (candidate bare language codes). */
const BARE_TOKEN_RE = /(?<![A-Za-z0-9_])[A-Za-z]{2,3}(?![A-Za-z0-9_])/g

/** A source string that is nothing but a language/locale identifier, e.g. `ar`. */
const IDENTIFIER_ONLY_RE = /^[a-z]{2,3}(?:[_-][A-Za-z]{2,4})*$/

/** ISO 639-1 (two-letter) language codes. */
const LANGUAGE_CODES_2 = new Set(
  ('aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co cr cs cu cv cy ' +
    'da de dv dz ee el en eo es et eu fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu ' +
    'hy hz ia id ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky la lb ' +
    'lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny oc oj om ' +
    'or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv sw ' +
    'ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za zh zu').split(/\s+/),
)

/**
 * Three-letter codes we protect as bare tokens: the languages this tool targets
 * plus the codes that show up in Ubuntu PO metadata. An allowlist, not a
 * blocklist — three-letter codes collide with far more English words
 * (`the`, `cat`, `spa`, `fin`), so only codes we expect are ever matched.
 */
const LANGUAGE_CODES_3 = new Set([
  'shn', 'mnw', 'ksw', 'mya', 'mon', 'eng', 'mul', 'und', 'zxx',
  'ara', 'aze', 'bak', 'ben', 'ces', 'deu', 'ell', 'fas', 'fra', 'heb',
  'hin', 'ind', 'ita', 'jpn', 'khm', 'kor', 'lao', 'nld', 'pol', 'por',
  'pus', 'ron', 'rus', 'san', 'snd', 'swe', 'tam', 'tat', 'tel', 'tha',
  'tur', 'ukr', 'vie', 'yid', 'zho', 'zul', 'kmr',
])

/**
 * Language codes that are also everyday English words or abbreviations.
 * Inside a sentence a bare `my`, `is`, `to` or `Mr.` is almost always English,
 * so it is left to the translator. They are still protected when the whole
 * source string is just the identifier (see `IDENTIFIER_ONLY_RE`).
 *
 * Skipping these is deliberate: a false "preserve this token" flag would block
 * a human from confirming a perfectly good translation.
 */
const CODE_ENGLISH_COLLISIONS = new Set([
  'am', 'an', 'as', 'be', 'ca', 'co', 'el', 'en', 'es', 'et', 'he', 'hi',
  'id', 'ii', 'is', 'it', 'iv', 'la', 'md', 'me', 'mr', 'ms', 'mt', 'my',
  'na', 'ne', 'no', 'or', 'pa', 'sa', 'so', 'st', 'ta', 'te', 'ti', 'to',
  'us',
])

function matchAll(str: string, re: RegExp): string[] {
  re.lastIndex = 0
  return str.match(re) || []
}

/** True when a bare token is a language code we must preserve. */
function isProtectableCode(token: string, identifierOnly: boolean): boolean {
  const code = token.toLowerCase()
  const isCode = code.length === 2 ? LANGUAGE_CODES_2.has(code) : LANGUAGE_CODES_3.has(code)
  if (!isCode) return false
  if (identifierOnly || code.length === 3) return true
  return !CODE_ENGLISH_COLLISIONS.has(code)
}

/**
 * Every token in `msgid` that must appear unchanged in the translation:
 * printf specifiers, brace placeholders, HTML/XML markup, Markdown code and
 * link targets, locale identifiers, and bare language codes.
 */
export function extractProtectedTokens(msgid: string): string[] {
  if (!msgid) return []
  const tokens: string[] = [
    ...matchAll(msgid, PROTECTED_PRINTF_RE),
    ...matchAll(msgid, BRACE_PLACEHOLDER_RE),
    ...matchAll(msgid, MARKUP_RE),
    ...matchAll(msgid, MARKDOWN_RE),
    ...matchAll(msgid, LOCALE_RE),
  ]

  // Blank out locales so their parts are not also collected as bare codes.
  let masked = msgid
  for (const locale of matchAll(msgid, LOCALE_RE)) {
    masked = masked.split(locale).join(' '.repeat(locale.length))
  }

  const identifierOnly = IDENTIFIER_ONLY_RE.test(msgid.trim())
  for (const token of matchAll(masked, BARE_TOKEN_RE)) {
    if (isProtectableCode(token, identifierOnly)) tokens.push(token)
  }

  return tokens
}

function countTokens(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const t of tokens) counts.set(t, (counts.get(t) || 0) + 1)
  return counts
}

/**
 * Compare protected tokens between source and translation.
 * Returns tokens dropped by the translation and tokens invented by it.
 */
export function compareProtectedTokens(
  msgid: string,
  msgstr: string,
): { missing: string[]; extra: string[] } {
  const src = countTokens(extractProtectedTokens(msgid))
  const tgt = countTokens(extractProtectedTokens(msgstr))

  const missing: string[] = []
  for (const [token, count] of src) {
    const have = tgt.get(token) || 0
    for (let i = 0; have + i < count; i++) missing.push(token)
  }

  const extra: string[] = []
  for (const [token, count] of tgt) {
    const have = src.get(token) || 0
    for (let i = have; i < count; i++) extra.push(token)
  }

  return { missing, extra }
}

/**
 * Single validation entry point used before a translation is accepted, edited
 * or exported. Returns a human-readable reason the draft must be reviewed, or
 * `null` when the translation is safe to keep.
 *
 * Format-specifier problems come first so existing messages stay stable;
 * protected-token problems are appended.
 */
export function describeTranslationIssues(msgid: string, msgstr: string): string | null {
  if (!msgstr || msgstr.trim().length === 0) return null

  const parts: string[] = []
  const fmt = compareFormatSpecifiers(msgid, msgstr)
  if (fmt.missing.length > 0) parts.push(`Missing: ${fmt.missing.join(', ')}`)
  if (fmt.extra.length > 0) parts.push(`Extra: ${fmt.extra.join(', ')}`)
  if (fmt.orderMismatch) parts.push('Placeholder order changed')

  const covered = new Set([...fmt.missing, ...fmt.extra])
  const { missing, extra } = compareProtectedTokens(msgid, msgstr)
  const missingOther = missing.filter(t => !covered.has(t))
  const extraOther = extra.filter(t => !covered.has(t))
  if (missingOther.length > 0) parts.push(`Preserve: ${missingOther.join(', ')}`)
  if (extraOther.length > 0) parts.push(`Unexpected: ${extraOther.join(', ')}`)

  return parts.length > 0 ? parts.join('; ') : null
}

/** Format errors for a whole applied batch, keyed by entry index. */
export function collectTranslationIssues(
  batch: Array<{ index: number; msgid: string }>,
  translationMap: Map<number, string>,
): Record<number, string> {
  const errors: Record<number, string> = {}
  for (const entry of batch) {
    const translated = translationMap.get(entry.index)
    if (translated === undefined) continue
    const issue = describeTranslationIssues(entry.msgid, translated)
    if (issue) errors[entry.index] = issue
  }
  return errors
}

export function verifyTranslation(
  msgid: string,
  translated: string,
  index: number
): QAResult {
  const checks: QACheck[] = []

  // Check 1: Format specifier integrity (printf-style + i18n placeholders)
  const { missing, extra, orderMismatch, match } = compareFormatSpecifiers(msgid, translated)
  // Also check {{N}} positional placeholders used in some i18n frameworks
  const srcBrace: string[] = msgid.match(/\{\{\d+\}\}/g) || []
  const tgtBrace: string[] = translated.match(/\{\{\d+\}\}/g) || []
  const missingBrace = srcBrace.filter(p => !tgtBrace.includes(p))
  const extraBrace = tgtBrace.filter(p => !srcBrace.includes(p))
  // Also check %(name)s named placeholders
  const srcNamed: string[] = msgid.match(/%\([^)]+\)[a-z]/g) || []
  const tgtNamed: string[] = translated.match(/%\([^)]+\)[a-z]/g) || []
  const missingNamed = srcNamed.filter(p => !tgtNamed.includes(p))
  const extraNamed = tgtNamed.filter(p => !srcNamed.includes(p))

  const allMissing = [...missing, ...missingBrace, ...missingNamed]
  const allExtra = [...extra, ...extraBrace, ...extraNamed]
  const allMatch = match && missingBrace.length === 0 && extraBrace.length === 0 &&
                   missingNamed.length === 0 && extraNamed.length === 0

  let formatDetail = 'OK'
  if (!allMatch) {
    const parts: string[] = []
    if (allMissing.length) parts.push(`Missing: ${allMissing.join(', ')}`)
    if (allExtra.length) parts.push(`Extra: ${allExtra.join(', ')}`)
    if (orderMismatch) parts.push('Placeholder argument order changed')
    formatDetail = parts.join('; ')
  }

  checks.push({
    name: 'Format Specifiers',
    passed: allMatch,
    detail: formatDetail,
  })

  // Check 1b: protected technical tokens (language codes, locales, markup)
  const { missing: missingTokens, extra: extraTokens } = compareProtectedTokens(msgid, translated)
  const tokenIssues: string[] = []
  if (missingTokens.length > 0) tokenIssues.push(`Dropped: ${missingTokens.join(', ')}`)
  if (extraTokens.length > 0) tokenIssues.push(`Added: ${extraTokens.join(', ')}`)
  checks.push({
    name: 'Protected Tokens',
    passed: tokenIssues.length === 0,
    detail: tokenIssues.length > 0 ? tokenIssues.join('; ') : 'OK',
  })

  // Check 2: Mnemonic underscore integrity
  const srcMnemonics: string[] = msgid.match(/_[A-Za-z]/g) || []
  const tgtMnemonics: string[] = translated.match(/_[A-Za-z]/g) || []
  const missingMnemonics = srcMnemonics.filter(m => !tgtMnemonics.includes(m))
  const extraMnemonics = tgtMnemonics.filter(m => !srcMnemonics.includes(m))
  const mnemonicsMatch = missingMnemonics.length === 0 && extraMnemonics.length === 0

  let mnemonicDetail = 'OK'
  if (!mnemonicsMatch) {
    const parts: string[] = []
    if (missingMnemonics.length) parts.push(`Missing: ${missingMnemonics.join(', ')}`)
    if (extraMnemonics.length) parts.push(`Extra: ${extraMnemonics.join(', ')}`)
    mnemonicDetail = parts.join('; ')
  }

  checks.push({
    name: 'Mnemonic Underscores',
    passed: mnemonicsMatch,
    detail: mnemonicDetail,
  })

  // Check 3: Newline count
  const srcNewlines = (msgid.match(/\n/g) || []).length
  const tgtNewlines = (translated.match(/\n/g) || []).length
  checks.push({
    name: 'Newline Count',
    passed: srcNewlines === tgtNewlines,
    detail: `Source: ${srcNewlines}, Target: ${tgtNewlines}`,
  })

  // Check 4: Non-empty
  checks.push({
    name: 'Non-Empty',
    passed: translated.trim().length > 0,
    detail: translated.trim() ? 'OK' : 'Translation is empty',
  })

  // Check 5: Length ratio
  if (msgid) {
    const ratio = translated.length / msgid.length
    checks.push({
      name: 'Length Ratio',
      passed: ratio >= 0.3 && ratio <= 4.0,
      detail: `Ratio: ${ratio.toFixed(1)}x`,
    })
  }

  return {
    index,
    msgid,
    translated,
    checks,
    passed: checks.every(c => c.passed),
  }
}
