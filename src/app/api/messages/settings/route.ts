import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { requireDmUser } from '@/lib/dm-access'

export const dynamic = 'force-dynamic'
const NO_STORE = { 'Cache-Control': 'private, no-store' }

export async function GET() {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    // Locked: a fixed answer, the stored setting is not read.
    if (guard.locked) return NextResponse.json({ dmNotify: true }, { headers: NO_STORE })
    const profile = await prisma.userProfile.findUnique({
        where: { userId: guard.user.id },
        select: { dmNotify: true },
    })
    return NextResponse.json({ dmNotify: profile?.dmNotify ?? true }, { headers: NO_STORE })
}

// Only ever changes the caller's own setting.
export async function PUT(req: NextRequest) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    if (guard.locked) return NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE })
    let body: { dmNotify?: unknown }
    try {
        body = await req.json()
    } catch {
        return NextResponse.json({ error: '請求內容格式錯誤' }, { status: 400, headers: NO_STORE })
    }
    if (typeof body.dmNotify !== 'boolean') {
        return NextResponse.json({ error: '參數錯誤' }, { status: 400, headers: NO_STORE })
    }
    const profile = await prisma.userProfile.upsert({
        where: { userId: guard.user.id },
        update: { dmNotify: body.dmNotify },
        create: { userId: guard.user.id, dmNotify: body.dmNotify },
        select: { dmNotify: true },
    })
    return NextResponse.json({ dmNotify: profile.dmNotify }, { headers: NO_STORE })
}
