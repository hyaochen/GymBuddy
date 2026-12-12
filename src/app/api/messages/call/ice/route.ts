import { NextResponse } from 'next/server'
import { dmNotFound, requireDmUser } from '@/lib/dm-access'
import { getCallHub } from '@/lib/call-service'
import { getIceServers } from '@/lib/call-ice'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET() {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    // Locked: no TURN credentials, unless this person is part of a live call (ICE restart).
    if (guard.locked && !getCallHub().isParticipant(guard.user.id)) return dmNotFound()
    const { iceServers, ttl } = await getIceServers()
    return NextResponse.json({ iceServers, ttl }, { headers: { 'Cache-Control': 'private, no-store' } })
}
