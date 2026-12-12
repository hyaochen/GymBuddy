import { NextRequest, NextResponse } from 'next/server'
import { requireDmUser } from '@/lib/dm-access'
import { probeCode, revokeToken } from '@/lib/dm-disguise'
import { disguiseJson, setUnlockCookie } from '@/lib/dm-disguise-http'
import { allowProbe } from '@/lib/dm-probe-limit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const MAX_BODY_BYTES = 4 * 1024

/**
 * Disguise probe: body is only the text the user "sent". A hit unlocks directly (httpOnly cookie) and answers
 * { ok, u: true }; anything else (miss, rate limited, not configured) answers the same shape with u = false.
 */
export async function POST(req: NextRequest) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    const { user } = guard

    const miss = () => disguiseJson({ ok: true, u: false })

    if (Number(req.headers.get('content-length') ?? '0') > MAX_BODY_BYTES) return miss()
    let text: unknown
    try {
        text = (await req.json())?.text
    } catch {
        return miss()
    }
    if (typeof text !== 'string') return miss()

    if (!(await allowProbe(user.id))) return miss()

    const token = await probeCode(user.id, text)
    if (!token) return miss()
    // A new session replaces whatever this browser held before.
    if (guard.token) await revokeToken(user.id, guard.token)
    const res = disguiseJson({ ok: true, u: true })
    setUnlockCookie(res, token)
    return res
}
