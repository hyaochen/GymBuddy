import { NextRequest, NextResponse } from 'next/server'
import { requireDmUser } from '@/lib/dm-access'
import { probeCode } from '@/lib/dm-disguise'
import { disguiseJson } from '@/lib/dm-disguise-http'
import { createRateLimiter } from '@/lib/rate-limiter'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// Every "send" in the fake chat lands here, so the limits are generous but a brute force still stalls.
const perMinute = createRateLimiter({ namespace: 'dm:probe:min', maxAttempts: 30, windowMs: 60 * 1000 })
const perHour = createRateLimiter({ namespace: 'dm:probe:hour', maxAttempts: 200, windowMs: 60 * 60 * 1000 })

const MAX_BODY_BYTES = 4 * 1024

/**
 * Disguise probe: body is only the text the user "sent". A hit returns a one-time challenge,
 * anything else (miss, rate limited, not configured) returns the same shape with c = null.
 */
export async function POST(req: NextRequest) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    const { user } = guard

    const miss = () => disguiseJson({ ok: true, c: null })

    if (Number(req.headers.get('content-length') ?? '0') > MAX_BODY_BYTES) return miss()
    let text: unknown
    try {
        text = (await req.json())?.text
    } catch {
        return miss()
    }
    if (typeof text !== 'string') return miss()

    if ((await perMinute.isBlocked(user.id)) || (await perHour.isBlocked(user.id))) return miss()
    await perMinute.record(user.id)
    await perHour.record(user.id)

    const challenge = await probeCode(user.id, text)
    return disguiseJson({ ok: true, c: challenge })
}
