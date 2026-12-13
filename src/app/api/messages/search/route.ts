import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { requireDmUser } from '@/lib/dm-access'
import { getClearedAt, sweepEphemeral, visibleSince } from '@/lib/dm-messages'
import { DM_SEARCH_PAGE, clampLimit, makeSnippet, normalizeQuery, olderThan, parseCursor, encodeCursor } from '@/lib/dm-history'
import { plainBody } from '@/lib/dm-stickers'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

/**
 * Search my side of the conversation, newest first, by case-insensitive text match.
 * Same guard as the list: anonymous and non-participants get 404, a locked (disguised) session gets
 * an empty answer with X-DM-Locked and nothing is queried. Only plain text messages are searched:
 * no ephemeral, call or sticker rows, and nothing at or before my own clear point.
 */
export async function GET(req: NextRequest) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    const { user, peerId } = guard

    if (guard.locked) {
        return NextResponse.json({ results: [], hasMore: false, next: null }, { headers: { ...NO_STORE, 'X-DM-Locked': '1' } })
    }

    const params = req.nextUrl.searchParams
    const q = normalizeQuery(params.get('q'))
    if (!q) return NextResponse.json({ results: [], hasMore: false, next: null }, { headers: NO_STORE })
    const beforeRaw = params.get('before')
    const cursor = parseCursor(beforeRaw)
    if (beforeRaw && !cursor) return NextResponse.json({ error: '參數錯誤' }, { status: 400, headers: NO_STORE })
    const limit = clampLimit(params.get('limit'), DM_SEARCH_PAGE, DM_SEARCH_PAGE)

    await sweepEphemeral(prisma)
    const clearedAt = await getClearedAt(prisma, user.id)
    const base = {
        OR: [
            { senderId: user.id, receiverId: peerId },
            { senderId: peerId, receiverId: user.id },
        ],
        ...visibleSince(clearedAt),
    }
    const rows = await prisma.directMessage.findMany({
        where: {
            AND: [
                base,
                { ephemeral: false, kind: 'text', body: { contains: q, mode: 'insensitive' as const } },
                ...(cursor ? [olderThan(cursor)] : []),
            ],
        },
        select: { id: true, senderId: true, body: true, createdAt: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
    })
    const more = rows.length > limit
    const page = rows.slice(0, limit)
    // A sticker token ("[[s:id]]") is not text the reader sees: only keep rows whose visible text matches.
    const needle = q.toLowerCase()
    const results = page
        .map(r => ({ r, text: plainBody(r.body) }))
        .filter(x => x.text.toLowerCase().includes(needle))
        .map(({ r, text }) => ({
            id: r.id,
            mine: r.senderId === user.id,
            createdAt: r.createdAt.toISOString(),
            snippet: makeSnippet(text, q),
        }))
    const last = page[page.length - 1]
    return NextResponse.json(
        { results, hasMore: more, next: more && last ? encodeCursor(last) : null },
        { headers: NO_STORE },
    )
}
