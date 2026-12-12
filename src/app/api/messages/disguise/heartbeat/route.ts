import { NextResponse } from 'next/server'
import { requireDmUser } from '@/lib/dm-access'
import { extendUnlock } from '@/lib/dm-disguise'
import { disguiseJson } from '@/lib/dm-disguise-http'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Keep-alive from an active, unlocked client. Tells it whether the server still considers it unlocked. */
export async function POST() {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    if (!guard.disguised) return disguiseJson({ unlocked: true })
    const unlocked = await extendUnlock(guard.user.id, guard.token)
    return disguiseJson({ unlocked })
}
