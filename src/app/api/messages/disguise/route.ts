import { NextRequest, NextResponse } from 'next/server'
import { requireDmUser } from '@/lib/dm-access'
import { removeDisguise, saveDisguise } from '@/lib/dm-disguise'
import { clearUnlockCookie, disguiseJson } from '@/lib/dm-disguise-http'
import { createRateLimiter } from '@/lib/rate-limiter'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const limiter = createRateLimiter({ namespace: 'dm:disguise-settings', maxAttempts: 10, windowMs: 60 * 1000 })

async function readBody(req: NextRequest): Promise<Record<string, unknown> | null> {
    try {
        const b = await req.json()
        return b && typeof b === 'object' ? (b as Record<string, unknown>) : null
    } catch {
        return null
    }
}

/** Set or change the secret phrase (only possible while unlocked). Ends with every device locked. */
export async function PUT(req: NextRequest) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse || guard.locked) return guard instanceof NextResponse ? guard : NextResponse.json({ error: 'Not found' }, { status: 404 })
    const body = await readBody(req)
    if (!body) return disguiseJson({ error: 'bad-input' }, 400)
    if (await limiter.isBlocked(guard.user.id)) return disguiseJson({ error: 'rate-limited' }, 429)
    await limiter.record(guard.user.id)

    const result = await saveDisguise(guard.user.id, { code: body.code })
    if (!result.ok) return disguiseJson({ error: result.error }, 400)
    const res = disguiseJson({ ok: true })
    clearUnlockCookie(res)
    return res
}

/** Turn disguise off (only possible while unlocked). */
export async function DELETE() {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse || guard.locked) return guard instanceof NextResponse ? guard : NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (await limiter.isBlocked(guard.user.id)) return disguiseJson({ error: 'rate-limited' }, 429)
    await limiter.record(guard.user.id)

    await removeDisguise(guard.user.id)
    const res = disguiseJson({ ok: true })
    clearUnlockCookie(res)
    return res
}
