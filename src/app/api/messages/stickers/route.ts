import { NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { requireDmUser } from '@/lib/dm-access'
import { loadLibrary } from '@/lib/sticker-store'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

// The sticker library for the chat panel: packs in order plus this user's "frequently used" list.
export async function GET() {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    // Disguised and locked: same shape, nothing real.
    if (guard.locked) {
        return NextResponse.json({ packs: [], recent: [] }, { headers: { ...NO_STORE, 'X-DM-Locked': '1' } })
    }
    return NextResponse.json(await loadLibrary(prisma, guard.user.id), { headers: NO_STORE })
}
