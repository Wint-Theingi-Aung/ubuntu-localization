import { NextRequest, NextResponse } from 'next/server'
import { translateBatch, translatePluralEntry, verifyTranslation, verifyPluralTranslation } from '@/lib/translate'
import { getGlossaryForTranslation, initDB } from '@/lib/db'
import { checkRequestRateLimit, isSupportedTranslationLang, rateLimitResponse } from '@/lib/api-guard'

const LANGUAGES: Record<string, string> = {
  my: 'Burmese',
  shn: 'Shan',
  mnw: 'Mon',
  ksw: "S'gaw Karen",
}

const MAX_BATCH_ENTRIES = 50

export async function POST(request: NextRequest) {
  try {
    const rate = checkRequestRateLimit(request, {
      scope: 'translate',
      limit: 30,
      windowMs: 60_000,
    })
    if (!rate.ok) {
      const limited = rateLimitResponse(rate.resetAt)
      return NextResponse.json(limited.body, { status: limited.status, headers: limited.headers })
    }

    const body = await request.json()
    const { entries, target_lang } = body

    if (!entries || !Array.isArray(entries) || entries.length === 0) {
      return NextResponse.json(
        { error: 'No entries provided for translation.' },
        { status: 400 }
      )
    }

    if (entries.length > MAX_BATCH_ENTRIES) {
      return NextResponse.json(
        { error: `Too many entries. Maximum batch size is ${MAX_BATCH_ENTRIES}.` },
        { status: 400 }
      )
    }

    const langCode = target_lang || 'my'
    if (!isSupportedTranslationLang(langCode)) {
      return NextResponse.json(
        { error: `Unsupported language code "${String(langCode)}". Supported: my, shn, mnw, ksw.` },
        { status: 400 }
      )
    }
    const langName = LANGUAGES[langCode] || 'Burmese'

    // Fetch glossary terms for the target language
    let glossaryTerms: { en: string; translated: string; note: string }[] = []
    try {
      await initDB()
      glossaryTerms = await getGlossaryForTranslation(langCode)
    } catch {
      // Glossary fetch failed — continue without glossary context
    }

    type ReqEntry = { index: number; msgid: string; msgid_plural?: string; nplurals?: number }

    const isPluralEntry = (e: ReqEntry) =>
      typeof e.msgid_plural === 'string' && e.msgid_plural.length > 0

    const singularPositions: number[] = []
    const pluralPositions: number[] = []
    ;(entries as ReqEntry[]).forEach((e, i) => {
      if (isPluralEntry(e)) pluralPositions.push(i)
      else singularPositions.push(i)
    })

    // Translate singular entries via the existing batch path (behavior preserved).
    const singularTexts = singularPositions.map(i => (entries[i] as ReqEntry).msgid)
    const singularResult = singularPositions.length > 0
      ? await translateBatch(singularTexts, langName, langCode, glossaryTerms)
      : { slots: [] as (string | null)[], failures: [] as Array<{ index: number; reason: string; kind: 'rate_limit' | 'untranslated' | 'error' }> }
    const singularFailureByPosition = new Map(singularResult.failures.map(f => [f.index, f]))

    // Translate plural entries individually so each required form is produced.
    // All plural entries share one budget below the frontend's 90s request
    // timeout, so multiple retrying entries cannot overrun it.
    const pluralDeadline = Date.now() + 75_000
    const pluralResults = new Map<number, Awaited<ReturnType<typeof translatePluralEntry>>>()
    for (const pos of pluralPositions) {
      const e = entries[pos] as ReqEntry
      const npluralsRaw = typeof e.nplurals === 'number' && e.nplurals > 0 ? e.nplurals : 1
      const nplurals = Math.max(1, Math.min(10, Math.floor(npluralsRaw)))
      const result = await translatePluralEntry(
        { index: pos, msgid: e.msgid, msgid_plural: e.msgid_plural || '', nplurals },
        langName,
        langCode,
        glossaryTerms,
        { totalTimeoutMs: 75_000 },
        pluralDeadline,
      )
      pluralResults.set(pos, result)
    }

    const results: Array<{
      index: number
      msgid: string
      translated: string
      translated_plural?: string[]
      qa_passed: boolean
      qa_checks: ReturnType<typeof verifyTranslation>['checks']
    }> = []
    const failed: number[] = []
    const failureReasons: Array<{ index: number; reason: string; kind: string }> = []

    entries.forEach((entry: ReqEntry, i: number) => {
      if (isPluralEntry(entry)) {
        const pr = pluralResults.get(i)
        const nplurals = Math.max(1, Math.min(10, Math.floor(
          typeof entry.nplurals === 'number' && entry.nplurals > 0 ? entry.nplurals : 1,
        )))
        if (
          !pr || !Array.isArray(pr.forms) || pr.forms.length !== nplurals ||
          pr.forms.some(f => typeof f !== 'string' || f.trim().length === 0)
        ) {
          failed.push(entry.index)
          failureReasons.push({
            index: entry.index,
            reason: pr?.reason ||
              `incomplete plural translation: got ${pr?.forms?.length ?? 0} form(s), expected ${nplurals} non-empty form(s)`,
            kind: pr?.kind || 'untranslated',
          })
          return
        }
        const qa = verifyPluralTranslation(entry.msgid, entry.msgid_plural, pr.forms, entry.index, langCode)
        results.push({
          index: entry.index,
          msgid: entry.msgid,
          translated: pr.forms[0] || '',
          translated_plural: pr.forms,
          qa_passed: qa.passed,
          qa_checks: qa.checks,
        })
        return
      }

      const singularPos = singularPositions.indexOf(i)
      const translated = singularPos >= 0 ? singularResult.slots[singularPos] : null
      if (typeof translated !== 'string' || translated.trim().length === 0) {
        failed.push(entry.index)
        const failure = singularPos >= 0 ? singularFailureByPosition.get(singularPos) : undefined
        failureReasons.push({
          index: entry.index,
          reason: failure?.reason || 'no usable translation was returned',
          kind: failure?.kind || 'untranslated',
        })
        return
      }
      const qa = verifyTranslation(entry.msgid, translated, entry.index, langCode)
      results.push({
        index: entry.index,
        msgid: entry.msgid,
        translated,
        qa_passed: qa.passed,
        qa_checks: qa.checks,
      })
    })

    // Nothing usable came back — surface it as an error the UI can show. A
    // pure rate-limit sweep gets its own status so the UI can say so.
    if (results.length === 0) {
      const onlyRateLimit =
        failureReasons.length > 0 && failureReasons.every(f => f.kind === 'rate_limit')
      if (onlyRateLimit) {
        return NextResponse.json(
          { error: 'Rate limit reached. Please wait a moment and try again.', failures: failureReasons },
          { status: 429 }
        )
      }
      return NextResponse.json(
        {
          error: 'Gemini returned no usable translations for this batch. Please try again.',
          failures: failureReasons,
        },
        { status: 502 }
      )
    }

    const passed = results.filter((r: { qa_passed: boolean }) => r.qa_passed).length

    return NextResponse.json({
      translations: results,
      summary: {
        total: results.length,
        passed,
        failed: results.length - passed,
        untranslated: failed.length,
      },
      failed_indexes: failed,
      failures: failureReasons,
    })
  } catch (error) {
    console.error('Translation error:', error)

    // Handle rate limiting
    if (error instanceof Error && error.message.includes('429')) {
      return NextResponse.json(
        { error: 'Rate limit reached. Please wait a moment and try again.' },
        { status: 429 }
      )
    }

    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Translation failed' },
      { status: 500 }
    )
  }
}
