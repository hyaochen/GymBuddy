import { NextResponse } from 'next/server'
import { requireDmUser } from '@/lib/dm-access'
import { getPeerNameInfo, getUnlockedPeerName } from '@/lib/dm-alias'

export const dynamic = 'force-dynamic'
const NO_STORE = { 'Cache-Control': 'private, no-store' }

/**
 * The name to show for the other person once the conversation is open (T-GB-027j). Locked: 404, nothing real.
 * Unlocked with disguise on: the peer's normal name (the only place it is handed out; the client drops it
 * the moment it locks). Without disguise: the same name the page already carried (alias, else normal name).
 */
export async function GET() {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    if (guard.locked) return NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE })
    const peerName = guard.disguised
        ? await getUnlockedPeerName(guard.peerId)
        : (await getPeerNameInfo(guard.user.id, guard.peerId)).name
    return NextResponse.json({ peerName }, { headers: NO_STORE })
}
