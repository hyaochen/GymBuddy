import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { STICKER_PACKS_MAX, cleanPackName } from '@/lib/dm-stickers'
import { requireStickerAdmin } from '@/lib/sticker-access'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

function json(data: unknown, status = 200) {
    return NextResponse.json(data, { status, headers: NO_STORE })
}

// Create an empty pack at the end of the list.
export async function POST(req: NextRequest) {
    const guard = await requireStickerAdmin()
    if (guard instanceof NextResponse) return guard
    const data = await req.json().catch(() => null)
    if ((await prisma.dmStickerPack.count()) >= STICKER_PACKS_MAX) {
        return json({ error: `最多 ${STICKER_PACKS_MAX} 組` }, 400)
    }
    const last = await prisma.dmStickerPack.aggregate({ _max: { sortOrder: true } })
    const pack = await prisma.dmStickerPack.create({
        data: { name: cleanPackName(data?.name), sortOrder: (last._max.sortOrder ?? -1) + 1 },
        select: { id: true, name: true },
    })
    return json({ pack: { ...pack, stickers: [] } }, 201)
}

// Reorder packs: { ids: [packId, ...] } in the wanted order.
export async function PUT(req: NextRequest) {
    const guard = await requireStickerAdmin()
    if (guard instanceof NextResponse) return guard
    const data = await req.json().catch(() => null)
    const ids: unknown = data?.ids
    if (!Array.isArray(ids) || ids.some(x => typeof x !== 'string') || new Set(ids).size !== ids.length) {
        return json({ error: '排序內容格式錯誤' }, 400)
    }
    const found = await prisma.dmStickerPack.count({ where: { id: { in: ids as string[] } } })
    if (found !== ids.length) return json({ error: '有貼圖組不存在' }, 400)
    await prisma.$transaction((ids as string[]).map((id, i) => prisma.dmStickerPack.update({ where: { id }, data: { sortOrder: i } })))
    return json({ ok: true })
}
