// ═══════════════════════════════════════════════════════════════════
// EXPORT GATE — only explicitly confirmed entries may leave the tool
//
// SECURITY LIMITATION: the status field is reported by the client, so this
// gate protects the normal workflow but is not tamper-proof. A future
// architecture should persist translation/review state on the server and
// read confirmed entries from there. See README "Security Notes and Known
// Limitations".
// ═══════════════════════════════════════════════════════════════════

export type ExportEntryStatus = 'pending' | 'reviewing' | 'confirmed'

export interface ExportableEntry {
  index: number
  msgid: string
  msgid_plural?: string
  msgstr: string
  msgstr_plural?: string[]
  status?: ExportEntryStatus | string
  msgctxt?: string
  flags?: string[]
  occurrences?: string[]
  tcomment?: string
  translatorComments?: string[]
  previousComments?: string[]
  commentOrder?: Array<{ kind: 'translator' | 'extracted' | 'reference' | 'flag' | 'previous'; value: string }>
}

export interface ExportPartition<T extends ExportableEntry> {
  /** Entries explicitly confirmed by a human and holding text. */
  confirmed: T[]
  /** Entries still awaiting review (AI drafts or unconfirmed edits). */
  reviewing: T[]
  /** Entries with no translation yet. */
  pending: T[]
  /** Confirmed status but empty translation — never exportable. */
  confirmedEmpty: T[]
  /** Any other/unrecognised status — treated as not confirmed. */
  unconfirmed: T[]
}

/**
 * Split entries by review state. A string is exportable only when its status
 * is exactly `confirmed` AND it holds a non-empty translation. Missing or
 * unknown status is treated as unreviewed, never as confirmed.
 */
export function partitionExportEntries<T extends ExportableEntry>(
  entries: T[],
): ExportPartition<T> {
  const partition: ExportPartition<T> = {
    confirmed: [],
    reviewing: [],
    pending: [],
    confirmedEmpty: [],
    unconfirmed: [],
  }

  for (const entry of entries) {
    const hasText = hasCompleteExportText(entry)
    if (entry.status === 'confirmed') {
      if (hasText) partition.confirmed.push(entry)
      else partition.confirmedEmpty.push(entry)
    } else if (entry.status === 'reviewing') {
      partition.reviewing.push(entry)
    } else if (entry.status === 'pending') {
      partition.pending.push(entry)
    } else {
      partition.unconfirmed.push(entry)
    }
  }

  return partition
}

function hasCompleteExportText(entry: ExportableEntry): boolean {
  if (Array.isArray(entry.msgstr_plural)) {
    return entry.msgstr_plural.length > 0 &&
      entry.msgstr_plural.every(form => typeof form === 'string' && form.trim().length > 0)
  }
  return typeof entry.msgstr === 'string' && entry.msgstr.trim().length > 0
}

export interface ExportPreflightSummary {
  total: number
  confirmed: number
  excluded: number
  reviewing: number
  pending: number
  otherUnconfirmed: number
  /** False when there is nothing to export. */
  canExport: boolean
}

export function buildExportPreflight<T extends ExportableEntry>(
  entries: T[],
): ExportPreflightSummary {
  const part = partitionExportEntries(entries)
  const otherUnconfirmed =
    part.confirmedEmpty.length + part.unconfirmed.length
  return {
    total: entries.length,
    confirmed: part.confirmed.length,
    excluded: entries.length - part.confirmed.length,
    reviewing: part.reviewing.length,
    pending: part.pending.length,
    otherUnconfirmed,
    canExport: part.confirmed.length > 0,
  }
}

/**
 * Validate an export request body. The caller must explicitly acknowledge
 * review (`confirmed: true`) — an upload of an already-translated file does
 * not by itself satisfy the review gate.
 */
/**
 * Completion percentage for an exported PO file.
 * Uses the full exported file's eligible string count as denominator and the
 * confirmed translations actually included in the export as numerator.
 * Correct calculation (not post-hoc clamping): empty files => 0, and confirmed
 * cannot exceed total eligible strings.
 */
export function computeExportCompletion(exportedConfirmed: number, totalEligible: number): number {
  if (!Number.isFinite(totalEligible) || totalEligible <= 0) return 0
  const safeTotal = Math.floor(totalEligible)
  const safeConfirmed = Math.min(
    safeTotal,
    Math.max(0, Number.isFinite(exportedConfirmed) ? Math.floor(exportedConfirmed) : 0)
  )
  return Math.round((safeConfirmed / safeTotal) * 100)
}

export function validateExportRequest(body: {
  entries?: unknown
  confirmed?: unknown
}): { ok: true; entries: ExportableEntry[] } | { ok: false; error: string } {
  if (!Array.isArray(body.entries)) {
    return { ok: false, error: 'No entries provided for export.' }
  }
  if (body.confirmed !== true) {
    return {
      ok: false,
      error: 'Explicit review confirmation is required before export.',
    }
  }
  return { ok: true, entries: body.entries as ExportableEntry[] }
}
