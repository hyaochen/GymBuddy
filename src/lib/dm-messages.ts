import type { Prisma, PrismaClient } from '@prisma/client'
import { isCallType, CALL_RESULTS, type CallResult, type CallType } from '@/lib/call-format'
import { plainBody, toStickerRef, type StickerRef } from '@/lib/dm-stickers'

/** An ephemeral message disappears this long after the receiver read it. */
export const EPHEMERAL_TTL_MS = 30_000
/** The newest window the server reports as "still alive" on each poll (older history is paged on demand). */
export const DM_WINDOW = 200

export function ephemeralCutoff(now: Date): Date {
    return new Date(now.getTime() - EPHEMERAL_TTL_MS)
}

/** Pure form of the sweep rule, shared by tests and the client countdown. */
export function isEphemeralExpired(
    m: { ephemeral: boolean; readAt: Date | string | number | null },
    now: Date | number,
): boolean {
    if (!m.ephemeral || m.readAt == null) return false
    const readMs = new Date(m.readAt).getTime()
    const nowMs = typeof now === 'number' ? now : now.getTime()
    return readMs < nowMs - EPHEMERAL_TTL_MS
}

type Db = Pick<PrismaClient, 'directMessage'> | Prisma.TransactionClient

/** Lazy sweep: run before every read so expiry never depends on a timer. */
export async function sweepEphemeral(db: Db, now: Date = new Date()): Promise<number> {
    const res = await db.directMessage.deleteMany({
        where: { ephemeral: true, readAt: { lt: ephemeralCutoff(now) } },
    })
    return res.count
}

type ClearDb = Pick<PrismaClient, 'directMessage' | 'dmClear'> | Prisma.TransactionClient

/** The caller's own clear point, or null when they never burned. */
export async function getClearedAt(db: Pick<PrismaClient, 'dmClear'> | Prisma.TransactionClient, userId: string): Promise<Date | null> {
    const row = await db.dmClear.findUnique({ where: { userId }, select: { clearedAt: true } })
    return row?.clearedAt ?? null
}

/** Pure rule: is a message hidden from someone whose clear point is `clearedAt`? */
export function isClearedFor(createdAt: Date | string | number, clearedAt: Date | null): boolean {
    return clearedAt !== null && new Date(createdAt).getTime() <= clearedAt.getTime()
}

/** Prisma filter for "what this user may still see". */
export function visibleSince(clearedAt: Date | null): { createdAt?: { gt: Date } } {
    return clearedAt ? { createdAt: { gt: clearedAt } } : {}
}

/**
 * Hard-delete everything both people have cleared: rows with
 * createdAt <= min(clearedAt of a, clearedAt of b). If either never burned there
 * is no minimum and nothing is deleted. Takes images and call records with it.
 */
export async function sweepCleared(db: ClearDb, a: string, b: string): Promise<number> {
    const [ca, cb] = await Promise.all([getClearedAt(db, a), getClearedAt(db, b)])
    if (!ca || !cb) return 0
    const min = ca.getTime() <= cb.getTime() ? ca : cb
    const res = await db.directMessage.deleteMany({
        where: {
            createdAt: { lte: min },
            OR: [{ senderId: a, receiverId: b }, { senderId: b, receiverId: a }],
        },
    })
    return res.count
}

/**
 * Burn: clear only the caller's own view. Nothing the peer can see changes.
 * Rows both people have cleared are then hard-deleted.
 */
export async function burnConversation(prisma: PrismaClient, me: string, peer: string, now: Date = new Date()): Promise<number> {
    return prisma.$transaction(async tx => {
        await tx.dmClear.upsert({
            where: { userId: me },
            create: { userId: me, clearedAt: now },
            update: { clearedAt: now },
        })
        return sweepCleared(tx, me, peer)
    })
}

export interface DmReplyDto {
    id: string
    body: string
    hasImage: boolean
    /** the quoted message is a sticker (shown as "[貼圖]") */
    isSticker?: boolean
    mine: boolean
}

export interface DmCallDto {
    type: CallType
    result: CallResult
    durationSec: number
}

export interface DmMessageDto {
    id: string
    mine: boolean
    /** 'call' rows are system records: no quoting, no push, never unread */
    kind: 'text' | 'call' | 'sticker'
    call: DmCallDto | null
    /** kind 'sticker' only: null means the sticker was deleted ("sticker removed") */
    sticker?: StickerRef | null
    body: string
    /** Text messages with `[[s:id]]` tokens: the stickers that still exist, by id (a missing id = deleted). */
    inlineStickers?: Record<string, StickerRef>
    hasImage: boolean
    ephemeral: boolean
    readAt: string | null
    createdAt: string
    /** null = not a reply; 'gone' = the quoted message no longer exists */
    replyTo: DmReplyDto | 'gone' | null
}

export interface DmRow {
    id: string
    senderId: string
    body: string
    imageMime: string | null
    ephemeral: boolean
    readAt: Date | null
    createdAt: Date
    isReply: boolean
    replyToId: string | null
    kind?: string
    callType?: string | null
    callDurationSec?: number | null
    callResult?: string | null
    sticker?: { id: string; sha256: string; width: number; height: number } | null
    replyTo?: { id: string; senderId: string; body: string; imageMime: string | null; kind?: string; createdAt?: Date } | null
}

const SNIPPET_LEN = 80

type LiveRow = Pick<DmRow, 'id' | 'readAt' | 'isReply' | 'replyToId'> & { createdAt?: Date; replyTo?: { createdAt?: Date } | null }

/** The quote is gone when deleted, or when it falls before the viewer's own clear point. */
function isReplyGone(row: LiveRow, clearedAt: Date | null): boolean {
    if (!row.isReply) return false
    if (!row.replyToId) return true
    const quotedAt = row.replyTo?.createdAt
    return quotedAt !== undefined && isClearedFor(quotedAt, clearedAt)
}

export function toLiveState(row: LiveRow, clearedAt: Date | null = null): LiveState {
    return {
        id: row.id,
        readAt: row.readAt ? row.readAt.toISOString() : null,
        replyGone: isReplyGone(row, clearedAt),
        ...(row.createdAt ? { createdAt: row.createdAt.toISOString() } : {}),
    }
}

export function toMessageDto(row: DmRow, meId: string, clearedAt: Date | null = null): DmMessageDto {
    let replyTo: DmMessageDto['replyTo'] = null
    if (row.isReply) {
        if (row.replyToId && row.replyTo && !isReplyGone(row, clearedAt)) {
            replyTo = {
                id: row.replyTo.id,
                body: Array.from(plainBody(row.replyTo.body)).slice(0, SNIPPET_LEN).join(''),
                hasImage: row.replyTo.imageMime !== null,
                ...(row.replyTo.kind === 'sticker' ? { isSticker: true } : {}),
                mine: row.replyTo.senderId === meId,
            }
        } else {
            replyTo = 'gone'
        }
    }
    let call: DmCallDto | null = null
    if (row.kind === 'call' && isCallType(row.callType) && (CALL_RESULTS as readonly string[]).includes(row.callResult ?? '')) {
        call = { type: row.callType, result: row.callResult as CallResult, durationSec: row.callDurationSec ?? 0 }
    }
    const isSticker = !call && row.kind === 'sticker'
    return {
        id: row.id,
        mine: row.senderId === meId,
        kind: call ? 'call' : isSticker ? 'sticker' : 'text',
        call,
        ...(isSticker ? { sticker: row.sticker ? toStickerRef(row.sticker) : null } : {}),
        body: row.body,
        hasImage: row.imageMime !== null,
        ephemeral: row.ephemeral,
        readAt: row.readAt ? row.readAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
        replyTo,
    }
}

export interface LiveState { id: string; readAt: string | null; replyGone: boolean; createdAt?: string }

/**
 * Client-side merge of one poll: add new messages, refresh read marks, and
 * drop messages the server no longer reports (burned or expired). `live`
 * lists the newest DM_WINDOW messages that still exist. Older pages the reader
 * scrolled back to are not covered by `live`: when `live` is a full window,
 * anything older than its oldest entry is kept as is (never evicted by a poll).
 */
export function reconcileMessages(
    current: DmMessageDto[],
    incoming: DmMessageDto[],
    live: LiveState[],
): DmMessageDto[] {
    const liveMap = new Map(live.map(l => [l.id, l]))
    const byId = new Map<string, DmMessageDto>()
    for (const m of current) byId.set(m.id, m)
    for (const m of incoming) byId.set(m.id, m)

    // Only a full window can hide older rows; a short one lists every surviving message.
    let boundary: { createdAt: string; id: string } | null = null
    if (live.length >= DM_WINDOW) {
        for (const l of live) {
            const at = l.createdAt ?? byId.get(l.id)?.createdAt
            if (!at) continue
            if (!boundary || at < boundary.createdAt || (at === boundary.createdAt && l.id < boundary.id)) boundary = { createdAt: at, id: l.id }
        }
    }
    const beforeWindow = (m: DmMessageDto) =>
        boundary !== null && (m.createdAt < boundary.createdAt || (m.createdAt === boundary.createdAt && m.id < boundary.id))

    const merged: DmMessageDto[] = []
    for (const m of byId.values()) {
        const state = liveMap.get(m.id)
        if (!state) {
            if (beforeWindow(m)) merged.push(m)
            continue
        }
        let next = m
        if (state.readAt !== m.readAt) next = { ...next, readAt: state.readAt }
        if (state.replyGone && next.replyTo !== null && next.replyTo !== 'gone') next = { ...next, replyTo: 'gone' }
        merged.push(next)
    }
    merged.sort((x, y) => (x.createdAt === y.createdAt ? (x.id < y.id ? -1 : 1) : x.createdAt < y.createdAt ? -1 : 1))
    return merged
}

// How far behind the server cursor an incremental poll reaches back. Rows are re-fetched and
// merged by id, so overlap is harmless; it covers rows whose commit lands after `now` was taken.
export const POLL_OVERLAP_MS = 10_000

/** `since` for the next poll. Null (no cursor yet) means "fetch the latest window". */
export function pollSince(cursor: number | null): number | null {
    return cursor === null ? null : Math.max(0, cursor - POLL_OVERLAP_MS)
}

/**
 * Next cursor after a poll. It only ever follows what the server reported (its clock, never the
 * client's, and never a message this client just sent), and never moves backwards. If the server
 * truncated the batch, resume from the last row it returned instead of jumping to `now`.
 */
export function nextPollCursor(
    prev: number | null,
    serverNow: number,
    incoming: Array<{ createdAt: string }>,
    truncated = false,
): number {
    let next = serverNow
    if (truncated && incoming.length > 0) {
        next = Math.min(serverNow, new Date(incoming[incoming.length - 1].createdAt).getTime())
    }
    return prev === null ? next : Math.max(prev, next)
}
