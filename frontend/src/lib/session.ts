/**
 * Pure session helpers for the /translate workflow.
 *
 * Every uploaded PO file starts a brand-new translation session: batch
 * numbering restarts at 0, entry statuses are recomputed from that file alone,
 * and no review state, format errors or confirmed counts carry over from a
 * previous upload. Keeping the logic here (instead of inside the component)
 * makes the reset contract testable.
 */

/** Strings per batch. Pagination inside one session follows this size. */
export const BATCH_SIZE = 10

export type EntryStatus = 'pending' | 'reviewing' | 'confirmed'

export interface TranslationEntry {
  index: number
  msgid: string
  msgstr: string
  msgctxt?: string
  flags: string[]
  occurrences: string[]
  tcomment?: string
  status: EntryStatus
  /** Plural entries preserve their gettext plural source and forms. */
  msgid_plural?: string
  msgstr_plural?: string[]
  translatorComments?: string[]
  previousComments?: string[]
  commentOrder?: Array<{ kind: 'translator' | 'extracted' | 'reference' | 'flag' | 'previous'; value: string }>
}

/** Shape returned by POST /api/upload in `all_entries`. */
export interface UploadedPoEntry {
  index: number
  msgid: string
  msgstr: string
  msgctxt?: string
  flags: string[]
  occurrences: string[]
  tcomment?: string
  msgid_plural?: string
  msgstr_plural?: string[]
  translatorComments?: string[]
  previousComments?: string[]
  commentOrder?: Array<{ kind: 'translator' | 'extracted' | 'reference' | 'flag' | 'previous'; value: string }>
}

/**
 * True when an entry holds a usable translation. For plural entries every
 * form must be filled; a partial plural translation is never complete.
 */
export function entryHasCompleteTranslation(entry: {
  msgstr: string
  msgstr_plural?: string[]
}): boolean {
  if (Array.isArray(entry.msgstr_plural)) {
    return entry.msgstr_plural.length > 0 &&
      entry.msgstr_plural.every(form => typeof form === 'string' && form.trim().length > 0)
  }
  return typeof entry.msgstr === 'string' && entry.msgstr.trim().length > 0
}

/**
 * Eligible untranslated workload: empty/incomplete translations and fuzzy
 * entries. Already-translated non-fuzzy entries are excluded from workload.
 * Obsolete entries are excluded by the parser before upload.
 */
export function isEligibleUntranslatedEntry(entry: {
  msgstr: string
  msgstr_plural?: string[]
  flags?: string[]
}): boolean {
  const flags = entry.flags || []
  if (flags.includes('fuzzy')) return true
  return !entryHasCompleteTranslation(entry)
}

/** Everything that belongs to one upload session and must reset on re-upload. */
export interface SessionState {
  /** Unique per-upload session identifier. Every upload creates a new one. */
  sessionId: string
  entries: TranslationEntry[]
  currentBatch: number
  reviewMode: boolean
  expandedEntry: number | null
  formatErrors: Record<number, string>
  initialConfirmedCount: number
  initialUploadTimestamp: string
  originalBaseFilename: string
  /** Current `.po` template filename, including extension, from the upload. */
  templateFilename: string
}

export function stripFilenameTimestamps(name: string): string {
  // Remove known download timestamp suffixes (old and approved UTC format).
  // Applied repeatedly to avoid accumulation.
  let out = name
  const patterns = [
    /-\d{8}-\d{6}(?=\.|$)/g,          // approved: -YYYYMMDD-HHmmss
    /-\d{4}-\d{2}-\d{2}-\d{6}(?=\.|$)/g, // legacy: -YYYY-MM-DD-HHMMSS
  ]
  for (const p of patterns) out = out.replace(p, '')
  return out
}

export function formatSessionTimestamp(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}` +
    `-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
}

/** Approved UTC download timestamp: YYYYMMDD-HHmmss */
export function formatDownloadTimestamp(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}-${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}`
}

/** Stable base filename (no extension, no known timestamp suffixes). */
export function getOriginalBaseFilename(filename: string): string {
  const name = (filename || 'messages.po').replace(/[\\/]/g, '_')
  const noExt = name.replace(/\.pot?$/i, '').replace(/\.po$/i, '')
  return stripFilenameTimestamps(noExt) || 'messages'
}

export function sanitizePoFilename(name: string): string {
  const cleaned = (name || 'messages.po')
    .replace(/[\\/\x00-\x1f\x7f]/g, '_')
    .replace(/[^A-Za-z0-9._\- ()\u0080-\uFFFF]/g, '_')
    .trim()
  const withExt = cleaned.toLowerCase().endsWith('.po') ? cleaned : `${cleaned.replace(/\.pot?$/i, '').replace(/\.po$/i, '')}.po`
  return withExt || 'messages.po'
}

export function buildDownloadFilename(originalFilename: string, now: Date = new Date(), targetLang?: string): string {
  const base = getOriginalBaseFilename(originalFilename)
  const safeLang = targetLang ? String(targetLang).replace(/[^A-Za-z0-9_-]/g, '') : ''
  const langSuffix = safeLang ? `-${safeLang}` : ''
  // Avoid accumulating language suffix when re-exporting an already-exported file.
  const baseWithoutLang = langSuffix && base.toLowerCase().endsWith(langSuffix.toLowerCase())
    ? base.slice(0, -langSuffix.length)
    : base
  return sanitizePoFilename(`${baseWithoutLang}${langSuffix}-${formatDownloadTimestamp(now)}.po`)
}

/**
 * Compute the starting status of every entry in a freshly uploaded PO file.
 *
 * - empty/incomplete `msgstr` → `pending`, so the AI generates the first draft
 * - `fuzzy` flag              → `pending` with stale text dropped; a fuzzy
 *                               translation is a rejected draft, not usable
 * - otherwise                 → `confirmed`, it is already a human translation
 *
 * Every entry passed in is returned (no filtering). Use
 * `buildWorkloadEntries()` to select only the eligible untranslated workload.
 */
export function buildSessionEntries(uploaded: UploadedPoEntry[]): TranslationEntry[] {
  return uploaded.map(e => {
    const flags = e.flags || []
    const isFuzzy = flags.includes('fuzzy')
    const hasText = entryHasCompleteTranslation(e)

    if (isFuzzy) {
      return {
        ...e,
        ...(Array.isArray(e.msgstr_plural)
          ? { msgstr_plural: e.msgstr_plural.map(() => '') }
          : {}),
        flags,
        msgstr: '',
        status: 'pending' as const,
      }
    }
    return { ...e, flags, status: hasText ? ('confirmed' as const) : ('pending' as const) }
  })
}

/**
 * Build translation workload entries only: empty/incomplete translations and
 * fuzzy entries. Already-translated non-fuzzy entries are excluded from the
 * workload but remain in the original PO data for export merge.
 */
export function buildWorkloadEntries(uploaded: UploadedPoEntry[]): TranslationEntry[] {
  return buildSessionEntries(uploaded.filter(isEligibleUntranslatedEntry))
}

/** Empty state — the baseline every new session starts from. */
export function createSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function createInitialSessionState(sessionId: string = createSessionId()): SessionState {
  return {
    sessionId,
    entries: [],
    currentBatch: 0,
    reviewMode: false,
    expandedEntry: null,
    formatErrors: {},
    initialConfirmedCount: 0,
    initialUploadTimestamp: '',
    originalBaseFilename: '',
    templateFilename: '',
  }
}

/**
 * Build a completely fresh session for one uploaded PO file. The session
 * workload contains only eligible untranslated entries (empty/incomplete or
 * fuzzy). Already-translated non-fuzzy entries are excluded from workload and
 * counts, but remain in the original PO data for export merge.
 */
export function buildFreshSession(
  uploaded: UploadedPoEntry[],
  filename: string,
  now: Date = new Date(),
  sessionId: string = createSessionId(),
): SessionState {
  const entries = buildWorkloadEntries(uploaded)
  const uploadedFilename = filename || 'messages.po'
  return {
    ...createInitialSessionState(sessionId),
    entries,
    // Workload-only: newly confirmed during this session starts at 0.
    initialConfirmedCount: 0,
    originalBaseFilename: stripFilenameTimestamps(uploadedFilename.replace(/\.po$/i, '').replace(/\.pot$/i, '')),
    initialUploadTimestamp: formatSessionTimestamp(now),
    templateFilename: uploadedFilename,
  }
}

export type DraftTranslationValue = string | { msgstr: string; msgstr_plural?: string[] }

/**
 * Apply AI draft translations onto the live entry list.
 *
 * Only `pending` entries are touched: human edits (`reviewing` with changed
 * text) and confirmed translations are never overwritten by a draft.
 */
export function applyDraftTranslations(
  prev: TranslationEntry[],
  translationMap: Map<number, DraftTranslationValue>,
): TranslationEntry[] {
  if (translationMap.size === 0) return prev

  return prev.map(entry => {
    const draft = translationMap.get(entry.index)
    if (draft === undefined || entry.status !== 'pending') return entry

    const translated = typeof draft === 'string' ? draft : draft.msgstr
    const translatedPlural = typeof draft === 'string' ? undefined : draft.msgstr_plural

    if (Array.isArray(entry.msgstr_plural)) {
      const expectedForms = entry.msgstr_plural.length
      const completePlural =
        Array.isArray(translatedPlural) &&
        translatedPlural.length === expectedForms &&
        translatedPlural.every(form => form.trim().length > 0)
      if (!completePlural) return entry
      return {
        ...entry,
        msgstr: translatedPlural[0],
        msgstr_plural: [...translatedPlural],
        status: 'reviewing' as const,
      }
    }

    return { ...entry, msgstr: translated, status: 'reviewing' as const }
  })
}

/**
 * Apply a human edit to one entry. Status always follows the text: typing into
 * an empty pending field turns it into a translation awaiting review so the AI
 * never overwrites it, while emptying the field sends it back to pending so it
 * can be retried. Editing an already-confirmed entry keeps it confirmed.
 */
export function applyManualTranslation(
  entries: TranslationEntry[],
  index: number,
  msgstr: string,
): TranslationEntry[] {
  const hasText = msgstr.trim().length > 0
  return entries.map(entry => {
    if (entry.index !== index) return entry
    const updated = Array.isArray(entry.msgstr_plural)
      ? {
          ...entry,
          msgstr,
          msgstr_plural: entry.msgstr_plural.map((form, i) => (i === 0 ? msgstr : form)),
        }
      : { ...entry, msgstr }
    const complete = entryHasCompleteTranslation(updated)
    const status: EntryStatus = !hasText
      ? 'pending'
      : entry.status === 'confirmed' && complete
        ? 'confirmed'
        : 'reviewing'
    return { ...updated, status }
  })
}

/**
 * Apply a human edit to one form of a plural entry (`msgstr[formIndex]`).
 * Form 0 stays mirrored in `msgstr`; empty form text returns the entry to
 * pending only when every form is empty.
 */
export function applyManualPluralTranslation(
  entries: TranslationEntry[],
  index: number,
  formIndex: number,
  value: string,
): TranslationEntry[] {
  if (formIndex === 0) return applyManualTranslation(entries, index, value)
  return entries.map(entry => {
    if (entry.index !== index || !Array.isArray(entry.msgstr_plural)) return entry
    const forms = entry.msgstr_plural.map((form, i) => (i === formIndex ? value : form))
    const updated = { ...entry, msgstr_plural: forms }
    const complete = entryHasCompleteTranslation(updated)
    const hasAnyText = entry.msgstr.trim().length > 0 || forms.some(form => form.trim().length > 0)
    const status: EntryStatus = !hasAnyText
      ? 'pending'
      : entry.status === 'confirmed' && complete
        ? 'confirmed'
        : 'reviewing'
    return { ...updated, status }
  })
}

/** Split a list of indexes into API-sized chunks. */
export function chunkIds(ids: number[], size: number = BATCH_SIZE): number[][] {
  const chunks: number[][] = []
  for (let i = 0; i < ids.length; i += size) chunks.push(ids.slice(i, i + size))
  return chunks
}

export interface StatusCounts {
  total: number
  pending: number
  reviewing: number
  confirmed: number
}

/** Counts used by the progress bar and the header readouts. */
export function countByStatus(entries: TranslationEntry[]): StatusCounts {
  const counts: StatusCounts = { total: entries.length, pending: 0, reviewing: 0, confirmed: 0 }
  for (const e of entries) {
    if (e.status === 'confirmed') counts.confirmed++
    else if (e.status === 'reviewing') counts.reviewing++
    else counts.pending++
  }
  return counts
}

/**
 * How many strings still have no translation at all. This is the only number
 * the progress header shows: a string counts as remaining until a translation
 * (draft or human) is sitting in its field.
 */
export function countUntranslated(entries: TranslationEntry[]): number {
  let remaining = 0
  for (const e of entries) {
    if (e.status === 'pending' || !entryHasCompleteTranslation(e)) remaining++
  }
  return remaining
}

/**
 * How many entries of a batch the Confirm action would actually confirm:
 * awaiting review, holding a translation, and free of format-specifier
 * problems.
 *
 * Confirmed entries, empty translations and entries that still need a format
 * fix are excluded, so a count of 0 always means "nothing to confirm" and the
 * action is not shown — an emptied field can never be confirmed by the batch
 * action.
 */
export function confirmableCount(
  entries: TranslationEntry[],
  formatErrors: Record<number, string>,
): number {
  return entries.filter(e =>
    e.status === 'reviewing' && entryHasCompleteTranslation(e) && !formatErrors[e.index]
  ).length
}

/**
 * True when nothing in the batch is still waiting for a human decision.
 *
 * Strings the AI did not answer for stay `pending` and do NOT hold the batch
 * back: they remain visible in review as untranslated, and the batch can move
 * on once every translated string has been checked. Only `reviewing` entries —
 * a translation that still needs a look — keep the batch from progressing.
 */
export function isBatchResolved(entries: TranslationEntry[]): boolean {
  return entries.length > 0 && entries.every(e => e.status !== 'reviewing')
}

/**
 * After a batch is fully confirmed, find the next batch that still holds a
 * non-confirmed entry. Returns `totalBatches` when every batch is done.
 */
export function findBatchToAdvance(
  entries: TranslationEntry[],
  currentBatch: number,
  batchSize: number = BATCH_SIZE,
): number {
  const totalBatches = Math.ceil(entries.length / batchSize)
  let nextBatch = currentBatch + 1
  while (nextBatch < totalBatches) {
    const start = nextBatch * batchSize
    const batch = entries.slice(start, start + batchSize)
    if (batch.some(e => e.status !== 'confirmed')) break
    nextBatch++
  }
  return nextBatch
}

/**
 * Bulk-confirm eligible entries in one batch.
 * Only reviewing entries with complete translation and no format error are confirmed.
 * Uses array-position batch slicing (not original PO index ranges), because
 * workload entries may have sparse/non-contiguous original indices.
 * Returns the same array reference when nothing changes.
 */
export function confirmBatchEntries(
  entries: TranslationEntry[],
  batchIndex: number,
  formatErrors: Record<number, string> = {},
  batchSize = BATCH_SIZE,
): TranslationEntry[] {
  const start = batchIndex * batchSize
  const end = start + batchSize
  const batchIndexes = new Set(entries.slice(start, end).map(e => e.index))
  if (batchIndexes.size === 0) return entries

  let changed = false
  const next = entries.map(e => {
    if (
      batchIndexes.has(e.index) &&
      e.status !== 'confirmed' &&
      entryHasCompleteTranslation(e) &&
      !formatErrors[e.index]
    ) {
      changed = true
      return { ...e, status: 'confirmed' as const }
    }
    return e
  })
  return changed ? next : entries
}

/** Indexes still waiting for an AI draft in a snapshot of the session. */
export function pendingDraftIndexes(entries: TranslationEntry[]): number[] {
  return entries
    .filter(e => e.status === 'pending' && e.msgid.trim().length > 0)
    .map(e => e.index)
}
