import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { STICKER_MAX_BYTES } from '@/lib/dm-stickers'
import { requireStickerAdmin } from '@/lib/sticker-access'
import { addStickerToPack } from '@/lib/sticker-store'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

function json(data: unknown, status = 200) {
    return NextResponse.json(data, { status, headers: NO_STORE })
}

// Upload ONE file into a pack (the page sends files one by one so it can show progress and keep going after a failure).
// 201 { status: 'added' } | 200 { status: 'duplicate', packName } | 4xx { error }
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const guard = await requireStickerAdmin()
    if (guard instanceof NextResponse) return guard
    const { id } = await params

    const declared = Number(req.headers.get('content-length') ?? '0')
    if (declared > STICKER_MAX_BYTES + 64 * 1024) return json({ error: '單檔不能超過 2MB' }, 413)

    let bytes: Uint8Array
    let fileName = ''
    try {
        const form = await req.formData()
        const f = form.get('file')
        if (!f || typeof f === 'string') return json({ error: '沒有收到檔案' }, 400)
        if (f.size > STICKER_MAX_BYTES) return json({ error: '單檔不能超過 2MB' }, 413)
        bytes = new Uint8Array(await f.arrayBuffer())
        fileName = typeof f.name === 'string' ? f.name : ''
    } catch {
        return json({ error: '請求內容格式錯誤' }, 400)
    }

    const result = await addStickerToPack(prisma, id, bytes, fileName)
    if (result.status === 'error') return json({ error: result.error }, result.code)
    if (result.status === 'duplicate') return json({ status: 'duplicate', packName: result.packName, samePack: result.samePack })
    return json({ status: 'added', sticker: result.sticker }, 201)
}
