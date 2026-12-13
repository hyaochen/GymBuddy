import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { requireDmUser } from '@/lib/dm-access'
import { cleanPeerAlias, getPeerNameInfo, PEER_ALIAS_MAX } from '@/lib/dm-alias'

export const dynamic = 'force-dynamic'
const NO_STORE = { 'Cache-Control': 'private, no-store' }

export async function GET() {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    // Locked: a fixed answer, the stored setting is not read.
    if (guard.locked) return NextResponse.json({ dmNotify: true, peerAlias: '', peerName: '' }, { headers: NO_STORE })
    const profile = await prisma.userProfile.findUnique({
        where: { userId: guard.user.id },
        select: { dmNotify: true },
    })
    // peerAlias is the saved alias ('' when none); peerName is what this viewer sees: the alias, else the
    // other person's normal name (read only when there is no alias, never their avatar).
    const info = await getPeerNameInfo(guard.user.id, guard.peerId)
    return NextResponse.json(
        { dmNotify: profile?.dmNotify ?? true, peerAlias: info.alias ?? '', peerName: info.name },
        { headers: NO_STORE },
    )
}

// Only ever changes the caller's own setting.
export async function PUT(req: NextRequest) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    if (guard.locked) return NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE })
    let body: { dmNotify?: unknown; peerAlias?: unknown }
    try {
        body = await req.json()
    } catch {
        return NextResponse.json({ error: '請求內容格式錯誤' }, { status: 400, headers: NO_STORE })
    }
    const data: { dmNotify?: boolean; dmPeerAlias?: string | null } = {}
    if (body.dmNotify !== undefined) {
        if (typeof body.dmNotify !== 'boolean') return NextResponse.json({ error: '參數錯誤' }, { status: 400, headers: NO_STORE })
        data.dmNotify = body.dmNotify
    }
    if (body.peerAlias !== undefined) {
        // Empty string clears the alias (the other person's name is shown again); anything else must be 1 to PEER_ALIAS_MAX characters.
        if (typeof body.peerAlias === 'string' && body.peerAlias.trim() === '') data.dmPeerAlias = null
        else {
            const alias = cleanPeerAlias(body.peerAlias)
            if (!alias) return NextResponse.json({ error: `代稱需為 1 到 ${PEER_ALIAS_MAX} 個字` }, { status: 400, headers: NO_STORE })
            data.dmPeerAlias = alias
        }
    }
    if (Object.keys(data).length === 0) return NextResponse.json({ error: '參數錯誤' }, { status: 400, headers: NO_STORE })
    const profile = await prisma.userProfile.upsert({
        where: { userId: guard.user.id },
        update: data,
        create: { userId: guard.user.id, ...data },
        select: { dmNotify: true, dmPeerAlias: true },
    })
    const info = await getPeerNameInfo(guard.user.id, guard.peerId)
    return NextResponse.json(
        { dmNotify: profile.dmNotify, peerAlias: cleanPeerAlias(profile.dmPeerAlias) ?? '', peerName: info.name },
        { headers: NO_STORE },
    )
}
