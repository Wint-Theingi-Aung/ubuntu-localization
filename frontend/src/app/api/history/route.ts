// ═══════════════════════════════════════════════════════════════════
// /api/history — Translation history (GET/POST/DELETE)
//
// Every operation is scoped to the authenticated session. The user id is
// never read from the request body or query string, so one account can
// neither read nor delete another account's history.
// ═══════════════════════════════════════════════════════════════════

import { NextRequest, NextResponse } from 'next/server'
import { clearDbHistory, getDbHistory, recordDbHistory, initDB } from '@/lib/db'
import { getAuthUser } from '@/lib/auth'

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200

function parseLimit(raw: string | null): number {
  const parsed = parseInt(raw || '', 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_LIMIT
  return Math.min(parsed, MAX_LIMIT)
}

// ── GET: Fetch the signed-in user's translation history ────────

export async function GET(request: NextRequest) {
  try {
    await initDB()

    const user = await getAuthUser(request)
    if (!user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 },
      )
    }

    const url = new URL(request.url)
    const limit = parseLimit(url.searchParams.get('limit'))
    const entries = await getDbHistory(user.id, limit)

    return NextResponse.json({
      entries: entries.map((e) => ({
        id: String(e.id),
        timestamp: new Date(e.created_at).getTime(),
        action: e.action,
        description: e.description,
        descriptionKey: e.description_key,
        descriptionParams: e.description_params,
        language: e.language,
        details: e.details,
        detailsKey: e.details_key,
        detailsParams: e.details_params,
      })),
    })
  } catch (error) {
    console.error('History fetch error:', error)
    return NextResponse.json(
      { error: 'Failed to fetch history' },
      { status: 500 },
    )
  }
}

// ── POST: Record a history entry for the signed-in user ────────

export async function POST(request: NextRequest) {
  try {
    await initDB()

    const user = await getAuthUser(request)
    if (!user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 },
      )
    }

    const body = await request.json()
    const { action, description, descriptionKey, descriptionParams, language, details, detailsKey, detailsParams } = body

    if (!action || typeof action !== 'string' || !description || typeof description !== 'string') {
      return NextResponse.json(
        { error: 'action and description are required' },
        { status: 400 },
      )
    }

    await recordDbHistory({
      userId: user.id,
      action,
      description,
      descriptionKey,
      descriptionParams,
      language,
      details,
      detailsKey,
      detailsParams,
    })

    return NextResponse.json({ success: true }, { status: 201 })
  } catch (error) {
    console.error('History record error:', error)
    return NextResponse.json(
      { error: 'Failed to record history' },
      { status: 500 },
    )
  }
}

// ── DELETE: Clear the signed-in user's server-side history ─────

export async function DELETE(request: NextRequest) {
  try {
    await initDB()

    const user = await getAuthUser(request)
    if (!user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 },
      )
    }

    const deleted = await clearDbHistory(user.id)
    return NextResponse.json({ success: true, deleted })
  } catch (error) {
    console.error('History delete error:', error)
    return NextResponse.json(
      { error: 'Failed to clear history' },
      { status: 500 },
    )
  }
}
