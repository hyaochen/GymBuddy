import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { dmNotFound } from '@/lib/dm-access'
import { requireStickerAdmin } from '@/lib/sticker-access'

export const dynamic = 'force-dynamic'

// Delete one sticker. Messages that used it stay and show "sticker removed" (FK is SetNull).
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const guard = await requireStickerAdmin()
    if (guard instanceof NextResponse) return guard
    const { id } = await params
    const res = await prisma.dmSticker.deleteMany({ where: { id } })
    if (res.count === 0) return dmNotFound()
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'private, no-store' } })
}
