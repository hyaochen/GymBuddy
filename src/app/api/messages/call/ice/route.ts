import { NextResponse } from 'next/server'
import { requireDmUser } from '@/lib/dm-access'
import { getIceServers } from '@/lib/call-ice'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET() {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    const { iceServers, ttl } = await getIceServers()
    return NextResponse.json({ iceServers, ttl }, { headers: { 'Cache-Control': 'private, no-store' } })
}
