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

export type ValidatedTranslationValue = string | { msgstr: string; msgstr_plural: string[] }

export interface BatchValidationResult {
  ok: boolean
  error?: string
  translationMap?: Map<number, ValidatedTranslationValue>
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
  /**
   * Required number of plural forms, keyed by entry index. A plural result
   * whose `translated_plural` array does not have exactly this many non-empty
   * strings is never applied — it is reported through `failedIndexes` in
   * partial mode, or rejected with an error in strict mode.
   */
  requiredPluralForms?: Map<number, number>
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
  const requiredPluralForms = options.requiredPluralForms

  if (!response || !Array.isArray(response)) {
    return { ok: false, error: 'Invalid translation response: expected an array' }
  }

  for (const t of response) {
    if (!t || typeof t !== 'object' || typeof (t as { index?: unknown }).index !== 'number' || typeof (t as { translated?: unknown }).translated !== 'string') {
      return { ok: false, error: 'Invalid translation result object: each result must have numeric index and string translated' }
    }
    const plural = (t as { translated_plural?: unknown }).translated_plural
    if (plural !== undefined) {
      if (!Array.isArray(plural) || plural.some(v => typeof v !== 'string')) {
        return { ok: false, error: `Invalid translation result object: translated_plural for index ${(t as { index: number }).index} must be a string array` }
      }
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

  const translationMap = new Map<number, ValidatedTranslationValue>()
  const failedIndexes: number[] = []

  for (const t of response as Array<{ index: number; translated: string; translated_plural?: string[] }>) {
    const hasPlural = Array.isArray(t.translated_plural)
    if (hasPlural) {
      const forms = t.translated_plural as string[]
      const required = requiredPluralForms?.get(t.index)
      const incomplete =
        forms.length === 0 ||
        forms.some(f => typeof f !== 'string' || f.trim().length === 0) ||
        (required !== undefined && forms.length !== required)
      if (incomplete) {
        const detail = required !== undefined
          ? `Plural translation for index ${t.index} has ${forms.length} form(s); expected ${required} non-empty form(s).`
          : `Empty plural translation for index ${t.index}.`
        if (!allowPartial) {
          return { ok: false, error: `${detail} No translations applied.` }
        }
        failedIndexes.push(t.index)
        continue
      }
      translationMap.set(t.index, { msgstr: t.translated || forms[0], msgstr_plural: forms })
      continue
    }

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

/**
 * Requirements that go beyond the generic rules, for targets whose *language* is easy to confuse with a neighbour. S'gaw Karen shares the
 * Myanmar Unicode block with Burmese, so "write in ${script}" alone does not
 * tell the model which language to write — these rules do.
 */
const LANGUAGE_RULES: Record<string, string[]> = {
  ksw: [
    "The translation MUST be in the S'gaw Karen language itself. Burmese, Shan, Mon or any other Myanmar-script language is WRONG for this target even though their characters share the same Unicode block — a Burmese sentence is not a S'gaw Karen translation.",
    "Write natural, idiomatic S'gaw Karen with SVO word order; use S'gaw Karen letters such as ၡ ၢ ၣ ၤ where S'gaw Karen requires them.",
    'NEVER return the English source text unchanged, and NEVER substitute English prose for a translation — every natural-language string comes back written in S\'gaw Karen.',
    'Preserve established English technical and product names (Ubuntu, GNOME, sudo, PipeWire …) in English where that is the established form.',
    'Preserve every placeholder, format specifier, HTML tag, mnemonic underscore and newline exactly as in the source.',
    "Do not invent unfamiliar or pseudo-S'gaw letter forms, never mix Burmese words or particles into a S'gaw Karen sentence, and never fall back to Burmese or English — use genuine S'gaw Karen wording.",
  ],
}

export function buildSystemPrompt(
  targetLang: string,
  langCode: string,
  glossaryTerms?: GlossaryTerm[],
): string {
  const langInfo = LANGUAGES[langCode] || LANGUAGES.my
  const languageRules = LANGUAGE_RULES[langCode]
  const languageRulesBlock = languageRules
    ? `\n${langInfo.name} (${langCode}) specific requirements:\n${languageRules
        .map(rule => `- ${rule}`)
        .join('\n')}\n`
    : ''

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
- Short UI labels and standalone English words (e.g. "Suspend", "Quit", "Apply") are natural-language text and must still be translated into ${targetLang}. Leave a single word unchanged ONLY when it is a brand/product name, command, identifier, acronym, or protected technical term.
- For help text and descriptions: use natural explanatory language
- For error messages: clear, actionable, respectful tone
- CRITICAL: every natural-language string must come back written in ${targetLang}. NEVER return the source text in English (or any other source language) — copying the input is a failure, not an answer. If you are about to echo the input, translate it instead.
- Return ONLY a JSON array of objects, one per input string, in the same order as the input:
    {"index": <0-based position of that string in the input>, "text": "<translation written in ${targetLang}>"}
  "text" must never be empty.
- If a string must NOT be translated at all (brand names, code, identifiers, symbols), return its "text" unchanged — but never for an English sentence: sentences are always written in ${targetLang}.
- NEVER use Zawgyi encoding, and never write in another language's script — always use ${langInfo.script}.
- Do not mix characters from other scripts into the translation. Latin-script technical terms, product names, placeholders and punctuation may appear inside the translation, but the natural-language text must be written in ${langInfo.script}.
${languageRulesBlock}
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
    'commands terminal shell prompt select selected loading waiting please help about ' +
    'quit enable disable apply done back next previous rename reset move view volume theme ' +
    'language browse connect disconnect properties restore favorite format history image info ' +
    'minimize maximize media plugin photo recent security sound text trash video startup ' +
    'software hardware graphics display document notification copy cut paste undo redo icon ' +
    'font menu exit import export').split(/\s+/),
)

/**
 * Tokens that stay as they are, so they never count as English prose. This is
 * an allowlist of Ubuntu/Linux technical terms and product/brand names, not a
 * list of labels that need translating. Keeping it separate from
 * `ENGLISH_UI_WORDS` is what lets any other standalone English word be treated
 * as translatable instead of depending on a manually maintained label list.
 */
const TECHNICAL_SOURCE_WORDS = new Set(
  ('sudo apt repo grub x11 xorg wayland ext4 btrfs zfs lvm luks dhcp dns ssh vpn tcp udp ip ' +
    'http https ftp smtp systemd init dbus pulseaudio pipewire alsa apparmor selinux ' +
    'firefox thunderbird libreoffice snap snapd flatpak docker podman canonical debian gnome kde ' +
    'xfce mate cinnamon lxqt linux unix posix gnu python gtk qt opengl vulkan cuda ppa ' +
    'ubuntu launchpad nautilus rhythmbox gimp vlc inkscape blender gedit evolution transmission ' +
    'shotwell cheese brasero remmina dejavu noto wifi git node npm pip curl').split(/\s+/),
)

/** Language names: "S'gaw Karen" is not an English sentence. */
const LANGUAGE_NAME_WORDS = new Set(
  ('karen gaw shan mon burmese myanmar english thai lao korean japanese chinese vietnamese tamil ' +
    'hindi arabic french german spanish portuguese russian italian dutch polish turkish urdu ' +
    'bangla bengali khmer').split(/\s+/),
)

/** First word of a shell command or CLI invocation, never prose. */
const SHELL_COMMAND_WORDS = new Set(
  ('sudo apt apt-get aptitude dpkg snap snapd flatpak systemctl service ls cd pwd echo cat grep ' +
    'egrep awk sed rm cp mv chmod chown mkdir rmdir ps kill pkill su man tar zip unzip curl wget ' +
    'ssh scp ping ip mount umount git make cmake gcc g++ python python3 node npm yarn pip ' +
    'docker podman').split(/\s+/),
)

/** Known product/technical phrases whose correct translation is unchanged. */
const PROTECTED_SOURCE_PHRASES = new Set([
  "s'gaw karen",
  'gnome shell',
  'gnome terminal',
  'gnome classic',
  'gnome flashback',
  'kde plasma',
  'ubuntu software',
  'ubuntu one',
  'ubuntu mate',
  'ubuntu studio',
  'ubuntu budgie',
  'ubuntu kylin',
  'x11 forwarding',
  'gnu/linux',
  'software updater',
])

/** Normalise a source phrase for phrase/glossary matching. */
function normalizeSourcePhrase(s: string): string {
  return s.trim().replace(/\s+/g, ' ').replace(/[.!?…,:;]+$/g, '').toLowerCase()
}

/** Remove protected tokens before looking for English words. */
function maskProtectedTokens(str: string): string {
  let masked = str
  for (const token of extractProtectedTokens(str)) {
    masked = masked.split(token).join(' ')
  }
  return masked
}

/** A token that is technical/brand/acronym/identifier rather than UI prose. */
function isProtectedSourceWord(word: string): boolean {
  const lower = word.toLowerCase()
  if (
    TECHNICAL_SOURCE_WORDS.has(lower) ||
    LANGUAGE_NAME_WORDS.has(lower)
  ) {
    return true
  }
  // Short all-caps labels are acronyms/product codes (OK, USB, DNS, SSH...).
  if (/^[A-Z]{2,6}$/.test(word)) return true
  // camelCase tokens (LibreOffice, PulseAudio, iPhone...) are product names.
  if (/[a-z][A-Z]/.test(word.slice(1))) return true
  return false
}

/** True for an ordinary English alphabetic word (not an acronym/code). */
function looksLikeEnglishWord(word: string): boolean {
  if (!/^[A-Za-z]+$/.test(word)) return false
  if (word.length < 2 || word.length > 24) return false
  return /[aeiouy]/i.test(word)
}

/** Shell command lines, paths, options and snippets are not UI prose. */
function looksLikeShellCommandOrPath(msgid: string): boolean {
  const trimmed = msgid.trim()
  if (!trimmed) return false
  if (/^(?:\.{0,2}\/|\/|--?[A-Za-z]|[A-Za-z]:\\)/.test(trimmed)) return true
  if (/[|;&`]|\$\(/.test(trimmed)) return true
  const parts = trimmed.split(/\s+/)
  const first = parts[0].toLowerCase()
  if (!SHELL_COMMAND_WORDS.has(first)) return false
  // A capitalised invocation like "Mount", "Kill", "Service" or the acronym
  // "IP" in "IP addresses, comma separated" is a UI label, not a shell
  // command. Only lowercase or non-letter invocations are treated as commands.
  return parts[0] === first || !/^[A-Za-z]+$/.test(parts[0])
}

/**
 * A whole source string that is just a URL, domain name, email address or
 * other whitespace-free technical locator should be preserved verbatim. A
 * URL embedded in an English sentence does not make that sentence literal.
 */
function looksLikeUrlOrAddress(msgid: string): boolean {
  const trimmed = msgid.trim()
  if (!trimmed || /\s/.test(trimmed)) return false
  return (
    /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+$/i.test(trimmed) ||
    /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(trimmed) ||
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)
  )
}

/** True when the source carries a versioned/underscored identifier like X11 or en_US. */
function sourceHasTechnicalIdentifier(msgid: string): boolean {
  const masked = maskProtectedTokens(msgid)
  return (
    /\b[A-Za-z][A-Za-z0-9_]*\d[A-Za-z0-9_]*\b/.test(masked) ||
    /\b[A-Za-z]+_[A-Za-z0-9_]+\b/.test(masked) ||
    /(?:^|\s)-{1,2}[A-Za-z]/.test(masked)
  )
}

/** English-looking words of a source string, with protected tokens removed first. */
export function sourceWordList(msgid: string): string[] {
  if (!msgid) return []
  return maskProtectedTokens(msgid)
    .replace(/[^A-Za-z]+/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2)
}

function findGlossaryTerm(
  msgid: string,
  glossaryTerms?: GlossaryTerm[],
): GlossaryTerm | null {
  if (!glossaryTerms || glossaryTerms.length === 0) return null
  const key = normalizeSourcePhrase(msgid)
  for (const term of glossaryTerms) {
    if (!term || typeof term.en !== 'string') continue
    if (normalizeSourcePhrase(term.en) === key) return term
  }
  return null
}

export interface EnglishProseContext {
  langCode?: string
  glossaryTerms?: GlossaryTerm[]
}

/**
 * Approved glossary decision, when one exists: true means the glossary gives
 * a different target form (so the source has to be translated), false means
 * the approved target is identical to the source (leaving it unchanged is
 * correct), and null means there is no usable glossary decision.
 */
function glossaryTranslationRequirement(
  msgid: string,
  glossaryTerms?: GlossaryTerm[],
): boolean | null {
  const glossaryTerm = findGlossaryTerm(msgid, glossaryTerms)
  if (!glossaryTerm) return null
  const target = glossaryTerm.translated.trim()
  if (target.length === 0) return null
  return normalizeSourcePhrase(target) !== normalizeSourcePhrase(msgid)
}

/**
 * True when `msgid` is English natural language that has to be translated —
 * a sentence, a label, an error message, or a standalone English UI word.
 * False for brand names, product names, shell commands, locale identifiers
 * and other strings whose correct translation really is the original text.
 *
 * Short labels no longer depend on being present in a fixed word list: any
 * standalone alphabetic English word that is not a protected technical term,
 * acronym, product name or command is treated as translatable. Glossary
 * context overrides the heuristic when an approved target form exists.
 */
export function isEnglishProse(
  msgid: string,
  context: EnglishProseContext | GlossaryTerm[] = {},
): boolean {
  if (!msgid) return false

  const glossaryTerms = Array.isArray(context) ? context : context.glossaryTerms
  const glossaryDecision = glossaryTranslationRequirement(msgid, glossaryTerms)
  if (glossaryDecision !== null) return glossaryDecision

  if (looksLikeShellCommandOrPath(msgid)) return false
  if (looksLikeUrlOrAddress(msgid)) return false
  if (PROTECTED_SOURCE_PHRASES.has(normalizeSourcePhrase(msgid))) return false

  const trimmed = msgid.trim()
  // Standalone English words that also collide with language codes (`no`,
  // `to`, `is`, ...) are UI labels, not literal identifiers.
  const trimmedLower = trimmed.toLowerCase()
  if (ENGLISH_FUNCTION_WORDS.has(trimmedLower) || ENGLISH_UI_WORDS.has(trimmedLower)) {
    return true
  }

  const exactTokens = extractProtectedTokens(trimmed)
  const isExactProtectedToken = exactTokens.length === 1 && exactTokens[0] === trimmed

  const words = sourceWordList(msgid)
  if (words.length === 0) return false

  const lower = words.map(w => w.toLowerCase())
  if (lower.some(w => ENGLISH_FUNCTION_WORDS.has(w))) return true

  // A whole language/locale/technical token like `ar` or `en_US` stays
  // literal, but an ordinary single English word (including collisions such
  // as `no`) is still prose that has to be translated.
  if (isExactProtectedToken && !(words.length === 1 && ENGLISH_UI_WORDS.has(lower[0]))) {
    return false
  }

  const protectedFlags = words.map(w => isProtectedSourceWord(w))
  if (protectedFlags.every(Boolean)) return false

  const nonProtected = words.filter((_, i) => !protectedFlags[i])
  const uiHits = lower.filter(
    (w, i) => !protectedFlags[i] && ENGLISH_UI_WORDS.has(w),
  ).length
  if (uiHits >= 2) return true

  if (sourceHasTechnicalIdentifier(msgid) && words.length <= 2) return false

  if (words.length === 1) {
    if (uiHits === 1) return true
    return looksLikeEnglishWord(words[0])
  }

  // Short labels/status phrases with at least one recognized UI action.
  if (uiHits >= 1) return true

  // Other short 2–3 word labels made only of ordinary English words.
  if (words.length <= 3 && nonProtected.length > 0 && nonProtected.every(looksLikeEnglishWord)) {
    return true
  }

  // Comma-separated descriptions such as "IP addresses, comma separated" can
  // be longer than a short label and start with a technical acronym, so they
  // do not match the rules above even though they are natural-language text.
  if (
    /,/.test(msgid) &&
    nonProtected.length >= 2 &&
    nonProtected.every(looksLikeEnglishWord)
  ) {
    return true
  }

  return false
}

/**
 * True when a whole source string can legitimately be returned unchanged:
 * protected product/technical phrases, URLs, shell commands, identifiers,
 * numbers/placeholders/symbols or strings made only of protected tokens.
 * This is deliberately independent of the prose heuristic so an unchanged
 * source echo is rejected whenever the source is not a literal.
 */
function sourceCanRemainUnchanged(msgid: string): boolean {
  const trimmed = msgid.trim()
  if (!trimmed) return true
  if (looksLikeShellCommandOrPath(msgid)) return true
  if (looksLikeUrlOrAddress(msgid)) return true
  if (PROTECTED_SOURCE_PHRASES.has(normalizeSourcePhrase(msgid))) return true
  const trimmedLower = trimmed.toLowerCase()
  if (ENGLISH_FUNCTION_WORDS.has(trimmedLower) || ENGLISH_UI_WORDS.has(trimmedLower)) {
    return false
  }

  const words = sourceWordList(msgid)
  if (words.length === 0) return true

  const lower = words.map(w => w.toLowerCase())
  const isSingleEnglishKeyword =
    words.length === 1 &&
    (ENGLISH_FUNCTION_WORDS.has(lower[0]) || ENGLISH_UI_WORDS.has(lower[0]))
  const exactTokens = extractProtectedTokens(trimmed)
  if (
    !isSingleEnglishKeyword &&
    exactTokens.length === 1 &&
    exactTokens[0] === trimmed
  ) {
    return true
  }

  if (words.every(isProtectedSourceWord)) return true
  if (sourceHasTechnicalIdentifier(msgid) && words.length <= 2) return true
  return false
}

/**
 * True when the source requires translation rather than being accepted
 * verbatim. Used by echo detection so the decision does not depend on the
 * narrower `isEnglishProse` heuristic (for example, an acronym-led
 * comma-separated description). Glossary-approved unchanged terms stay valid.
 */
export function sourceRequiresTranslation(
  msgid: string,
  context: EnglishProseContext | GlossaryTerm[] = {},
): boolean {
  if (!msgid || msgid.trim().length === 0) return false
  const glossaryTerms = Array.isArray(context) ? context : context.glossaryTerms
  const glossaryDecision = glossaryTranslationRequirement(msgid, glossaryTerms)
  if (glossaryDecision !== null) return glossaryDecision
  return !sourceCanRemainUnchanged(msgid)
}

/** Case- and trailing-punctuation-insensitive comparison used to spot a copy. */
function normalizeForEcho(s: string): string {
  return s.trim().replace(/\s+/g, ' ').replace(/[.!?…,:;]+$/g, '').toLowerCase()
}

// ── Output script validation ─────────────────────────────────────────
//
// Burmese, Shan, Mon and S'gaw Karen all use the Myanmar script family, while
// the model occasionally slips into an unrelated writing system — producing a
// mixed string such as "ခွင့်ပြုချက် ပယ်ချされました" (Burmese + Japanese).
// We validate scripts rather than requiring every character to belong to the
// target block: Latin technical terms, product names, placeholders, digits,
// punctuation, symbols and emoji are all allowed.

const MYANMAR_SCRIPT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1000, 0x109f], // Myanmar
  [0xa9e0, 0xa9fe], // Myanmar Extended-B
  [0xaa60, 0xaa7f], // Myanmar Extended-A
  [0x116d0, 0x116e3], // Myanmar Extended-C
]

/**
 * Each supported target has its own script configuration. All four languages
 * use Myanmar-family Unicode blocks, but keeping the table keyed by language
 * avoids applying Burmese-only rules to Shan, Mon or S'gaw Karen.
 */
const TARGET_SCRIPT_RANGES: Record<string, ReadonlyArray<readonly [number, number]>> = {
  my: MYANMAR_SCRIPT_RANGES,
  shn: MYANMAR_SCRIPT_RANGES,
  mnw: MYANMAR_SCRIPT_RANGES,
  ksw: MYANMAR_SCRIPT_RANGES,
}

interface ScriptRangeEntry {
  name: string
  ranges: ReadonlyArray<readonly [number, number]>
}

/** Scripts unrelated to the supported targets that must not leak into output. */
const FOREIGN_SCRIPT_RANGES: ScriptRangeEntry[] = [
  { name: 'Japanese (Hiragana)', ranges: [[0x3041, 0x3096], [0x309d, 0x309f], [0x1b001, 0x1b11f], [0x1b132, 0x1b132], [0x1b150, 0x1b152]] },
  { name: 'Japanese (Katakana)', ranges: [[0x30a1, 0x30fa], [0x30fd, 0x30ff], [0x31f0, 0x31ff], [0xff66, 0xff9f], [0x1b000, 0x1b000], [0x1b120, 0x1b122], [0x1b155, 0x1b155], [0x1b164, 0x1b167]] },
  { name: 'Han', ranges: [[0x2e80, 0x2e99], [0x2e9b, 0x2ef3], [0x2f00, 0x2fd5], [0x3005, 0x3005], [0x3007, 0x3007], [0x3021, 0x3029], [0x3038, 0x303b], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xf900, 0xfa6d], [0xfa70, 0xfad9], [0x20000, 0x2a6df], [0x2a700, 0x2b81d], [0x2b820, 0x2cead], [0x2ceb0, 0x2ebe0], [0x2ebf0, 0x2ee5d], [0x2f800, 0x2fa1d], [0x30000, 0x3134a], [0x31350, 0x33479]] },
  { name: 'Korean (Hangul)', ranges: [[0x1100, 0x11ff], [0x302e, 0x302f], [0x3131, 0x318e], [0x3200, 0x321e], [0x3260, 0x327e], [0xa960, 0xa97c], [0xac00, 0xd7a3], [0xd7b0, 0xd7c6], [0xd7cb, 0xd7fb], [0xffa0, 0xffbe], [0xffc2, 0xffc7], [0xffca, 0xffcf], [0xffd2, 0xffd7], [0xffda, 0xffdc]] },
  { name: 'Bopomofo', ranges: [[0x2ea, 0x2eb], [0x3105, 0x312f], [0x31a0, 0x31bf]] },
  { name: 'Thai', ranges: [[0x0e00, 0x0e7f]] },
  { name: 'Lao', ranges: [[0x0e80, 0x0eff]] },
  { name: 'Tibetan', ranges: [[0x0f00, 0x0fff]] },
  { name: 'Khmer', ranges: [[0x1780, 0x17ff], [0x19e0, 0x19ff]] },
  { name: 'Cyrillic', ranges: [[0x0400, 0x052f], [0x1c80, 0x1c8f], [0x2de0, 0x2dff], [0xa640, 0xa69f]] },
  { name: 'Greek', ranges: [[0x0370, 0x03ff], [0x1f00, 0x1fff]] },
  { name: 'Arabic', ranges: [[0x0600, 0x06ff], [0x0750, 0x077f], [0x08a0, 0x08ff], [0xfb50, 0xfdff], [0xfe70, 0xfeff]] },
  { name: 'Hebrew', ranges: [[0x0590, 0x05ff], [0xfb1d, 0xfb4f]] },
  { name: 'Devanagari', ranges: [[0x0900, 0x097f], [0xa8e0, 0xa8ff]] },
  { name: 'Bengali', ranges: [[0x0980, 0x09ff]] },
  { name: 'Gurmukhi', ranges: [[0x0a00, 0x0a7f]] },
  { name: 'Gujarati', ranges: [[0x0a80, 0x0aff]] },
  { name: 'Oriya', ranges: [[0x0b00, 0x0b7f]] },
  { name: 'Tamil', ranges: [[0x0b80, 0x0bff]] },
  { name: 'Telugu', ranges: [[0x0c00, 0x0c7f]] },
  { name: 'Kannada', ranges: [[0x0c80, 0x0cff]] },
  { name: 'Malayalam', ranges: [[0x0d00, 0x0d7f]] },
  { name: 'Sinhala', ranges: [[0x0d80, 0x0dff]] },
  { name: 'Georgian', ranges: [[0x10a0, 0x10ff], [0x1c90, 0x1cbf], [0x2d00, 0x2d2f]] },
  { name: 'Armenian', ranges: [[0x0530, 0x058f], [0xfb13, 0xfb17]] },
  { name: 'Ethiopic', ranges: [[0x1200, 0x139f], [0x2d80, 0x2ddf], [0xab00, 0xab2f]] },
  { name: 'Cherokee', ranges: [[0x13a0, 0x13ff], [0xab70, 0xabbf]] },
  { name: 'Javanese', ranges: [[0xa980, 0xa9df]] },
  { name: 'Sundanese', ranges: [[0x1b80, 0x1bbf], [0x1cc0, 0x1cc7]] },
  { name: 'Balinese', ranges: [[0x1b00, 0x1b7f]] },
  { name: 'Buginese', ranges: [[0x1a00, 0x1a1f]] },
  { name: 'Cham', ranges: [[0xaa00, 0xaa5f]] },
  { name: 'Tai Tham', ranges: [[0x1a20, 0x1aad]] },
  { name: 'Tai Viet', ranges: [[0xaa80, 0xaadf]] },
  { name: 'New Tai Lue', ranges: [[0x1980, 0x19df]] },
  { name: 'Lisu', ranges: [[0xa4d0, 0xa4ff], [0x11fb0, 0x11fb0]] },
  { name: 'Miao', ranges: [[0x16f00, 0x16f9f]] },
  { name: 'Yi', ranges: [[0xa000, 0xa4cf]] },
  { name: 'Tifinagh', ranges: [[0x2d30, 0x2d7f]] },
]

function isInRanges(cp: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  for (const [start, end] of ranges) {
    if (cp >= start && cp <= end) return true
  }
  return false
}

/** Latin-script letters/diacritics are allowed inside a target translation. */
function isLatinCodePoint(cp: number): boolean {
  return (
    (cp >= 0x0041 && cp <= 0x005a) ||
    (cp >= 0x0061 && cp <= 0x007a) ||
    (cp >= 0x00c0 && cp <= 0x02af) ||
    (cp >= 0x1d00 && cp <= 0x1d7f) ||
    (cp >= 0x1e00 && cp <= 0x1eff) ||
    (cp >= 0x2c60 && cp <= 0x2c7f) ||
    (cp >= 0xa720 && cp <= 0xa7ff) ||
    (cp >= 0xab30 && cp <= 0xab6f) ||
    (cp >= 0xfb00 && cp <= 0xfb06) ||
    (cp >= 0xff21 && cp <= 0xff3a) ||
    (cp >= 0xff41 && cp <= 0xff5a)
  )
}

/**
 * Punctuation, digits, symbols, combine marks and emoji are script-neutral:
 * placeholders and formatting must never be mistaken for contamination.
 */
function isNeutralCodePoint(cp: number): boolean {
  return (
    cp <= 0x007f ||
    (cp >= 0x00a0 && cp <= 0x00bf) ||
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x2000 && cp <= 0x206f) ||
    (cp >= 0x20a0 && cp <= 0x20cf) ||
    (cp >= 0x2100 && cp <= 0x214f) ||
    (cp >= 0x2190 && cp <= 0x2bff) ||
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xff00 && cp <= 0xff65) ||
    (cp >= 0xffe0 && cp <= 0xffef) ||
    (cp >= 0x1f000 && cp <= 0x1faff) ||
    (cp >= 0xe0000 && cp <= 0xe007f)
  )
}

function foreignScriptName(cp: number): string {
  for (const entry of FOREIGN_SCRIPT_RANGES) {
    if (isInRanges(cp, entry.ranges)) return entry.name
  }
  return 'foreign'
}

/** True when `cp` belongs to a known unrelated writing system. */
function isForeignCodePoint(cp: number): boolean {
  for (const entry of FOREIGN_SCRIPT_RANGES) {
    if (isInRanges(cp, entry.ranges)) return true
  }
  return false
}

export interface ScriptAnalysis {
  /** Number of code points written in the target language's script. */
  targetChars: number
  /** Code points from unrelated scripts (not target script or Latin). */
  foreignChars: string[]
  /** Names of the foreign scripts found in the text. */
  foreignScripts: string[]
}

/**
 * Classify the scripts used by `text` for `langCode`. Unlike a naive
 * "every character must be target script" check, this permits Latin technical
 * terms, placeholders, digits, punctuation and symbols while flagging any
 * character from an unrelated writing system.
 */
export function analyzeScriptUsage(text: string, langCode: string): ScriptAnalysis {
  const targetRanges = TARGET_SCRIPT_RANGES[langCode]
  if (!targetRanges || !text) {
    return { targetChars: 0, foreignChars: [], foreignScripts: [] }
  }

  let targetChars = 0
  const foreignChars: string[] = []
  const foreignSet = new Set<string>()

  for (const ch of Array.from(text)) {
    const cp = ch.codePointAt(0) as number
    if (isInRanges(cp, targetRanges)) {
      targetChars += 1
      continue
    }
    // Foreign scripts are tested before the neutral allowlist: the neutral
    // punctuation window (U+3000–U+303F) overlaps Han and Hangul characters
    // such as U+3005 (々) and U+302E, and a script check must win there.
    if (isForeignCodePoint(cp)) {
      foreignChars.push(ch)
      foreignSet.add(foreignScriptName(cp))
      continue
    }
    if (isLatinCodePoint(cp)) continue
    if (isNeutralCodePoint(cp)) continue
    foreignChars.push(ch)
    foreignSet.add(foreignScriptName(cp))
  }

  return {
    targetChars,
    foreignChars,
    foreignScripts: Array.from(foreignSet),
  }
}

/**
 * Human-readable script problem for a translation, or null when it is safe.
 * Used by the UI/QA validation gates in addition to the model-output gate.
 */
export function describeScriptIssue(
  msgid: string,
  translated: string,
  langCode: string,
): string | null {
  if (!TARGET_SCRIPT_RANGES[langCode]) return null
  if (!translated || translated.trim().length === 0) return null

  const analysis = analyzeScriptUsage(translated, langCode)
  const langName = LANGUAGES[langCode]?.name || langCode

  if (analysis.foreignScripts.length > 0) {
    return `Mixed script: ${analysis.foreignScripts.join(', ')} characters in a ${langName} translation`
  }

  if (sourceRequiresTranslation(msgid, { langCode }) && analysis.targetChars === 0) {
    return `Not written in ${LANGUAGES[langCode]?.script || `${langName} Unicode`}`
  }

  if (langCode === 'ksw' && MYANMAR_LANGUAGE_CHAR_RE.test(translated)) {
    const languageIssue = sgawKarenLanguageIssue(translated)
    if (languageIssue) return languageIssue
  }

  return null
}

/** True when the model answered with the source text itself. */
export function isSourceEcho(msgid: string, translated: string): boolean {
  return normalizeForEcho(msgid) === normalizeForEcho(translated)
}

/**
 * S'gaw Karen shares the Myanmar Unicode block with Burmese, Shan and Mon, so
 * the script check alone cannot tell which language a string is written in.
 *
 * Genuine S'gaw Karen text carries either one of the S'gaw Karen-specific
 * characters (U+1061–U+1064) or one of the distinctive Karen orthographic
 * sequences/morphemes below. The markers come from genuine S'gaw Karen strings
 * in the project corpus; they are matched on whole sequences (never a single
 * ambiguous Myanmar letter) so ordinary Burmese text is not mistaken for
 * S'gaw Karen.
 */
const SGAW_KAREN_CHAR_RE = /[\u1061-\u1064]/

/**
 * U+1062 also appears in the project's Shan/Mon data, so it is weaker evidence
 * than the S'gaw Karen-specific letters/tones in `SGAW_KAREN_CHAR_RE`.
 */
const SGAW_KAREN_STRONG_CHAR_RE = /[\u1061\u1063\u1064]/

const SGAW_KAREN_MARKERS: readonly string[] = [
  'ကွဲး',
  'ကျိာ်',
  'ိာ်',
  'ဃု',
  'ဖုဲ',
  'ပဆဲး',
  'ဂီု',
  'သုး',
  'တက့ၢ်',
  'ထံးစိ',
  'ဟဲထီု',
  'ကညီ',
]

/** Markers strong enough to identify S'gaw Karen without U+1062. */
const SGAW_KAREN_STRONG_MARKERS: readonly string[] = SGAW_KAREN_MARKERS.filter(
  marker => marker !== 'ိာ်',
)

/** Characters associated with Shan and the other Karen languages, not S'gaw. */
const SHAN_SPECIFIC_RE = new RegExp(
  '[\\u1075-\\u108e\\u1090-\\u109f\\ua9e0-\\ua9fe\\uaa60-\\uaa7f\\u{116d0}-\\u{116e3}]',
  'u',
)
/** Mon-only letters; genuine S'gaw Karen UI text does not use them. */
const MON_SPECIFIC_RE = /[\u105a-\u1060]/
/** Western/Eastern Pwo and Kayah Karen blocks — not S'gaw Karen. */
const OTHER_KAREN_SPECIFIC_RE = /[\u1065-\u1074]/

/**
 * Burmese grammatical particles and common UI words that do not occur in
 * genuine S'gaw Karen. Finding one next to S'gaw Karen evidence means the
 * model mixed a Burmese phrase into the answer instead of translating it.
 *
 * These are lexical markers, not a character rule: S'gaw Karen and Burmese
 * share almost all of their letters, so only language-specific words can
 * separate them reliably.
 */
const BURMESE_FALLBACK_MARKERS: readonly string[] = [
  // Particles and grammar words.
  'သည်',
  'များ',
  'ခြင်း',
  'ပြီး',
  'နှင့်',
  'အတွက်',
  'သို့',
  'တွင်',
  'ရန်',
  '၏',
  '၌',
  'သော',
  'သည့်',
  'မည်',
  'နိုင်',
  'ဖို့',
  'ထား',
  'ပေး',
  'ဖြင့်',
  'မှာ',
  'ခဲ့',
  'မယ်',
  'တော့',
  'ပေါ့',
  '၍',
  'စွာ',
  'လျှင်',
  'သို့မဟုတ်',
  'အပေါ်',
  'အောက်',
  'အထဲ',
  'အပြင်',
  'အတွင်း',
  'ကြောင့်',
  'အားလုံး',
  'အခြား',
  'ဤ',
  'ထို',
  'ငှာ',
  'ဖြစ်',
  'ရှိ',
  // Common Burmese UI terms and phrases.
  'လမ်းညွှန်',
  'ပင်မစာမျက်နှာ',
  'ခွင့်ပြု',
  'ပယ်ချ',
  'ဝေါဟာရ',
  'ဘာသာပြန်',
  'စကားလုံး',
  'ဆက်တင်',
  'စာမျက်နှာ',
  'ဘာသာစကား',
  'အကူအညီ',
  'ဒေါင်းလုဒ်',
  'တင်သွင်း',
  'ကူးယူ',
  'ထည့်သွင်း',
  'ဖျက်သိမ်း',
  'ဖျက်ရန်',
  'ပယ်ဖျက်',
  'ပြန်သွား',
  'ပြင်ဆင်ရန်',
  'အတည်ပြုရန်',
  'ရှာဖွေရန်',
  'ကြည့်ရန်',
  'ပိတ်ရန်',
  'ဖွင့်ရန်',
  'သိမ်းရန်',
  'ရွေးချယ်ရန်',
  'ဒေါင်းလုဒ်လုပ်',
  'ထွက်ရန်',
  'လုပ်ဆောင်',
  'ချိတ်ဆက်',
  'ပံ့ပိုး',
  'မှတ်တမ်း',
  'အသုံးပြု',
  'စစ်ဆေး',
  'စုစုပေါင်း',
  'မူရင်း',
  'အမျိုးအစား',
  'ဦးစားပေး',
  'စာကြောင်း',
  'ပါဝင်',
  'ပြီးမြောက်',
  'အသစ်',
  'ဟောင်း',
  'အမည်',
  'နှိပ်',
  'ပြန်',
  'ရှာဖွေ',
  'ထည့်',
  'သွင်း',
  'ဖျက်',
  'သိမ်း',
  'စီမံ',
  'မှု',
  'ချက်',
  // More common Burmese UI verbs/nouns seen in mixed model output.
  'စတင်',
  'ပစ်မှတ်',
  'ထိပ်တန်း',
  'တွေ့',
  'ကူညီ',
  'အကြောင်း',
  'ဖိုင်',
  'ဖန်တီး',
  'စိစစ်ရေး',
  'စစ်ဆေးရေး',
  'ပါသည်',
  'ပါပြီ',
  'ပါ။',
  'ပါ?',
  'ပါ...',
  'ပါလား',
  'ပါဦး',
  'ပါစေ',
  'ပါမည်',
  'ပါတယ်',
  'ပါရန်',
]

/**
 * Any Myanmar-script letter or combining mark (not merely a digit or
 * punctuation): numeric/punctuation-only answers must stay script-neutral.
 */
const MYANMAR_LANGUAGE_CHAR_RE = new RegExp(
  '[\\u1000-\\u1021\\u1023-\\u103f\\u1050-\\u109f\\ua9e0-\\ua9fe\\uaa60-\\uaa7f\\u{116d0}-\\u{116e3}]',
  'u',
)

/**
 * True only when `text` carries positive S'gaw Karen language evidence —
 * not merely Myanmar-script characters. Used for `ksw` output validation so a
 * Burmese (or Shan/Mon) fallback is not accepted as a S'gaw Karen translation.
 */
export function hasSgawKarenEvidence(text: string): boolean {
  if (!text) return false
  if (SGAW_KAREN_CHAR_RE.test(text)) return true
  return SGAW_KAREN_MARKERS.some(marker => text.includes(marker))
}

/** Stronger evidence that does not rely on the shared U+1062 vowel sign. */
function hasStrongSgawKarenEvidence(text: string): boolean {
  if (SGAW_KAREN_STRONG_CHAR_RE.test(text)) return true
  return SGAW_KAREN_STRONG_MARKERS.some(marker => text.includes(marker))
}

/** True when the text contains a Burmese word/particle that is not S'gaw Karen. */
function hasBurmeseFallbackEvidence(text: string): boolean {
  return BURMESE_FALLBACK_MARKERS.some(marker => text.includes(marker))
}

/** Name of a non-S'gaw Myanmar-family language detected in the text, if any. */
function otherMyanmarLanguage(text: string): string | null {
  if (SHAN_SPECIFIC_RE.test(text)) return 'Shan'
  if (MON_SPECIFIC_RE.test(text)) return 'Mon'
  if (OTHER_KAREN_SPECIFIC_RE.test(text)) return 'another Karen language'
  return null
}

/** Description of the S'gaw Karen language check, or null when it passes. */
function sgawKarenLanguageIssue(text: string): string | null {
  if (!hasSgawKarenEvidence(text)) {
    return "Wrong language: the text is Burmese or another Myanmar-script language, not S'gaw Karen"
  }
  if (hasBurmeseFallbackEvidence(text)) {
    return "Wrong language: mixed Burmese and S'gaw Karen text; expected genuine S'gaw Karen only"
  }
  if (!hasStrongSgawKarenEvidence(text)) {
    const other = otherMyanmarLanguage(text)
    if (other) return `Wrong language: the text is ${other}, not S'gaw Karen`
  }
  return null
}

/** True when every character of `s` is 7-bit ASCII. */
function isAsciiOnly(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return !/[^\x00-\x7F]/.test(s)
}

/** Why a language-gated verdict failed; selects the corrective retry prompt. */
export type SlotIssue = 'script' | 'echo' | 'english' | 'language'

export interface SlotVerdict {
  usable: boolean
  /** Human-readable reason the string must stay pending. */
  reason?: string
  /** True when the model answered in the source language instead of the target. */
  language?: boolean
  /** Machine-readable failure class, used to phrase the corrective retry. */
  issue?: SlotIssue
}

export type SlotValidationContext = { glossaryTerms?: GlossaryTerm[] } | GlossaryTerm[]

function glossaryTermsFromContext(context?: SlotValidationContext): GlossaryTerm[] | undefined {
  if (!context) return undefined
  return Array.isArray(context) ? context : context.glossaryTerms
}

/**
 * Decide whether one model output may be stored as the translation of `msgid`.
 *
 * Empty output is never usable. Contamination by an unrelated writing system
 * (for example Japanese mixed into a Burmese string) is always rejected, even
 * when the source is a label or technical phrase. When the source is English
 * prose the output must also genuinely be written in the target script: an
 * exact copy of the source, plain ASCII, or Latin-only text with no target
 * script means the model answered in the wrong language — the string stays
 * pending for a retry instead of being marked translated.
 *
 * Latin technical terms, product names, placeholders, punctuation and symbols
 * are allowed inside a valid target-script translation.
 */
export function judgeSlot(
  msgid: string,
  translated: string,
  langCode: string,
  context: SlotValidationContext = {},
): SlotVerdict {
  if (translated.trim().length === 0) {
    return { usable: false, reason: 'the model returned an empty translation' }
  }

  const glossaryTerms = glossaryTermsFromContext(context)
  const langName = LANGUAGES[langCode]?.name || langCode
  const targetRanges = TARGET_SCRIPT_RANGES[langCode]
  const requiresTranslation = sourceRequiresTranslation(msgid, { langCode, glossaryTerms })

  if (targetRanges) {
    const analysis = analyzeScriptUsage(translated, langCode)

    if (analysis.foreignScripts.length > 0) {
      return {
        usable: false,
        language: true,
        issue: 'script' as const,
        reason: `the model mixed ${analysis.foreignScripts.join(', ')} script into a ${langName} translation; expected ${LANGUAGES[langCode]?.script || 'the target script'} only`,
      }
    }

    if (requiresTranslation && isSourceEcho(msgid, translated)) {
      return {
        usable: false,
        language: true,
        issue: 'echo' as const,
        reason: `the model returned the English source text instead of a ${langName} translation`,
      }
    }

    if (requiresTranslation && analysis.targetChars === 0) {
      return {
        usable: false,
        language: true,
        issue: 'english' as const,
        reason: isAsciiOnly(translated)
          ? `the model returned English text instead of a ${langName} translation`
          : `the model returned text not written in ${LANGUAGES[langCode]?.script || 'the target script'} instead of a ${langName} translation`,
      }
    }

    if (langCode === 'ksw' && MYANMAR_LANGUAGE_CHAR_RE.test(translated)) {
      const languageIssue = sgawKarenLanguageIssue(translated)
      if (languageIssue) {
        const mixed = languageIssue.includes('mixed')
        return {
          usable: false,
          language: true,
          issue: 'language' as const,
          reason: mixed
            ? `the model mixed Burmese and S'gaw Karen text instead of writing a ${langName} translation`
            : `the model returned Burmese or another Myanmar-script language instead of a ${langName} translation`,
        }
      }
    }

    return { usable: true }
  }

  if (!requiresTranslation) return { usable: true }
  if (isSourceEcho(msgid, translated)) {
    return {
      usable: false,
      language: true,
      issue: 'echo' as const,
      reason: `the model returned the English source text instead of a ${langName} translation`,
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

export interface PluralBatchEntry {
  index: number
  msgid: string
  msgid_plural: string
  nplurals: number
}

export interface PluralBatchResult {
  index: number
  msgid: string
  forms: string[] | null
  reason?: string
  kind?: BatchFailureKind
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

/** Plural-only call options: bounded attempts and an overall budget. */
export interface PluralTranslateOptions {
  attemptTimeoutMs?: number
  maxAttempts?: number
  /** Overall time budget shared by all plural entries in one API request. */
  totalTimeoutMs?: number
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  /** Test clock; defaults to Date.now. */
  now?: () => number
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

/**
 * Per-language line appended to every corrective retry. It restates what the
 * target actually is — for S'gaw Karen that means saying out loud that Burmese
 * (same Unicode block, different language) and English are both wrong.
 */
const LANGUAGE_RETRY_LINES: Record<string, string> = {
  ksw: "For S'gaw Karen (ksw): write in the S'gaw Karen LANGUAGE itself — not Burmese (it shares the same Unicode block but is a different language), and not English. Use natural S'gaw Karen wording (SVO), with S'gaw letters such as ၢ ၣ ၤ where required; keep established English technical names (Ubuntu, GNOME, sudo …) unchanged; preserve all placeholders; never mix Burmese words or particles into a S'gaw Karen sentence; never return the source text unchanged.",
}

/**
 * User-message lines for a retry after a language failure. Each line names
 * exactly what went wrong; the per-language line restates the requirements the
 * model missed. The first attempt never carries any of them.
 */
function correctiveLinesFor(
  issues: SlotIssue[],
  langCode: string,
  targetLang: string,
  scriptName: string,
): string[] {
  const lines: string[] = []
  if (issues.includes('echo')) {
    lines.push(
      `A previous attempt returned the English source text unchanged. That is wrong: echoing the input never counts — every "text" must be a real ${targetLang} translation.`,
    )
  }
  if (issues.includes('english')) {
    lines.push(
      `A previous attempt answered some strings in English. That is wrong: English prose is never the answer — write every natural-language "text" in ${targetLang}.`,
    )
  }
  if (issues.includes('script')) {
    lines.push(
      `A previous attempt answered some strings in the wrong script. That is wrong: every "text" must be written in ${targetLang} using only ${scriptName} (Latin technical terms and placeholders are allowed).`,
    )
  }
  if (issues.includes('language')) {
    lines.push(
      `A previous attempt answered some strings in Burmese or another Myanmar-script language instead of ${targetLang}. That is wrong: ${targetLang} shares the Unicode block but is a different language — write genuine ${targetLang} wording, not Burmese, Shan or Mon prose, and never mix Burmese phrases into a ${targetLang} sentence.`,
    )
  }
  lines.push(
    LANGUAGE_RETRY_LINES[langCode] ||
      `For ${targetLang} (${langCode}): use only ${scriptName} for natural-language text, keep English technical terms and placeholders, and never return the source unchanged.`,
  )
  return lines
}

/** One Gemini call for a chunk of strings, returning the parsed JSON array. */
async function requestChunk(
  apiKey: string,
  systemPrompt: string,
  inputTexts: string[],
  targetLang: string,
  scriptName: string,
  correctiveLines: string[],
  attemptTimeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const userText = [
    `Translate each string of the following JSON array into ${targetLang}.`,
    `Return a JSON array of objects: {"index": <position of the string in this input>, "text": "<translation written in ${targetLang}>"}.`,
    ...correctiveLines,
    `Input:\n${JSON.stringify(inputTexts)}`,
  ].join('\n')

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
  issue?: SlotIssue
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
  glossaryTerms?: GlossaryTerm[],
): { applied: Array<[number, string]>; failed: Array<{ index: number; reason: string; language: boolean; issue?: SlotIssue }> } {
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
      const verdict = judgeSlot(texts[globalIndex], text, langCode, { glossaryTerms })
      outcome.set(
        globalIndex,
        verdict.usable
          ? { ok: true, text }
          : {
              ok: false,
              reason: verdict.reason,
              language: verdict.language === true,
              issue: verdict.issue,
            },
      )
    }
  }

  const applied: Array<[number, string]> = []
  const failed: Array<{ index: number; reason: string; language: boolean; issue?: SlotIssue }> = []
  for (const pos of requestPositions) {
    const result = outcome.get(pos)
    if (result?.ok && typeof result.text === 'string') {
      applied.push([pos, result.text])
    } else {
      failed.push({
        index: pos,
        reason: result?.reason || 'the model did not return this string',
        language: result?.language === true,
        issue: result?.issue,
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
 * chunk whose model output came back in English or used a foreign script is
 * retried with an explicit instruction to write in the target language/script.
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
  const scriptName = LANGUAGES[langCode]?.script || LANGUAGES.my.script
  const slots: (string | null)[] = texts.map(() => null)
  const failures: BatchFailure[] = []
  const deadline = Date.now() + totalTimeoutMs

  const chunks: number[][] = []
  for (let i = 0; i < texts.length; i += chunkSize) {
    chunks.push(Array.from({ length: Math.min(chunkSize, texts.length - i) }, (_, k) => i + k))
  }

  for (const chunk of chunks) {
    let pending = chunk
    let correctiveLines: string[] = []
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
          scriptName,
          correctiveLines,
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
      const verdict = judgeChunk(items, pending, texts, langCode, glossaryTerms)
      for (const [position, text] of verdict.applied) slots[position] = text
      // Only language failures earn a corrective retry; each retry names the
      // failure class (English / echoed source / wrong script) and restates
      // the target-language requirements the model missed.
      const issues = Array.from(
        new Set(verdict.failed.map(f => f.issue).filter((i): i is SlotIssue => i !== undefined)),
      )
      correctiveLines =
        issues.length > 0 ? correctiveLinesFor(issues, langCode, targetLang, scriptName) : []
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

export async function translatePluralEntry(
  entry: PluralBatchEntry,
  targetLang: string,
  langCode: string,
  glossaryTerms?: GlossaryTerm[],
  options: PluralTranslateOptions = {},
  sharedDeadline?: number,
): Promise<PluralBatchResult> {
  const apiKey = process.env.GOOGLE_API_KEY
  if (!apiKey) {
    throw new Error('Google API key not configured. Set GOOGLE_API_KEY in environment.')
  }

  const nplurals = Math.max(1, entry.nplurals || 1)
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3)
  const attemptTimeoutMs = options.attemptTimeoutMs ?? 20_000
  const now = options.now ?? (() => Date.now())
  const deadline = sharedDeadline ?? now() + (options.totalTimeoutMs ?? 75_000)
  const fetchImpl: typeof fetch = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))

  const systemPrompt = buildSystemPrompt(targetLang, langCode, glossaryTerms)
  const langInfo = LANGUAGES[langCode] || LANGUAGES.my
  const scriptName = langInfo.script

  let lastReason = 'the translation budget for this request ran out; please retry'
  let lastKind: BatchFailureKind = 'error'
  let correctiveLines: string[] = []

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1) {
      if (now() >= deadline) break
      await sleep(400 * 2 ** (attempt - 2))
    }
    if (now() >= deadline) break

    // Never start an attempt that cannot finish before the shared deadline.
    const remaining = deadline - now()
    const timeoutMs = Math.max(1, Math.min(attemptTimeoutMs, remaining))

    const userText = [
      `Translate this plural message into ${targetLang}.`,
      `Return ONLY a JSON object: {"forms":["...", ...]} with exactly ${nplurals} translated form(s) in order msgstr[0]..msgstr[${nplurals - 1}].`,
      `Every form must be written in ${targetLang} (${scriptName}) and preserve placeholders/markup/newlines exactly.`,
      `Never omit a form and never return an empty string: all ${nplurals} form(s) must hold distinct, complete translations.`,
      `Singular msgid: ${JSON.stringify(entry.msgid)}`,
      `Plural msgid_plural: ${JSON.stringify(entry.msgid_plural)}`,
      `nplurals: ${nplurals}`,
      ...correctiveLines,
    ].join('\n')

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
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
                type: 'OBJECT',
                properties: {
                  forms: { type: 'ARRAY', items: { type: 'STRING' } },
                },
                required: ['forms'],
              },
            },
          }),
        },
      )
    } catch (err) {
      clearTimeout(timeout)
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        lastReason = `Gemini API timed out after ${Math.round(timeoutMs / 1000)}s. Please try again.`
        lastKind = 'error'
        continue
      }
      lastReason = err instanceof Error ? err.message : 'Gemini API request failed'
      lastKind = 'error'
      continue
    } finally {
      clearTimeout(timeout)
    }

    if (!response.ok) {
      const error = await response.json().catch(() => ({}) as { error?: { message?: string } })
      const te = httpError(response.status, error?.error?.message || response.statusText)
      lastReason = te.message
      lastKind = te.kind
      if (!te.transient) break
      continue
    }

    const data = await response.json().catch(() => null)
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text
    if (typeof raw !== 'string' || raw.length === 0) {
      lastReason = 'Gemini returned an empty response. Please try again.'
      lastKind = 'error'
      continue
    }

    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch {
      lastReason = 'Gemini returned invalid plural JSON'
      lastKind = 'untranslated'
      continue
    }
    const formsRaw = (parsed && typeof parsed === 'object' && Array.isArray((parsed as { forms?: unknown }).forms))
      ? (parsed as { forms: unknown[] }).forms
      : null
    if (!formsRaw) {
      lastReason = 'Gemini returned plural data without forms[]'
      lastKind = 'untranslated'
      continue
    }

    const forms = formsRaw.map(v => (typeof v === 'string' ? v : ''))
    if (forms.length !== nplurals || forms.some(f => f.trim().length === 0)) {
      const emptyForms = forms
        .map((f, i) => (f.trim().length === 0 ? i : -1))
        .filter(i => i >= 0)
      lastReason = emptyForms.length > 0
        ? `Gemini returned empty plural form(s) [${emptyForms.join(', ')}]; expected ${nplurals} non-empty form(s)`
        : `Gemini returned ${forms.length} plural form(s); expected ${nplurals}`
      lastKind = 'untranslated'
      correctiveLines = [
        `A previous attempt returned ${lastReason}. Every msgstr[0]..msgstr[${nplurals - 1}] slot must be filled with a complete translation; do not omit any form or leave any string empty.`,
      ]
      continue
    }

    const issues: string[] = []
    const languageIssues = new Set<SlotIssue>()
    for (let i = 0; i < forms.length; i++) {
      const source = i === 0 ? entry.msgid : (entry.msgid_plural || entry.msgid)
      const verdict = judgeSlot(source, forms[i], langCode, { glossaryTerms })
      if (!verdict.usable) {
        issues.push(`form ${i}: ${verdict.reason}`)
        if (verdict.issue) languageIssues.add(verdict.issue)
        continue
      }
      const formatIssue = describeTranslationIssues(source, forms[i], langCode)
      if (formatIssue) issues.push(`form ${i}: ${formatIssue}`)
    }
    if (issues.length > 0) {
      lastReason = issues[0]
      lastKind = 'untranslated'
      if (languageIssues.size > 0) {
        correctiveLines = correctiveLinesFor(
          Array.from(languageIssues),
          langCode,
          targetLang,
          scriptName,
        ).concat(
          `All ${nplurals} plural forms must be complete, non-empty translations in ${targetLang} (${scriptName}).`,
        )
      }
      continue
    }

    return { index: entry.index, msgid: entry.msgid, forms }
  }

  if (now() >= deadline && lastKind === 'error' && lastReason.startsWith('Gemini API timed out')) {
    lastReason += ' The translation budget for this request was reached; please retry.'
  }
  return { index: entry.index, msgid: entry.msgid, forms: null, reason: lastReason, kind: lastKind }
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

/** Mnemonic underscore tokens (`_E`, `_File`) — never identifiers like `file_name`. */
function extractMnemonics(str: string): string[] {
  return str.match(/(?<![A-Za-z0-9_])_[A-Za-z]/g) || []
}

function newlineCount(str: string): number {
  return (str.match(/\n/g) || []).length
}

/**
 * Validate every form of a plural entry. Each non-empty form is checked
 * against the singular and plural msgids so dropped placeholders, tags,
 * mnemonics or script problems are caught in any form.
 */
export function describePluralTranslationIssues(
  msgid: string,
  msgidPlural: string | undefined,
  forms: string[],
  langCode?: string,
): string | null {
  const parts: string[] = []
  forms.forEach((form, formIndex) => {
    if (!form || form.trim().length === 0) return
    const sources = formIndex === 0
      ? [msgid]
      : [msgidPlural || msgid]
    if (msgidPlural && msgidPlural !== msgid) sources.push(msgidPlural)
    const issues = new Set<string>()
    for (const source of Array.from(new Set(sources))) {
      const issue = describeTranslationIssues(source, form, langCode)
      if (issue) for (const part of issue.split('; ')) issues.add(part)
    }
    if (issues.size > 0) parts.push(`Form ${formIndex}: ${Array.from(issues).join('; ')}`)
  })
  return parts.length > 0 ? parts.join(' | ') : null
}

/** Describe validation issues for a singular or plural entry. */
export function describeEntryTranslationIssues(
  entry: { msgid: string; msgid_plural?: string; msgstr: string; msgstr_plural?: string[] },
  langCode?: string,
): string | null {
  if (Array.isArray(entry.msgstr_plural)) {
    return describePluralTranslationIssues(entry.msgid, entry.msgid_plural, entry.msgstr_plural, langCode)
  }
  return describeTranslationIssues(entry.msgid, entry.msgstr, langCode)
}

/**
 * Single validation entry point used before a translation is accepted, edited
 * or exported. Returns a human-readable reason the draft must be reviewed, or
 * `null` when the translation is safe to keep.
 *
 * Format-specifier problems come first so existing messages stay stable;
 * protected-token, mnemonic, newline and source-echo problems are appended.
 */
export function describeTranslationIssues(
  msgid: string,
  msgstr: string,
  langCode?: string,
): string | null {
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

  const srcMnemonics = extractMnemonics(msgid)
  const tgtMnemonics = extractMnemonics(msgstr)
  const missingMnemonics = srcMnemonics.filter(m => !tgtMnemonics.includes(m))
  const extraMnemonics = tgtMnemonics.filter(m => !srcMnemonics.includes(m))
  if (missingMnemonics.length > 0) parts.push(`Missing mnemonic: ${missingMnemonics.join(', ')}`)
  if (extraMnemonics.length > 0) parts.push(`Unexpected mnemonic: ${extraMnemonics.join(', ')}`)

  if (newlineCount(msgid) !== newlineCount(msgstr)) {
    parts.push(`Newlines changed: source ${newlineCount(msgid)}, target ${newlineCount(msgstr)}`)
  }

  if (sourceRequiresTranslation(msgid, { langCode }) && isSourceEcho(msgid, msgstr)) {
    parts.push('Untranslated: source text was returned unchanged')
  }

  if (langCode) {
    const scriptIssue = describeScriptIssue(msgid, msgstr, langCode)
    if (scriptIssue) parts.push(scriptIssue)
  }

  return parts.length > 0 ? parts.join('; ') : null
}

/** Format errors for a whole applied batch, keyed by entry index. */
export function collectTranslationIssues(
  batch: Array<{ index: number; msgid: string; msgid_plural?: string }>,
  translationMap: Map<number, ValidatedTranslationValue | string>,
  langCode?: string,
): Record<number, string> {
  const errors: Record<number, string> = {}
  for (const entry of batch) {
    const translated = translationMap.get(entry.index)
    if (translated === undefined) continue
    if (typeof translated === 'string') {
      const issue = describeTranslationIssues(entry.msgid, translated, langCode)
      if (issue) errors[entry.index] = issue
      continue
    }
    const issue = describePluralTranslationIssues(entry.msgid, entry.msgid_plural, translated.msgstr_plural, langCode)
    if (issue) errors[entry.index] = issue
  }
  return errors
}

export function verifyTranslation(
  msgid: string,
  translated: string,
  index: number,
  langCode?: string,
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

  // Check 1c: target-language script validation (when the target is known)
  if (langCode && TARGET_SCRIPT_RANGES[langCode]) {
    const scriptIssue = describeScriptIssue(msgid, translated, langCode)
    checks.push({
      name: 'Target Script',
      passed: scriptIssue === null,
      detail: scriptIssue || 'OK',
    })
  }

  // Check 2: Mnemonic underscore integrity
  const srcMnemonics = extractMnemonics(msgid)
  const tgtMnemonics = extractMnemonics(translated)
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

  // Check 2b: source echo (an English source returned unchanged is not a translation)
  const echoRelevant = sourceRequiresTranslation(msgid, { langCode })
  const echo = echoRelevant && isSourceEcho(msgid, translated)
  checks.push({
    name: 'Source Echo',
    passed: !echo,
    detail: echo ? 'Source text was returned unchanged' : 'OK',
  })

  // Check 3: Newline count
  const srcNewlines = newlineCount(msgid)
  const tgtNewlines = newlineCount(translated)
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

/**
 * QA validation for a plural entry: every non-empty form must pass the same
 * checks as a singular translation, against the singular/plural msgids.
 */
export function verifyPluralTranslation(
  msgid: string,
  msgidPlural: string | undefined,
  forms: string[],
  index: number,
  langCode?: string,
): QAResult {
  const checks: QACheck[] = []
  const list = forms.length > 0 ? forms : ['']

  list.forEach((form, formIndex) => {
    const source = formIndex === 0 ? msgid : (msgidPlural || msgid)
    const result = verifyTranslation(source, form, index, langCode)
    for (const check of result.checks) {
      checks.push({
        ...check,
        name: `Plural ${formIndex}: ${check.name}`,
      })
    }
    if (msgidPlural && msgidPlural !== source) {
      // Placeholders in the plural source must also survive in every form.
      const fmt = compareFormatSpecifiers(msgidPlural, form)
      const tokens = compareProtectedTokens(msgidPlural, form)
      if (!fmt.match || tokens.missing.length > 0 || tokens.extra.length > 0) {
        checks.push({
          name: `Plural ${formIndex}: Plural Source Tokens`,
          passed: false,
          detail: [
            fmt.missing.length ? `Missing: ${fmt.missing.join(', ')}` : '',
            fmt.extra.length ? `Extra: ${fmt.extra.join(', ')}` : '',
            tokens.missing.length ? `Dropped: ${tokens.missing.join(', ')}` : '',
            tokens.extra.length ? `Added: ${tokens.extra.join(', ')}` : '',
          ].filter(Boolean).join('; '),
        })
      }
    }
  })

  return {
    index,
    msgid,
    translated: list.join(' / '),
    checks,
    passed: checks.every(c => c.passed),
  }
}
