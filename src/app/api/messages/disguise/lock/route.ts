import { NextResponse } from 'next/server'
import { requireDmUser } from '@/lib/dm-access'
import { revokeToken } from '@/lib/dm-disguise'
import { clearUnlockCookie, disguiseJson } from '@/lib/dm-disguise-http'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Lock this device: revoke its unlock token and drop the cookie. Safe to call when already locked. */
export async function POST() {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    await revokeToken(guard.user.id, guard.token)
    const res = disguiseJson({ ok: true })
    clearUnlockCookie(res)
    return res
}
