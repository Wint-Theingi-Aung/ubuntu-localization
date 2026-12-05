import { NextRequest, NextResponse } from 'next/server'
import { LP_MYANMAR_TEAM, UBUNTU_RELEASE } from '@/lib/constants'
import { fetchLaunchpadJson } from '@/lib/launchpad-fetch'
import { normalizeContributors, sumKarma, type LaunchpadPersonSource } from '@/lib/launchpad-stats'
import type { LaunchpadContributor } from '@/lib/types'

// Public Launchpad API — no authentication required for public teams.
const TEAM_API = `https://api.launchpad.net/1.0/~${LP_MYANMAR_TEAM.name}`
const PAGE_SIZE = 300
const CACHE_TTL_MS = 10 * 60 * 1000

interface LaunchpadTeam {
  display_name?: string
  description?: string
  team_description?: string
}

interface MembersPage {
  total_size?: number
  entries?: LaunchpadPersonSource[]
}

interface ContributorCache {
  contributors: LaunchpadContributor[]
  meta: {
    total: number
    source: string
    series: string
    fetchedAt: string
    team: string
    teamName: string
    teamUrl: string
    description: string
  }
  totalKarma: number
  fetchedAt: number
}

let cache: ContributorCache | null = null

/** Read every active member of the team, following Launchpad's pagination. */
async function fetchTeamMembers(): Promise<LaunchpadPersonSource[]> {
  const entries: LaunchpadPersonSource[] = []
  let total = 0

  for (let page = 0; page < 50; page++) {
    const data = await fetchLaunchpadJson<MembersPage>(
      `${TEAM_API}/members?ws.size=${PAGE_SIZE}&ws.start=${entries.length}`
    )
    if (page === 0) total = data.total_size ?? 0

    const next = data.entries || []
    if (next.length === 0) break
    entries.push(...next)
    if (total > 0 && entries.length >= total) break
  }

  if (total > 0 && entries.length < total) {
    throw new Error(`Launchpad returned ${entries.length} of ${total} team members`)
  }

  return entries
}

async function getContributors(): Promise<ContributorCache> {
  if (cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS) {
    return cache
  }

  const [team, members] = await Promise.all([
    fetchLaunchpadJson<LaunchpadTeam>(TEAM_API),
    fetchTeamMembers(),
  ])

  const teamName = team.display_name || LP_MYANMAR_TEAM.displayName
  const contributors = normalizeContributors(members, teamName)
  const fetchedAt = Date.now()

  cache = {
    contributors,
    meta: {
      total: contributors.length,
      source: 'Launchpad API',
      series: UBUNTU_RELEASE,
      fetchedAt: new Date(fetchedAt).toISOString(),
      team: LP_MYANMAR_TEAM.name,
      teamName,
      teamUrl: LP_MYANMAR_TEAM.url,
      description:
        team.team_description ||
        team.description ||
        'Members of the Ubuntu Burmese Localization Team ranked by Launchpad karma.',
    },
    totalKarma: sumKarma(contributors),
    fetchedAt,
  }

  return cache
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const summaryOnly = searchParams.get('summary') === '1'

  try {
    const wasCached = !!cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS
    const data = await getContributors()
    if (summaryOnly) {
      return NextResponse.json({
        meta: data.meta,
        totalKarma: data.totalKarma,
        cached: wasCached,
      })
    }
    return NextResponse.json({
      ...data,
      cached: wasCached,
    })
  } catch (error) {
    if (cache) {
      return NextResponse.json({
        ...cache,
        cached: true,
        stale: true,
        error: 'Failed to refresh contributor data from Launchpad',
      })
    }
    return NextResponse.json(
      {
        error: 'Failed to fetch contributor data from Launchpad',
        contributors: [],
        meta: {
          total: 0,
          source: 'Launchpad API',
          series: UBUNTU_RELEASE,
          fetchedAt: new Date().toISOString(),
          team: LP_MYANMAR_TEAM.name,
          teamName: LP_MYANMAR_TEAM.displayName,
          teamUrl: LP_MYANMAR_TEAM.url,
          description: '',
        },
        totalKarma: 0,
      },
      { status: 502 }
    )
  }
}
