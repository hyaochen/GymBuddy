import type { PrismaClient } from '@prisma/client'
import {
    STICKERS_PER_PACK_MAX,
    defaultKeywordsFromFilename,
    extractStickerIds,
    hasStickerToken,
    rankRecent,
    toStickerRef,
    type StickerLibraryDto,
    type StickerRef,
} from '@/lib/dm-stickers'
import { processSticker } from '@/lib/sticker-image'

type Db = Pick<PrismaClient, 'dmStickerPack' | 'dmSticker' | 'dmStickerUsage'>

export async function loadLibrary(db: Db, userId: string): Promise<StickerLibraryDto> {
    const [packs, usage] = await Promise.all([
        db.dmStickerPack.findMany({
            orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
            select: {
                id: true,
                name: true,
                stickers: {
                    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
                    select: { id: true, sha256: true, width: true, height: true, keywords: true },
                },
            },
        }),
        db.dmStickerUsage.findMany({
            where: { userId },
            select: {
                count: true,
                lastUsedAt: true,
                sticker: { select: { id: true, sha256: true, width: true, height: true, keywords: true } },
            },
        }),
    ])
    return {
        packs: packs.map(p => ({ id: p.id, name: p.name, stickers: p.stickers.map(toStickerRef) })),
        recent: rankRecent(usage),
    }
}

export type AddStickerResult =
    | { status: 'added'; sticker: StickerRef }
    | { status: 'duplicate'; packName: string; samePack: boolean }
    | { status: 'error'; error: string; code: 400 | 404 | 413 }

/** Validate, normalise, de-duplicate (by sha256 of the stored bytes) and store one sticker. */
export async function addStickerToPack(db: Db, packId: string, bytes: Uint8Array, fileName = ''): Promise<AddStickerResult> {
    const pack = await db.dmStickerPack.findUnique({ where: { id: packId }, select: { id: true } })
    if (!pack) return { status: 'error', error: '找不到這個貼圖組', code: 404 }

    const processed = await processSticker(bytes)
    if (!processed.ok) return { status: 'error', error: processed.error, code: processed.status }
    const s = processed.sticker

    const existing = await db.dmSticker.findUnique({
        where: { sha256: s.sha256 },
        select: { packId: true, pack: { select: { name: true } } },
    })
    if (existing) return { status: 'duplicate', packName: existing.pack.name, samePack: existing.packId === packId }

    const last = await db.dmSticker.aggregate({ where: { packId }, _max: { sortOrder: true }, _count: { _all: true } })
    if (last._count._all >= STICKERS_PER_PACK_MAX) {
        return { status: 'error', error: `一組最多 ${STICKERS_PER_PACK_MAX} 張`, code: 400 }
    }
    try {
        const row = await db.dmSticker.create({
            data: {
                packId,
                mime: s.mime,
                data: s.data,
                width: s.width,
                height: s.height,
                animated: s.animated,
                sha256: s.sha256,
                sortOrder: (last._max.sortOrder ?? -1) + 1,
                keywords: defaultKeywordsFromFilename(fileName),
            },
            select: { id: true, sha256: true, width: true, height: true, keywords: true },
        })
        return { status: 'added', sticker: toStickerRef(row) }
    } catch (err) {
        // Two uploads of the same picture raced: the unique index decided, treat the loser as a duplicate.
        if ((err as { code?: string })?.code === 'P2002') {
            const winner = await db.dmSticker.findUnique({
                where: { sha256: s.sha256 },
                select: { packId: true, pack: { select: { name: true } } },
            })
            return { status: 'duplicate', packName: winner?.pack.name ?? '', samePack: winner?.packId === packId }
        }
        throw err
    }
}

/** Bump the per-user usage counter. Never lets a counter problem fail a send. */
export async function recordStickerUse(db: Pick<PrismaClient, 'dmStickerUsage'>, userId: string, stickerId: string): Promise<void> {
    try {
        await db.dmStickerUsage.upsert({
            where: { userId_stickerId: { userId, stickerId } },
            create: { userId, stickerId, count: 1 },
            update: { count: { increment: 1 }, lastUsedAt: new Date() },
        })
    } catch {
        // ignore
    }
}

/** Count every sticker use once per occurrence (a sticker used three times in one message counts three). */
export async function recordStickerUses(db: Pick<PrismaClient, 'dmStickerUsage'>, userId: string, stickerIds: string[]): Promise<void> {
    const counts = new Map<string, number>()
    for (const id of stickerIds) counts.set(id, (counts.get(id) ?? 0) + 1)
    for (const [stickerId, n] of counts) {
        try {
            await db.dmStickerUsage.upsert({
                where: { userId_stickerId: { userId, stickerId } },
                create: { userId, stickerId, count: n },
                update: { count: { increment: n }, lastUsedAt: new Date() },
            })
        } catch {
            // a counter problem never fails a send
        }
    }
}

/** Stickers (as client refs) for every id that exists; the rest are simply missing from the map. */
export async function loadStickerRefs(db: Pick<PrismaClient, 'dmSticker'>, ids: string[]): Promise<Record<string, StickerRef>> {
    const unique = [...new Set(ids)]
    if (unique.length === 0) return {}
    const rows = await db.dmSticker.findMany({ where: { id: { in: unique } }, select: { id: true, sha256: true, width: true, height: true } })
    const out: Record<string, StickerRef> = {}
    for (const r of rows) out[r.id] = toStickerRef(r)
    return out
}

/** Add `inlineStickers` to every message whose text contains sticker tokens (one query for the whole list). */
export async function attachInlineStickers<T extends { body: string; inlineStickers?: Record<string, StickerRef> }>(
    db: Pick<PrismaClient, 'dmSticker'>,
    messages: T[],
): Promise<T[]> {
    const withTokens = messages.filter(m => hasStickerToken(m.body))
    if (withTokens.length === 0) return messages
    const refs = await loadStickerRefs(db, withTokens.flatMap(m => extractStickerIds(m.body)))
    return messages.map(m => {
        if (!hasStickerToken(m.body)) return m
        const map: Record<string, StickerRef> = {}
        for (const id of extractStickerIds(m.body)) if (refs[id]) map[id] = refs[id]
        return { ...m, inlineStickers: map }
    })
}

/** Owner edit: replace one sticker's keyword list. Returns the stored list, or null when the sticker is gone. */
export async function setStickerKeywords(db: Pick<PrismaClient, 'dmSticker'>, stickerId: string, keywords: string[]): Promise<string[] | null> {
    const res = await db.dmSticker.updateMany({ where: { id: stickerId }, data: { keywords } })
    return res.count === 0 ? null : keywords
}
