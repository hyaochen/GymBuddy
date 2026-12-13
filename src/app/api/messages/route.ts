import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { dmNotFound, requireDmUser } from '@/lib/dm-access'
import { createRateLimiter } from '@/lib/rate-limiter'
import { notifyDmRecipient } from '@/lib/dm-notify'
import { attachInlineStickers, loadStickerRefs, recordStickerUse, recordStickerUses } from '@/lib/sticker-store'
import {
    DM_INLINE_STICKER_MAX,
    STICKER_TOKEN_RAW_MAX,
    bodyDisplayLength,
    extractStickerIds,
    replaceUnknownTokens,
    type StickerRef,
} from '@/lib/dm-stickers'
import { DM_BODY_MAX_CHARS, DM_IMAGE_MAX_BYTES, validateDmImage } from '@/lib/dm-image'
import {
    DM_WINDOW,
    burnConversation,
    getClearedAt,
    visibleSince,
    isClearedFor,
    sweepCleared,
    sweepEphemeral,
    toLiveState,
    toMessageDto,
    type DmRow,
} from '@/lib/dm-messages'
import { DM_AROUND_SIDE, clampLimit, newerThan, olderThan, parseCursor } from '@/lib/dm-history'

export const dynamic = 'force-dynamic'

// 30 messages per user per minute.
const sendLimiter = createRateLimiter({ namespace: 'dm:send', maxAttempts: 30, windowMs: 60 * 1000 })

const NO_STORE = { 'Cache-Control': 'private, no-store' }

const rowSelect = {
    id: true,
    senderId: true,
    body: true,
    imageMime: true, // never select imageData in list queries
    ephemeral: true,
    readAt: true,
    createdAt: true,
    isReply: true,
    replyToId: true,
    kind: true,
    callType: true,
    callDurationSec: true,
    callResult: true,
    sticker: { select: { id: true, sha256: true, width: true, height: true } },
    replyTo: { select: { id: true, senderId: true, body: true, imageMime: true, kind: true, createdAt: true } },
} as const

function json(data: unknown, status = 200) {
    return NextResponse.json(data, { status, headers: NO_STORE })
}

export async function GET(req: NextRequest) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    const { user, peerId } = guard

    const now = new Date()
    // Disguised and locked: the same shape as a conversation nobody ever wrote in, nothing real, no side effects.
    if (guard.locked) {
        return NextResponse.json(
            { messages: [], live: [], now: now.getTime() },
            { headers: { ...NO_STORE, 'X-DM-Locked': '1' } },
        )
    }
    await sweepEphemeral(prisma, now)
    await sweepCleared(prisma, user.id, peerId)
    // My own clear point only; the peer's is never read into the response.
    const clearedAt = await getClearedAt(prisma, user.id)

    const params = req.nextUrl.searchParams
    const pairOnly = {
        OR: [
            { senderId: user.id, receiverId: peerId },
            { senderId: peerId, receiverId: user.id },
        ],
        ...visibleSince(clearedAt),
    }

    // History paging (T-GB-029): older page, newer page, or a window around one message. Same guard, lock
    // and clearedAt rules as the poll above; never marks anything read.
    if (params.has('before') || params.has('after') || params.has('around')) {
        const toDtos = async (rows: unknown[]) =>
            attachInlineStickers(prisma, (rows as DmRow[]).map(r => toMessageDto(r, user.id, clearedAt)))
        const beforeRaw = params.get('before')
        const afterRaw = params.get('after')
        const aroundId = params.get('around')
        if (beforeRaw !== null || afterRaw !== null) {
            const forward = afterRaw !== null
            const cursor = parseCursor(forward ? afterRaw : beforeRaw)
            if (!cursor) return json({ error: '參數錯誤' }, 400)
            const limit = clampLimit(params.get('limit'))
            const rows = await prisma.directMessage.findMany({
                where: { AND: [pairOnly, forward ? newerThan(cursor) : olderThan(cursor)] },
                select: rowSelect,
                orderBy: [{ createdAt: forward ? 'asc' : 'desc' }, { id: forward ? 'asc' : 'desc' }],
                take: limit + 1,
            })
            const more = rows.length > limit
            const page = rows.slice(0, limit)
            if (!forward) page.reverse()
            return json({ messages: await toDtos(page), hasMore: more, now: now.getTime() })
        }
        if (!aroundId || !/^[A-Za-z0-9_-]{1,64}$/.test(aroundId)) return json({ error: '參數錯誤' }, 400)
        const target = await prisma.directMessage.findFirst({
            where: { AND: [pairOnly, { id: aroundId }] },
            select: rowSelect,
        })
        if (!target) return json({ messages: [], found: false, hasOlder: false, hasNewer: false, now: now.getTime() })
        const anchor = { ms: target.createdAt.getTime(), id: target.id }
        const [olderRows, newerRows] = await Promise.all([
            prisma.directMessage.findMany({
                where: { AND: [pairOnly, olderThan(anchor)] },
                select: rowSelect,
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                take: DM_AROUND_SIDE + 1,
            }),
            prisma.directMessage.findMany({
                where: { AND: [pairOnly, newerThan(anchor)] },
                select: rowSelect,
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take: DM_AROUND_SIDE + 1,
            }),
        ])
        const older = olderRows.slice(0, DM_AROUND_SIDE).reverse()
        const newer = newerRows.slice(0, DM_AROUND_SIDE)
        return json({
            messages: await toDtos([...older, target, ...newer]),
            found: true,
            hasOlder: olderRows.length > DM_AROUND_SIDE,
            hasNewer: newerRows.length > DM_AROUND_SIDE,
            now: now.getTime(),
        })
    }

    // Only the open, visible page counts as "read".
    if (params.get('visible') === '1') {
        await prisma.directMessage.updateMany({
            where: { senderId: peerId, receiverId: user.id, readAt: null },
            data: { readAt: now },
        })
    }

    const pair = pairOnly

    const sinceRaw = req.nextUrl.searchParams.get('since')
    const sinceMs = sinceRaw && /^\d{1,15}$/.test(sinceRaw) ? Number(sinceRaw) : null

    const [liveRows, incomingRows] = await Promise.all([
        prisma.directMessage.findMany({
            where: pair,
            select: { id: true, readAt: true, createdAt: true, isReply: true, replyToId: true, replyTo: { select: { createdAt: true } } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: DM_WINDOW,
        }),
        sinceMs === null
            ? prisma.directMessage.findMany({
                where: pair,
                select: rowSelect,
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                take: DM_WINDOW,
            })
            : prisma.directMessage.findMany({
                where: { AND: [pair, { createdAt: { gte: new Date(sinceMs) } }] },
                select: rowSelect,
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take: DM_WINDOW,
            }),
    ])

    const incoming = (sinceMs === null ? [...incomingRows].reverse() : incomingRows) as DmRow[]
    const dtos = await attachInlineStickers(prisma, incoming.map(r => toMessageDto(r, user.id, clearedAt)))
    return json({
        messages: dtos,
        live: liveRows.map(r => toLiveState(r, clearedAt)),
        now: now.getTime(),
    })
}

export async function POST(req: NextRequest) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    const { user, peerId } = guard
    if (guard.locked) return dmNotFound() // locked writes are refused outright, nothing is stored

    const declared = Number(req.headers.get('content-length') ?? '0')
    if (declared > DM_IMAGE_MAX_BYTES + 64 * 1024) {
        return json({ error: '內容太大' }, 413)
    }

    let text = ''
    let replyToId: string | null = null
    let ephemeral = false
    let imageBytes: Uint8Array | null = null
    let stickerId: string | null = null

    try {
        const type = req.headers.get('content-type') ?? ''
        if (type.includes('multipart/form-data')) {
            const form = await req.formData()
            const b = form.get('body')
            text = typeof b === 'string' ? b : ''
            const r = form.get('replyToId')
            replyToId = typeof r === 'string' && r ? r : null
            ephemeral = form.get('ephemeral') === 'true'
            const f = form.get('image')
            if (f && typeof f !== 'string' && f.size > 0) {
                if (f.size > DM_IMAGE_MAX_BYTES) return json({ error: '圖片不能超過 2MB' }, 413)
                imageBytes = new Uint8Array(await f.arrayBuffer())
            }
        } else {
            const data = await req.json()
            text = typeof data?.body === 'string' ? data.body : ''
            replyToId = typeof data?.replyToId === 'string' && data.replyToId ? data.replyToId : null
            ephemeral = data?.ephemeral === true
            stickerId = typeof data?.stickerId === 'string' && data.stickerId ? data.stickerId : null
        }
    } catch {
        return json({ error: '請求內容格式錯誤' }, 400)
    }

    text = text.trim()
    if (stickerId) {
        text = '' // a sticker message carries no text or image
        imageBytes = null
    }
    // Inline stickers: a token counts as one character against the limit; at most DM_INLINE_STICKER_MAX per message.
    let inlineIds = extractStickerIds(text)
    if (inlineIds.length > DM_INLINE_STICKER_MAX) {
        return json({ error: `一則訊息最多 ${DM_INLINE_STICKER_MAX} 個貼圖` }, 400)
    }
    if (bodyDisplayLength(text) > DM_BODY_MAX_CHARS || text.length > DM_BODY_MAX_CHARS + DM_INLINE_STICKER_MAX * STICKER_TOKEN_RAW_MAX) {
        return json({ error: `訊息不能超過 ${DM_BODY_MAX_CHARS} 字` }, 400)
    }
    if (!text && !imageBytes && !stickerId) {
        return json({ error: '請輸入訊息或選擇圖片' }, 400)
    }

    let imageMime: string | null = null
    if (imageBytes) {
        const check = validateDmImage(imageBytes)
        if (!check.ok) return json({ error: check.error }, check.status)
        imageMime = check.mime
    }

    if (await sendLimiter.isBlocked(user.id)) {
        return json({ error: '傳送太頻繁，請稍後再試' }, 429)
    }
    await sendLimiter.record(user.id)

    // 410, not 404: the client reads 404 as "locked by disguise".
    if (stickerId) {
        const exists = await prisma.dmSticker.findUnique({ where: { id: stickerId }, select: { id: true } })
        if (!exists) return json({ error: '這個貼圖已不存在' }, 410)
    }

    // Tokens must point at real stickers; unknown ones become the plain text "[貼圖]" so the message is still sent.
    let inlineRefs: Record<string, StickerRef> = {}
    if (inlineIds.length > 0) {
        inlineRefs = await loadStickerRefs(prisma, inlineIds)
        text = replaceUnknownTokens(text, new Set(Object.keys(inlineRefs)))
        inlineIds = extractStickerIds(text)
    }

    // A reply must quote a message from this conversation; if it vanished in
    // the meantime the message is still sent and shows "message no longer exists".
    let validReplyId: string | null = null
    if (replyToId) {
        const clearedAt = await getClearedAt(prisma, user.id)
        const quoted = await prisma.directMessage.findFirst({
            where: {
                id: replyToId,
                kind: { not: 'call' }, // call records cannot be quoted; text, images and stickers can
                ...visibleSince(clearedAt), // cannot quote what I already cleared
                OR: [
                    { senderId: user.id, receiverId: peerId },
                    { senderId: peerId, receiverId: user.id },
                ],
            },
            select: { id: true },
        })
        validReplyId = quoted?.id ?? null
    }

    const created = await prisma.directMessage.create({
        data: {
            senderId: user.id,
            receiverId: peerId,
            body: text,
            imageData: imageBytes ? Buffer.from(imageBytes) : null,
            imageMime,
            replyToId: validReplyId,
            isReply: replyToId !== null,
            ephemeral,
            ...(stickerId ? { kind: 'sticker', stickerId } : {}),
        },
        select: rowSelect,
    })

    if (stickerId) await recordStickerUse(prisma, user.id, stickerId)
    if (inlineIds.length > 0) await recordStickerUses(prisma, user.id, inlineIds)

    // Push carries no message text, only who wrote. Fire and forget.
    void notifyDmRecipient(peerId, stickerId ? 'sticker' : 'text', user.id)

    const dto = toMessageDto(created as DmRow, user.id, await getClearedAt(prisma, user.id))
    if (inlineIds.length > 0) {
        const map: Record<string, StickerRef> = {}
        for (const id of inlineIds) if (inlineRefs[id]) map[id] = inlineRefs[id]
        dto.inlineStickers = map
    }
    return json({ message: dto }, 201)
}

// Burn: clear only the caller's own view (peer unaffected). No message, no push, no log.
export async function DELETE() {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    const { user, peerId } = guard
    if (guard.locked) return dmNotFound()
    await burnConversation(prisma, user.id, peerId)
    return json({ ok: true })
}
