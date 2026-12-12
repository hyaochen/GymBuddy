import type { PrismaClient } from '@prisma/client'
import {
    STICKERS_PER_PACK_MAX,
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
                    select: { id: true, sha256: true, width: true, height: true },
                },
            },
        }),
        db.dmStickerUsage.findMany({
            where: { userId },
            select: {
                count: true,
                lastUsedAt: true,
                sticker: { select: { id: true, sha256: true, width: true, height: true } },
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
export async function addStickerToPack(db: Db, packId: string, bytes: Uint8Array): Promise<AddStickerResult> {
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
            },
            select: { id: true, sha256: true, width: true, height: true },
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
