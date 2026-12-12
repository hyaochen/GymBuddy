import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { dmNotFound, requireDmUser } from '@/lib/dm-access'

export const dynamic = 'force-dynamic'

// Sticker bytes never change for a given id, so the browser may keep them for a day.
const IMMUTABLE = 'private, max-age=86400, immutable'

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    if (guard.locked) return dmNotFound()

    const { id } = await params
    const row = await prisma.dmSticker.findUnique({
        where: { id },
        select: { data: true, mime: true, sha256: true },
    })
    if (!row) return dmNotFound()

    const etag = `"${row.sha256}"`
    if (req.headers.get('if-none-match') === etag) {
        return new NextResponse(null, { status: 304, headers: { ETag: etag, 'Cache-Control': IMMUTABLE } })
    }
    return new NextResponse(new Uint8Array(row.data), {
        status: 200,
        headers: {
            'Content-Type': row.mime,
            'Content-Length': String(row.data.length),
            'Cache-Control': IMMUTABLE,
            ETag: etag,
            'X-Content-Type-Options': 'nosniff',
        },
    })
}
