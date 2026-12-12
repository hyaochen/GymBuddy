import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { dmNotFound } from '@/lib/dm-access'
import { cleanPackName } from '@/lib/dm-stickers'
import { requireStickerAdmin } from '@/lib/sticker-access'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const guard = await requireStickerAdmin()
    if (guard instanceof NextResponse) return guard
    const { id } = await params
    const data = await req.json().catch(() => null)
    const res = await prisma.dmStickerPack.updateMany({ where: { id }, data: { name: cleanPackName(data?.name) } })
    if (res.count === 0) return dmNotFound()
    return NextResponse.json({ ok: true }, { headers: NO_STORE })
}

// Delete a whole pack with its stickers (cascade). Messages that used them show "sticker removed".
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const guard = await requireStickerAdmin()
    if (guard instanceof NextResponse) return guard
    const { id } = await params
    const res = await prisma.dmStickerPack.deleteMany({ where: { id } })
    if (res.count === 0) return dmNotFound()
    return NextResponse.json({ ok: true }, { headers: NO_STORE })
}
