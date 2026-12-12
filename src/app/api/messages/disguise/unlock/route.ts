import { NextRequest, NextResponse } from 'next/server'
import { requireDmUser } from '@/lib/dm-access'
import { unlockWithPin } from '@/lib/dm-disguise'
import { disguiseJson, setUnlockCookie } from '@/lib/dm-disguise-http'
import { createRateLimiter } from '@/lib/rate-limiter'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const limiter = createRateLimiter({ namespace: 'dm:unlock', maxAttempts: 20, windowMs: 60 * 1000 })

/**
 * Challenge + PIN. Every failure (wrong PIN, stale challenge, locked out, rate limited) looks the same:
 * 200 { ok: false } and no cookie. Success sets the httpOnly unlock cookie.
 */
export async function POST(req: NextRequest) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    const { user } = guard

    const fail = () => disguiseJson({ ok: false })
    let body: { challenge?: unknown; pin?: unknown }
    try {
        body = await req.json()
    } catch {
        return fail()
    }
    if (await limiter.isBlocked(user.id)) return fail()
    await limiter.record(user.id)

    const token = await unlockWithPin(user.id, body?.challenge, body?.pin)
    if (!token) return fail()
    const res = disguiseJson({ ok: true })
    setUnlockCookie(res, token)
    return res
}
