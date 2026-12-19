import { NextRequest, NextResponse } from 'next/server'
import { translateBatch, verifyTranslation } from '@/lib/translate'
import { getGlossaryForTranslation, initDB } from '@/lib/db'

const LANGUAGES: Record<string, string> = {
  my: 'Burmese',
  shn: 'Shan',
  mnw: 'Mon',
  ksw: 'S\'gaw Karen',
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { entries, target_lang } = body

    if (!entries || !Array.isArray(entries) || entries.length === 0) {
      return NextResponse.json(
        { error: 'No entries provided for translation.' },
        { status: 400 }
      )
    }

    const langCode = target_lang || 'my'
    const langName = LANGUAGES[langCode] || 'Burmese'

    // Fetch glossary terms for the target language
    let glossaryTerms: { en: string; translated: string; note: string }[] = []
    try {
      await initDB()
      glossaryTerms = await getGlossaryForTranslation(langCode)
    } catch {
      // Glossary fetch failed — continue without glossary context
    }

    // Extract msgids
    const msgids = entries.map((e: { msgid: string }) => e.msgid)

    // Translate the batch (with glossary context). The call is chunked and
    // retried internally, so one unanswered string never stops the others:
    // `slots` lines up with `entries` (a null slot means that string has no
    // usable translation) and `failures` explains every null.
    const { slots, failures } = await translateBatch(msgids, langName, langCode, glossaryTerms)
    const failureByPosition = new Map(failures.map(f => [f.index, f]))

    const results: Array<{
      index: number
      msgid: string
      translated: string
      qa_passed: boolean
      qa_checks: ReturnType<typeof verifyTranslation>['checks']
    }> = []
    const failed: number[] = []
    const failureReasons: Array<{ index: number; reason: string; kind: string }> = []

    entries.forEach((entry: { index: number; msgid: string }, i: number) => {
      const translated = slots[i]
      if (typeof translated !== 'string' || translated.trim().length === 0) {
        failed.push(entry.index)
        const failure = failureByPosition.get(i)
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
