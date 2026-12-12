import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { dmNotFound } from '@/lib/dm-access'
import { requireStickerAdmin } from '@/lib/sticker-access'
import { parseKeywordInput } from '@/lib/dm-stickers'
import { setStickerKeywords } from '@/lib/sticker-store'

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

// Owner edit of one sticker's search keywords: { keywords: "好累, 累" } (or an array). Empty clears them.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const guard = await requireStickerAdmin()
    if (guard instanceof NextResponse) return guard
    const { id } = await params
    const data = await req.json().catch(() => null)
    if (!data || !('keywords' in data)) {
        return NextResponse.json({ error: '缺少關鍵字內容' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
    }
    const stored = await setStickerKeywords(prisma, id, parseKeywordInput(data.keywords))
    if (stored === null) return dmNotFound()
    return NextResponse.json({ keywords: stored }, { headers: { 'Cache-Control': 'private, no-store' } })
}
