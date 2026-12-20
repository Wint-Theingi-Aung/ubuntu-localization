/**
 * Simple .po file parser for the frontend
 * Parses GNU gettext .po files and extracts translatable strings
 *
 * Supports singular and plural entries (`msgid_plural` / `msgstr[N]`),
 * context, flags, references, translator comments (`#`), extracted
 * comments (`#.`), previous-message comments (`#|`), and multi-line
 * continuations. Obsolete entries (`#~`) are ignored.
 */

export interface PoEntry {
  index: number
  msgctxt?: string
  msgid: string
  /** Present for plural entries (gettext `msgid_plural`). */
  msgid_plural?: string
  msgstr: string
  /**
   * One translation per plural form (`msgstr[0]`, `msgstr[1]`, ...).
   * Present only for plural entries; `msgstr` mirrors form 0 for code
   * that predates plural support.
   */
  msgstr_plural?: string[]
  flags: string[]
  occurrences: string[]
  tcomment?: string
  /** Translator comments (`# ...`), one per line. */
  translatorComments?: string[]
  /** Previous-message comments (`#| ...`) preserved for round-tripping. */
  previousComments?: string[]
}

export interface ParsedPo {
  filename: string
  metadata: {
    total_entries: number
    translated: number
    untranslated: number
    fuzzy: number
    completion_pct: number
  }
  all_entries: PoEntry[]
  untranslated: PoEntry[]
  po_headers: Record<string, string>
}

export function parsePoFile(content: string, filename: string): ParsedPo {
  const entries: PoEntry[] = []
  const headers: Record<string, string> = {}

  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')

  // Split into entries by double newline
  const blocks = normalized.split(/\n\s*\n/).filter(b => b.trim())

  let index = 0

  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim())

    let msgctxt = ''
    let msgid = ''
    let msgidPlural = ''
    let msgstr = ''
    let hasPlural = false
    const pluralForms: Record<number, string> = {}
    let flags: string[] = []
    let occurrences: string[] = []
    const extractedComments: string[] = []
    const translatorComments: string[] = []
    const previousComments: string[] = []
    let obsolete = false

    type ActiveField =
      | { kind: 'msgctxt' }
      | { kind: 'msgid' }
      | { kind: 'msgid_plural' }
      | { kind: 'msgstr' }
      | { kind: 'plural'; index: number }
    let active: ActiveField | null = null

    for (const line of lines) {
      // Comments
      if (line.startsWith('#')) {
        if (line.startsWith('#~')) {
          // Obsolete entry — never treated as a live translation unit.
          obsolete = true
        } else if (line.startsWith('#,')) {
          for (const flag of line.slice(2).split(',')) {
            const clean = flag.trim()
            if (clean && !flags.includes(clean)) flags.push(clean)
          }
        } else if (line.startsWith('#:')) {
          const occ = line.slice(2).trim()
          if (occ) occurrences.push(occ)
        } else if (line.startsWith('#.')) {
          extractedComments.push(line.slice(2).trim())
        } else if (line.startsWith('#|')) {
          previousComments.push(line.slice(2).trim())
        } else {
          const comment = line.slice(1).trim()
          if (comment) translatorComments.push(comment)
        }
        continue
      }

      // Empty line or non-entry line
      if (!line || line.startsWith('#')) continue

      // Parse msgstr[N] before the singular msgstr prefix check.
      const pluralMatch = line.match(/^msgstr\[(\d+)\]\s*(.*)$/)
      if (pluralMatch) {
        const pluralIndex = parseInt(pluralMatch[1], 10)
        hasPlural = true
        pluralForms[pluralIndex] = unquote(pluralMatch[2])
        active = { kind: 'plural', index: pluralIndex }
        continue
      }

      // Parse msgctxt
      if (line.startsWith('msgctxt ')) {
        active = { kind: 'msgctxt' }
        msgctxt = unquote(line.slice(8))
        continue
      }

      // Parse msgid_plural before msgid (prefix is not ambiguous, but be explicit)
      if (line.startsWith('msgid_plural ')) {
        active = { kind: 'msgid_plural' }
        hasPlural = true
        msgidPlural = unquote(line.slice(13))
        continue
      }

      // Parse msgid
      if (line.startsWith('msgid ')) {
        active = { kind: 'msgid' }
        msgid = unquote(line.slice(6))
        continue
      }

      // Parse msgstr
      if (line.startsWith('msgstr ')) {
        active = { kind: 'msgstr' }
        msgstr = unquote(line.slice(7))
        continue
      }

      // Continuation line
      if (line.startsWith('"') && active) {
        const unquoted = unquote(line)
        if (active.kind === 'msgctxt') msgctxt += unquoted
        else if (active.kind === 'msgid') msgid += unquoted
        else if (active.kind === 'msgid_plural') msgidPlural += unquoted
        else if (active.kind === 'msgstr') msgstr += unquoted
        else if (active.kind === 'plural') {
          pluralForms[active.index] = (pluralForms[active.index] || '') + unquoted
        }
      }
    }

    if (obsolete) continue

    // Skip empty msgid (header entry)
    if (!msgid) {
      // Parse headers from msgstr
      if (msgstr) {
        const headerLines = msgstr.split('\n')
        for (const hl of headerLines) {
          const colonIdx = hl.indexOf(':')
          if (colonIdx > 0) {
            headers[hl.slice(0, colonIdx).trim()] = hl.slice(colonIdx + 1).trim()
          }
        }
      }
      continue
    }

    let msgstrPlural: string[] | undefined
    if (hasPlural) {
      const maxIndex = Object.keys(pluralForms).reduce(
        (max, key) => Math.max(max, parseInt(key, 10)),
        -1,
      )
      msgstrPlural = Array.from({ length: maxIndex + 1 }, (_, i) => pluralForms[i] || '')
      // Keep `msgstr` aligned with form 0 for consumers that only read msgstr.
      msgstr = msgstrPlural[0] || msgstr
    }

    const entry: PoEntry = {
      index,
      msgctxt: msgctxt || undefined,
      msgid,
      msgid_plural: hasPlural ? msgidPlural : undefined,
      msgstr,
      msgstr_plural: msgstrPlural,
      flags: flags.length ? flags : [],
      occurrences,
      tcomment: extractedComments.length ? extractedComments.join('\n') : undefined,
      translatorComments: translatorComments.length ? translatorComments : undefined,
      previousComments: previousComments.length ? previousComments : undefined,
    }

    entries.push(entry)
    index++
  }

  // Calculate stats
  const translated = entries.filter(e => isEntryTranslated(e) && !e.flags.includes('fuzzy')).length
  const untranslated = entries.filter(e => !hasTranslationText(e))
  const fuzzy = entries.filter(e => e.flags.includes('fuzzy')).length

  return {
    filename,
    metadata: {
      total_entries: entries.length,
      translated,
      untranslated: untranslated.length,
      fuzzy,
      completion_pct: entries.length > 0 ? Math.round((translated / entries.length) * 100) : 0,
    },
    all_entries: entries,
    untranslated: untranslated,
    po_headers: headers,
  }
}

/** True when every plural form (or the singular msgstr) holds text. */
function hasTranslationText(entry: PoEntry): boolean {
  if (Array.isArray(entry.msgstr_plural)) {
    return entry.msgstr_plural.length > 0 && entry.msgstr_plural.every(form => form.trim().length > 0)
  }
  return entry.msgstr.trim().length > 0
}

function isEntryTranslated(entry: PoEntry): boolean {
  return hasTranslationText(entry)
}

function unquote(s: string): string {
  let body = s.trim()
  if (body.startsWith('"')) {
    body = body.slice(1)
    if (body.endsWith('"')) body = body.slice(0, -1)
  }
  // Single-pass unescape so `\\n` (escaped backslash + n) is not turned
  // into a newline by an earlier replacement.
  return body.replace(/\\(\\|n|t|r|")/g, (_, ch: string) => {
    if (ch === 'n') return '\n'
    if (ch === 't') return '\t'
    if (ch === 'r') return '\r'
    if (ch === '"') return '"'
    return '\\'
  })
}

export function getPluralFormsCount(headers: Record<string, string> | undefined, entry?: { msgid_plural?: string; msgstr_plural?: string[] }): number {
  const raw = headers?.['Plural-Forms'] ?? headers?.['Plural-forms'] ?? ''
  const match = raw.match(/nplurals\s*=\s*(\d+)/i)
  if (match) {
    const n = parseInt(match[1], 10)
    if (Number.isFinite(n) && n > 0) return n
  }
  if (Array.isArray(entry?.msgstr_plural) && entry.msgstr_plural.length > 0) {
    return entry.msgstr_plural.length
  }
  // No metadata available. Do not invent a plural rule; default to one form.
  return 1
}

export function generatePoContent(
  entries: PoEntry[],
  headers: Record<string, string>
): string {
  let output = ''

  // Header entry
  output += '# Translation file header\n'
  output += 'msgid ""\n'
  output += 'msgstr ""\n'
  for (const [key, value] of Object.entries(headers)) {
    output += `"${key}: ${value}\\n"\n`
  }
  output += '\n'

  // Entries
  for (const entry of entries) {
    if (entry.translatorComments?.length) {
      for (const comment of entry.translatorComments) {
        for (const part of comment.split('\n')) output += `# ${part}\n`
      }
    }
    if (entry.tcomment) {
      for (const part of entry.tcomment.split('\n')) output += `#. ${part}\n`
    }
    for (const occ of entry.occurrences) {
      for (const part of occ.split('\n')) output += `#: ${part}\n`
    }
    if (entry.flags.length) {
      output += `#, ${entry.flags.join(', ')}\n`
    }
    if (entry.previousComments?.length) {
      for (const comment of entry.previousComments) {
        for (const part of comment.split('\n')) output += `#| ${part}\n`
      }
    }
    if (entry.msgctxt) {
      output += `msgctxt "${escapePo(entry.msgctxt)}"\n`
    }
    output += `msgid "${escapePo(entry.msgid)}"\n`

    if (entry.msgid_plural !== undefined || Array.isArray(entry.msgstr_plural)) {
      const forms = entry.msgstr_plural && entry.msgstr_plural.length > 0
        ? [...entry.msgstr_plural]
        : [entry.msgstr || '']
      // Keep form 0 aligned with `msgstr` when callers only edit msgstr.
      if (forms[0] !== entry.msgstr) forms[0] = entry.msgstr || ''
      output += `msgid_plural "${escapePo(entry.msgid_plural || '')}"\n`
      forms.forEach((form, formIndex) => {
        output += `msgstr[${formIndex}] "${escapePo(form)}"\n`
      })
    } else {
      output += `msgstr "${escapePo(entry.msgstr)}"\n`
    }
    output += '\n'
  }

  return output
}

function escapePo(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
}
