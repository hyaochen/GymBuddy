import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import sharp from 'sharp'

interface PackRow { id: string; name: string; sortOrder: number; createdAt: Date }
interface StickerRow { id: string; packId: string; mime: string; data: Buffer; width: number; height: number; animated: boolean; sha256: string; sortOrder: number; keywords?: string[]; createdAt: Date }
interface UsageRow { userId: string; stickerId: string; count: number; lastUsedAt: Date }

const h = vi.hoisted(() => {
    const state = {
        packs: [] as PackRow[],
        stickers: [] as StickerRow[],
        usage: [] as UsageRow[],
        messages: [] as Record<string, unknown>[],
        user: null as { id: string; name: string } | null,
        disguised: false,
        unlocked: true,
        seq: 0,
    }
    const id = (p: string) => `${p}${++state.seq}`
    const prisma = {
        dmStickerPack: {
            findMany: vi.fn(async () =>
                [...state.packs]
                    .sort((a, b) => a.sortOrder - b.sortOrder)
                    .map(p => ({
                        id: p.id,
                        name: p.name,
                        stickers: state.stickers
                            .filter(s => s.packId === p.id)
                            .sort((a, b) => a.sortOrder - b.sortOrder)
                            .map(s => ({ id: s.id, sha256: s.sha256, width: s.width, height: s.height, keywords: s.keywords ?? [] })),
                    })),
            ),
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => state.packs.find(p => p.id === where.id) ?? null),
            count: vi.fn(async (args?: { where?: { id?: { in: string[] } } }) =>
                args?.where?.id ? state.packs.filter(p => args.where!.id!.in.includes(p.id)).length : state.packs.length),
            aggregate: vi.fn(async () => ({ _max: { sortOrder: state.packs.length ? Math.max(...state.packs.map(p => p.sortOrder)) : null } })),
            create: vi.fn(async ({ data }: { data: { name: string; sortOrder: number } }) => {
                const row = { id: id('pack'), createdAt: new Date(), ...data }
                state.packs.push(row)
                return { id: row.id, name: row.name }
            }),
            update: vi.fn(async ({ where, data }: { where: { id: string }; data: { sortOrder: number } }) => {
                const p = state.packs.find(x => x.id === where.id)!
                p.sortOrder = data.sortOrder
                return p
            }),
            updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: { name: string } }) => {
                const p = state.packs.filter(x => x.id === where.id)
                p.forEach(x => { x.name = data.name })
                return { count: p.length }
            }),
            deleteMany: vi.fn(async ({ where }: { where: { id: string } }) => {
                const gone = state.packs.filter(p => p.id === where.id)
                state.packs = state.packs.filter(p => p.id !== where.id)
                const goneStickers = state.stickers.filter(s => s.packId === where.id).map(s => s.id)
                state.stickers = state.stickers.filter(s => s.packId !== where.id)
                state.messages.forEach(m => { if (goneStickers.includes(m.stickerId as string)) m.stickerId = null })
                return { count: gone.length }
            }),
        },
        dmSticker: {
            findUnique: vi.fn(async ({ where }: { where: { id?: string; sha256?: string } }) => {
                const s = state.stickers.find(x => (where.id ? x.id === where.id : x.sha256 === where.sha256))
                if (!s) return null
                const pack = state.packs.find(p => p.id === s.packId)!
                return { ...s, pack: { name: pack.name } }
            }),
            aggregate: vi.fn(async ({ where }: { where: { packId: string } }) => {
                const rows = state.stickers.filter(s => s.packId === where.packId)
                return { _max: { sortOrder: rows.length ? Math.max(...rows.map(r => r.sortOrder)) : null }, _count: { _all: rows.length } }
            }),
            create: vi.fn(async ({ data }: { data: Omit<StickerRow, 'id' | 'createdAt'> }) => {
                const row = { id: id('stk'), createdAt: new Date(), ...data }
                state.stickers.push(row)
                return { id: row.id, sha256: row.sha256, width: row.width, height: row.height, keywords: row.keywords ?? [] }
            }),
            findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
                state.stickers.filter(s => where.id.in.includes(s.id)).map(s => ({ id: s.id, sha256: s.sha256, width: s.width, height: s.height }))),
            updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: { keywords: string[] } }) => {
                const rows = state.stickers.filter(s => s.id === where.id)
                rows.forEach(r => { r.keywords = data.keywords })
                return { count: rows.length }
            }),
            deleteMany: vi.fn(async ({ where }: { where: { id: string } }) => {
                const gone = state.stickers.filter(s => s.id === where.id)
                state.stickers = state.stickers.filter(s => s.id !== where.id)
                // FK is ON DELETE SET NULL for messages
                state.messages.forEach(m => { if (m.stickerId === where.id) m.stickerId = null })
                return { count: gone.length }
            }),
        },
        dmStickerUsage: {
            findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
                state.usage
                    .filter(u => u.userId === where.userId)
                    .map(u => {
                        const s = state.stickers.find(x => x.id === u.stickerId)!
                        return { count: u.count, lastUsedAt: u.lastUsedAt, sticker: { id: s.id, sha256: s.sha256, width: s.width, height: s.height } }
                    }),
            ),
            upsert: vi.fn(async ({ where, create, update }: { where: { userId_stickerId: { userId: string; stickerId: string } }; create: UsageRow; update: { count: { increment: number }; lastUsedAt: Date } }) => {
                const k = where.userId_stickerId
                const cur = state.usage.find(u => u.userId === k.userId && u.stickerId === k.stickerId)
                if (cur) { cur.count += update.count.increment; cur.lastUsedAt = update.lastUsedAt } else state.usage.push({ ...create, lastUsedAt: new Date() })
                return {}
            }),
        },
        directMessage: {
            create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                const row = {
                    id: id('m'), body: '', imageMime: null, ephemeral: false, readAt: null, createdAt: new Date(), isReply: false,
                    replyToId: null, kind: 'text', callType: null, callDurationSec: null, callResult: null, stickerId: null, ...data,
                }
                state.messages.push(row)
                const s = state.stickers.find(x => x.id === row.stickerId)
                return { ...row, sticker: s ? { id: s.id, sha256: s.sha256, width: s.width, height: s.height } : null, replyTo: null }
            }),
            findFirst: vi.fn(async () => null),
            findMany: vi.fn(async () => []),
            updateMany: vi.fn(async () => ({ count: 0 })),
            deleteMany: vi.fn(async () => ({ count: 0 })),
        },
        dmClear: { findUnique: vi.fn(async () => null), upsert: vi.fn() },
        userProfile: { findUnique: vi.fn(async () => ({ dmNotify: true, displayName: '小明' })) },
        user: { findUnique: vi.fn(async () => ({ name: '小明', profile: { displayName: '小明' } })) },
        $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    }
    return {
        state,
        prisma,
        getCurrentUser: vi.fn(async () => state.user),
        sendPushToMany: vi.fn(),
        canNotify: vi.fn(async () => true),
    }
})

vi.mock('@/lib/prisma', () => ({ default: h.prisma }))
vi.mock('@/lib/auth', () => ({ getCurrentUser: h.getCurrentUser }))
vi.mock('@/lib/push-scheduler', () => ({ sendPushToMany: h.sendPushToMany }))
vi.mock('@/lib/social-privacy', () => ({ canNotify: h.canNotify }))
vi.mock('@/lib/dm-disguise', () => ({
    DM_UNLOCK_COOKIE: 'dm_unlock',
    isDisguised: vi.fn(async () => h.state.disguised),
    hasValidUnlock: vi.fn(async () => h.state.unlocked),
}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ name: 'dm_unlock', value: 'x' }) }) }))
vi.mock('@/lib/rate-limiter', () => ({
    createRateLimiter: () => ({ isBlocked: vi.fn().mockResolvedValue(false), record: vi.fn(), reset: vi.fn(), remainingSeconds: vi.fn() }),
}))

import { NextRequest } from 'next/server'
import { detectStickerFormat, processSticker } from '../lib/sticker-image'
import { parseStickerAdminIds, isStickerAdmin } from '../lib/sticker-access'
import { addStickerToPack } from '../lib/sticker-store'
import { STICKER_MAX_BYTES, STICKER_RECENT_LIMIT, fitSticker, rankRecent, cleanPackName, dmPushBody, stickerUrl, toStickerRef } from '../lib/dm-stickers'
import { toMessageDto, type DmRow } from '../lib/dm-messages'
import { notifyDmRecipient } from '../lib/dm-notify'
import { NEUTRAL_PUSH_BODY } from '../lib/dm-neutral-push'
import { isStickerCandidate, stripExt, sortByName } from '../lib/sticker-upload-client'
import * as libraryRoute from '../app/api/messages/stickers/route'
import * as stickerImageRoute from '../app/api/messages/stickers/[id]/image/route'
import * as stickerDeleteRoute from '../app/api/messages/stickers/[id]/route'
import * as packsRoute from '../app/api/messages/stickers/packs/route'
import * as packRoute from '../app/api/messages/stickers/packs/[id]/route'
import * as packUploadRoute from '../app/api/messages/stickers/packs/[id]/stickers/route'
import * as messagesRoute from '../app/api/messages/route'

const OWNER = '測試甲-id-aaaa'
const PEER = '測試乙-id-bbbb'
const OUTSIDER = '路人丙-id-cccc'

const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

async function png(w: number, h: number, rgba: [number, number, number, number] = [200, 30, 30, 255]): Promise<Buffer> {
    return sharp({ create: { width: w, height: h, channels: 4, background: { r: rgba[0], g: rgba[1], b: rgba[2], alpha: rgba[3] / 255 } } }).png().toBuffer()
}

async function animatedGif(frames = 3, size = 64): Promise<Buffer> {
    const imgs = await Promise.all(
        Array.from({ length: frames }, (_, i) => sharp({ create: { width: size, height: size, channels: 3, background: { r: 40 * i, g: 90, b: 200 - 40 * i } } }).png().toBuffer()),
    )
    return sharp(imgs, { join: { animated: true } }).gif({ delay: Array(frames).fill(100), loop: 0 }).toBuffer()
}

function uploadReq(bytes: Uint8Array, name = '測試貼圖.png') {
    const form = new FormData()
    form.set('file', new File([new Uint8Array(bytes)], name))
    return new NextRequest('http://localhost/api/messages/stickers/packs/x/stickers', { method: 'POST', body: form })
}

function jsonReq(path: string, body: unknown, method = 'POST') {
    return new NextRequest(`http://localhost${path}`, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
}

function asUser(id: string | null) {
    h.state.user = id ? { id, name: id === OWNER ? '甲' : '乙' } : null
}

function seedPack(name = '測試組', sortOrder = 0) {
    const p = { id: `seed-pack-${h.state.packs.length + 1}`, name, sortOrder, createdAt: new Date() }
    h.state.packs.push(p)
    return p
}

function seedSticker(packId: string, sha = `sha${h.state.stickers.length + 1}`.padEnd(64, '0'), sortOrder = 0) {
    const s: StickerRow = {
        id: `seed-stk-${h.state.stickers.length + 1}`, packId, mime: 'image/webp', data: Buffer.from('RIFF....WEBPfake'),
        width: 320, height: 240, animated: false, sha256: sha, sortOrder, createdAt: new Date(),
    }
    h.state.stickers.push(s)
    return s
}

const savedEnv = { ...process.env }

beforeEach(() => {
    process.env.DM_ALLOWED_USER_IDS = `${OWNER},${PEER}`
    process.env.STICKER_ADMIN_USER_IDS = OWNER
    h.state.packs = []
    h.state.stickers = []
    h.state.usage = []
    h.state.messages = []
    h.state.disguised = false
    h.state.unlocked = true
    h.state.seq = 0
    asUser(OWNER)
    vi.clearAllMocks()
})

afterEach(() => {
    process.env = { ...savedEnv }
})

describe('貼圖管理權限', () => {
    it('STICKER_ADMIN_USER_IDS 解析：逗號分隔、去空白去重、未設定＝沒有人', () => {
        expect(parseStickerAdminIds(undefined)).toEqual([])
        expect(parseStickerAdminIds(' a , b ,a,, ')).toEqual(['a', 'b'])
        expect(isStickerAdmin('x', [])).toBe(false)
        expect(isStickerAdmin(OWNER, [OWNER])).toBe(true)
    })

    it('admin（也在私訊白名單）可建立、改名、排序、刪除貼圖組', async () => {
        const created = await packsRoute.POST(jsonReq('/api/messages/stickers/packs', { name: '  我的第一組  ' }))
        expect(created.status).toBe(201)
        const { pack } = await created.json()
        expect(pack.name).toBe('我的第一組')
        const second = (await (await packsRoute.POST(jsonReq('/api/messages/stickers/packs', { name: '第二組' }))).json()).pack
        expect((await packRoute.PATCH(jsonReq('/x', { name: '改名後' }, 'PATCH'), ctx(pack.id))).status).toBe(200)
        expect(h.state.packs.find(p => p.id === pack.id)!.name).toBe('改名後')
        expect((await packsRoute.PUT(jsonReq('/x', { ids: [second.id, pack.id] }, 'PUT'))).status).toBe(200)
        expect(h.state.packs.find(p => p.id === second.id)!.sortOrder).toBe(0)
        expect(h.state.packs.find(p => p.id === pack.id)!.sortOrder).toBe(1)
        expect((await packRoute.DELETE(jsonReq('/x', {}, 'DELETE'), ctx(pack.id))).status).toBe(200)
        expect(h.state.packs).toHaveLength(1)
    })

    it('非 admin 的白名單使用者：所有管理 API 都是 404，什麼都沒寫入', async () => {
        const pack = seedPack()
        const stk = seedSticker(pack.id)
        asUser(PEER)
        const png1 = await png(40, 40)
        const results = await Promise.all([
            packsRoute.POST(jsonReq('/api/messages/stickers/packs', { name: '偷建' })),
            packsRoute.PUT(jsonReq('/x', { ids: [pack.id] }, 'PUT')),
            packRoute.PATCH(jsonReq('/x', { name: '偷改' }, 'PATCH'), ctx(pack.id)),
            packRoute.DELETE(jsonReq('/x', {}, 'DELETE'), ctx(pack.id)),
            packUploadRoute.POST(uploadReq(png1), ctx(pack.id)),
            stickerDeleteRoute.DELETE(jsonReq('/x', {}, 'DELETE'), ctx(stk.id)),
        ])
        expect(results.map(r => r.status)).toEqual([404, 404, 404, 404, 404, 404])
        expect(h.state.packs).toHaveLength(1)
        expect(h.state.packs[0].name).toBe('測試組')
        expect(h.state.stickers).toHaveLength(1)
    })

    it('不在私訊白名單的人（即使在 admin 清單）與匿名：一律 404', async () => {
        process.env.STICKER_ADMIN_USER_IDS = `${OWNER},${OUTSIDER}`
        const pack = seedPack()
        const stk = seedSticker(pack.id)
        for (const who of [OUTSIDER, null]) {
            asUser(who)
            expect((await packsRoute.POST(jsonReq('/x', { name: 'x' }))).status).toBe(404)
            expect((await libraryRoute.GET()).status).toBe(404)
            expect((await stickerImageRoute.GET(new NextRequest('http://localhost/x'), ctx(stk.id))).status).toBe(404)
            expect((await stickerDeleteRoute.DELETE(jsonReq('/x', {}, 'DELETE'), ctx(stk.id))).status).toBe(404)
        }
        expect(h.state.packs).toHaveLength(1)
    })

    it('兩位白名單使用者看到同一套貼圖（使用權不限 admin）', async () => {
        const pack = seedPack('共用組')
        seedSticker(pack.id)
        const asAdmin = await (await libraryRoute.GET()).json()
        asUser(PEER)
        const asPeer = await (await libraryRoute.GET()).json()
        expect(asPeer.packs).toEqual(asAdmin.packs)
        expect(asPeer.packs[0].name).toBe('共用組')
        expect(asPeer.packs[0].stickers).toHaveLength(1)
        // list payload never carries image bytes
        expect(JSON.stringify(asPeer)).not.toContain('RIFF')
    })
})

describe('上傳驗證：magic bytes、2MB、去重', () => {
    it('依內容判斷格式，不信副檔名；APNG 與 PNG 分開', async () => {
        expect(detectStickerFormat(await png(8, 8))).toBe('png')
        expect(detectStickerFormat(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).jpeg().toBuffer())).toBe('jpeg')
        expect(detectStickerFormat(await animatedGif())).toBe('gif')
        expect(detectStickerFormat(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).webp().toBuffer())).toBe('webp')
        const base = await png(8, 8)
        // insert an acTL chunk (type only matters for detection) right after IHDR
        const acTL = Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from('acTL'), Buffer.alloc(8), Buffer.alloc(4)])
        const apng = Buffer.concat([base.subarray(0, 33), acTL, base.subarray(33)])
        expect(detectStickerFormat(apng)).toBe('apng')
        expect(detectStickerFormat(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
        expect(detectStickerFormat(new TextEncoder().encode('我是文字，副檔名叫 貼圖.png'))).toBeNull()
        const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45])
        expect(detectStickerFormat(wav)).toBeNull()
    })

    it('上傳路由：偽裝成 .png 的文字檔 → 400，空檔 → 400，沒有寫入', async () => {
        const pack = seedPack()
        const fake = await packUploadRoute.POST(uploadReq(new TextEncoder().encode('這不是圖片'), '假圖.png'), ctx(pack.id))
        expect(fake.status).toBe(400)
        expect((await fake.json()).error).toContain('PNG')
        const empty = await packUploadRoute.POST(uploadReq(new Uint8Array(), '空.png'), ctx(pack.id))
        expect(empty.status).toBe(400)
        expect(h.state.stickers).toHaveLength(0)
    })

    it('單檔超過 2MB → 413（路由與處理函式都擋）', async () => {
        const pack = seedPack()
        const big = new Uint8Array(STICKER_MAX_BYTES + 1)
        big.set((await png(8, 8)).subarray(0, 16))
        expect(await processSticker(big)).toMatchObject({ ok: false, status: 413 })
        const res = await packUploadRoute.POST(uploadReq(big, '太大.png'), ctx(pack.id))
        expect(res.status).toBe(413)
        expect(h.state.stickers).toHaveLength(0)
        expect((await processSticker(await png(100, 100))).ok).toBe(true)
    })

    it('靜態圖縮到長邊 320 並存成 WebP，保留透明；不放大小圖', async () => {
        const wide = await processSticker(await png(1280, 640, [10, 200, 90, 128]))
        expect(wide.ok).toBe(true)
        if (!wide.ok) return
        expect(wide.sticker.mime).toBe('image/webp')
        expect(wide.sticker.width).toBe(320)
        expect(wide.sticker.height).toBe(160)
        expect(wide.sticker.animated).toBe(false)
        const meta = await sharp(wide.sticker.data).metadata()
        expect(meta.format).toBe('webp')
        expect(meta.hasAlpha).toBe(true)
        const small = await processSticker(await png(50, 40))
        expect(small.ok && [small.sticker.width, small.sticker.height]).toEqual([50, 40])
    })

    it('動態 GIF 保留動畫（多張影格）', async () => {
        const gif = await animatedGif(4, 600)
        const out = await processSticker(gif)
        expect(out.ok).toBe(true)
        if (!out.ok) return
        expect(out.sticker.animated).toBe(true)
        const meta = await sharp(out.sticker.data, { animated: true }).metadata()
        expect(meta.pages).toBe(4)
        expect(out.sticker.data.length).toBeLessThanOrEqual(gif.length)
    })

    it('處理後比原檔大時存原檔（小張動圖）', async () => {
        const gif = await animatedGif(2, 16)
        const out = await processSticker(gif)
        expect(out.ok).toBe(true)
        if (!out.ok) return
        expect(out.sticker.animated).toBe(true)
        expect(out.sticker.data.length).toBeLessThanOrEqual(gif.length)
    })

    it('以處理後內容 sha256 去重：同組、跨組都跳過並說明在哪一組', async () => {
        const a = seedPack('甲組')
        const b = seedPack('乙組', 1)
        const bytes = await png(300, 300)
        const first = await addStickerToPack(h.prisma as never, a.id, bytes)
        expect(first.status).toBe('added')
        const again = await addStickerToPack(h.prisma as never, a.id, bytes)
        expect(again).toEqual({ status: 'duplicate', packName: '甲組', samePack: true })
        const cross = await addStickerToPack(h.prisma as never, b.id, bytes)
        expect(cross).toEqual({ status: 'duplicate', packName: '甲組', samePack: false })
        expect(h.state.stickers).toHaveLength(1)
        const other = await addStickerToPack(h.prisma as never, b.id, await png(300, 300, [1, 2, 3, 255]))
        expect(other.status).toBe('added')
        expect(h.state.stickers).toHaveLength(2)
    })

    it('路由回應：新增 201、重複 200 + status=duplicate、找不到組 404', async () => {
        const pack = seedPack()
        const bytes = await png(120, 120)
        const added = await packUploadRoute.POST(uploadReq(bytes), ctx(pack.id))
        expect(added.status).toBe(201)
        expect((await added.json()).status).toBe('added')
        const dup = await packUploadRoute.POST(uploadReq(bytes, '另一個檔名.png'), ctx(pack.id))
        expect(dup.status).toBe(200)
        expect(await dup.json()).toMatchObject({ status: 'duplicate', packName: '測試組' })
        expect((await packUploadRoute.POST(uploadReq(bytes), ctx('not-a-pack'))).status).toBe(404)
    })
})

describe('前端收檔規則', () => {
    it('忽略 __MACOSX、隱藏檔與非圖片；組名去副檔名；中文檔名自然排序', () => {
        expect(isStickerCandidate('貼圖/可愛.png')).toBe(true)
        expect(isStickerCandidate('__MACOSX/貼圖/._可愛.png')).toBe(false)
        expect(isStickerCandidate('貼圖/.DS_Store')).toBe(false)
        expect(isStickerCandidate('貼圖/說明.txt')).toBe(false)
        expect(isStickerCandidate('a/b/動圖.GIF')).toBe(true)
        expect(stripExt('我的貼圖組.zip')).toBe('我的貼圖組')
        expect(sortByName([{ name: '圖10.png' }, { name: '圖2.png' }, { name: '圖1.png' }]).map(f => f.name)).toEqual(['圖1.png', '圖2.png', '圖10.png'])
    })
})

describe('聊天中的貼圖', () => {
    it('傳送貼圖：kind=sticker、不帶文字、記一次使用、回應含貼圖參照', async () => {
        const pack = seedPack()
        const stk = seedSticker(pack.id)
        asUser(PEER)
        const res = await messagesRoute.POST(jsonReq('/api/messages', { stickerId: stk.id, body: '不該存的字' }))
        expect(res.status).toBe(201)
        const { message } = await res.json()
        expect(message.kind).toBe('sticker')
        expect(message.body).toBe('')
        expect(message.sticker).toMatchObject({ id: stk.id, w: 320, h: 240 })
        expect(h.state.messages[0]).toMatchObject({ kind: 'sticker', stickerId: stk.id, body: '' })
        expect(h.state.usage).toHaveLength(1)
        expect(h.state.usage[0]).toMatchObject({ userId: PEER, stickerId: stk.id, count: 1 })
        await messagesRoute.POST(jsonReq('/api/messages', { stickerId: stk.id }))
        expect(h.state.usage[0].count).toBe(2)
    })

    it('不存在的貼圖 → 410（不是 404，避免被當成偽裝上鎖），沒寫訊息', async () => {
        const res = await messagesRoute.POST(jsonReq('/api/messages', { stickerId: 'gone-id' }))
        expect(res.status).toBe(410)
        expect(h.state.messages).toHaveLength(0)
    })

    it('貼圖被刪除後，舊訊息保留並標記「貼圖已移除」（sticker=null）', async () => {
        const pack = seedPack()
        const stk = seedSticker(pack.id)
        const base: DmRow = {
            id: 'm1', senderId: OWNER, body: '', imageMime: null, ephemeral: false, readAt: null,
            createdAt: new Date(), isReply: false, replyToId: null, kind: 'sticker',
        }
        const before = toMessageDto({ ...base, sticker: { id: stk.id, sha256: stk.sha256, width: 320, height: 240 } }, OWNER)
        expect(before.kind).toBe('sticker')
        expect(before.sticker).toMatchObject({ id: stk.id })
        await messagesRoute.POST(jsonReq('/api/messages', { stickerId: stk.id }))
        expect((await stickerDeleteRoute.DELETE(jsonReq('/x', {}, 'DELETE'), ctx(stk.id))).status).toBe(200)
        expect(h.state.messages[0].stickerId).toBeNull()
        const after = toMessageDto({ ...base, sticker: null }, OWNER)
        expect(after.kind).toBe('sticker')
        expect(after.sticker).toBeNull()
    })

    it('刪整組：組內貼圖一起清掉、訊息保留', async () => {
        const pack = seedPack()
        const stk = seedSticker(pack.id)
        await messagesRoute.POST(jsonReq('/api/messages', { stickerId: stk.id }))
        await packRoute.DELETE(jsonReq('/x', {}, 'DELETE'), ctx(pack.id))
        expect(h.state.stickers).toHaveLength(0)
        expect(h.state.messages).toHaveLength(1)
        expect(h.state.messages[0].stickerId).toBeNull()
    })

    it('引用貼圖訊息：預覽標成貼圖；可引用範圍排除通話紀錄但包含貼圖', async () => {
        const row: DmRow = {
            id: 'm2', senderId: OWNER, body: '', imageMime: null, ephemeral: false, readAt: null, createdAt: new Date(),
            isReply: true, replyToId: 'm1',
            replyTo: { id: 'm1', senderId: PEER, body: '', imageMime: null, kind: 'sticker' },
        }
        const dto = toMessageDto(row, OWNER)
        expect(dto.replyTo).toMatchObject({ id: 'm1', isSticker: true, mine: false })
        h.prisma.directMessage.findFirst.mockResolvedValueOnce({ id: 'm1' } as never)
        const pack = seedPack()
        const stk = seedSticker(pack.id)
        await messagesRoute.POST(jsonReq('/api/messages', { stickerId: stk.id, replyToId: 'm1' }))
        expect((h.prisma.directMessage.findFirst.mock.calls[0] as unknown as [{ where: unknown }])[0].where).toMatchObject({ id: 'm1', kind: { not: 'call' } })
        expect(h.state.messages[0]).toMatchObject({ replyToId: 'm1', isReply: true })
    })

    it('閱後即焚設定照樣套用在貼圖訊息', async () => {
        const pack = seedPack()
        const stk = seedSticker(pack.id)
        const res = await messagesRoute.POST(jsonReq('/api/messages', { stickerId: stk.id, ephemeral: true }))
        expect((await res.json()).message.ephemeral).toBe(true)
    })
})

describe('常用貼圖排序', () => {
    const ref = (n: number) => ({ id: `s${n}`, sha256: String(n).padEnd(64, '0'), width: 10, height: 10 })
    it('次數多的在前；次數相同時最近用的在前；最多 24 個', () => {
        const day = (d: number) => new Date(Date.UTC(2026, 11, d))
        const rows = [
            { count: 2, lastUsedAt: day(1), sticker: ref(1) },
            { count: 5, lastUsedAt: day(2), sticker: ref(2) },
            { count: 2, lastUsedAt: day(9), sticker: ref(3) },
        ]
        expect(rankRecent(rows).map(r => r.id)).toEqual(['s2', 's3', 's1'])
        const many = Array.from({ length: 40 }, (_, i) => ({ count: 1, lastUsedAt: day(1 + (i % 28)), sticker: ref(i) }))
        expect(rankRecent(many)).toHaveLength(STICKER_RECENT_LIMIT)
    })

    it('GET 清單只含自己的使用紀錄（跨裝置、與對方互不影響）', async () => {
        const pack = seedPack()
        const a = seedSticker(pack.id, 'a'.repeat(64), 0)
        const b = seedSticker(pack.id, 'b'.repeat(64), 1)
        h.state.usage.push({ userId: OWNER, stickerId: a.id, count: 1, lastUsedAt: new Date() })
        h.state.usage.push({ userId: PEER, stickerId: b.id, count: 9, lastUsedAt: new Date() })
        const mine = await (await libraryRoute.GET()).json()
        expect(mine.recent.map((r: { id: string }) => r.id)).toEqual([a.id])
        asUser(PEER)
        const theirs = await (await libraryRoute.GET()).json()
        expect(theirs.recent.map((r: { id: string }) => r.id)).toEqual([b.id])
    })
})

describe('小工具', () => {
    it('縮放顯示尺寸、組名清理、圖片網址、推播文字', () => {
        expect(fitSticker(320, 160, 150)).toEqual({ width: 150, height: 75 })
        expect(fitSticker(60, 40, 150)).toEqual({ width: 60, height: 40 })
        expect(cleanPackName('   ')).toBe('新貼圖組')
        expect(cleanPackName('  可愛  的   貓  ')).toBe('可愛 的 貓')
        expect(Array.from(cleanPackName('一二三四五六七八九十'.repeat(5))).length).toBe(30)
        expect(stickerUrl(toStickerRef({ id: 'abc', sha256: 'f'.repeat(64), width: 1, height: 1 }))).toBe('/api/messages/stickers/abc/image?v=ffffffffffff')
        expect(dmPushBody('小明', 'sticker')).toBe('小明 傳送了貼圖')
        expect(dmPushBody('小明', 'text')).toBe('小明 傳了一則訊息')
    })

    it('推播：貼圖寫「傳送了貼圖」；偽裝收件人只收中性文字', async () => {
        await notifyDmRecipient(PEER, 'sticker', '測試甲-id-aaaa')
        expect(h.sendPushToMany).toHaveBeenLastCalledWith([PEER], '新訊息', '小明 傳送了貼圖', 'dm')
        h.state.disguised = true
        await notifyDmRecipient(PEER, 'sticker')
        const last = h.sendPushToMany.mock.calls.at(-1)!
        expect(last[2]).toBe(NEUTRAL_PUSH_BODY)
        expect(last.join(' ')).not.toContain('貼圖')
    })
})

describe('偽裝鎖住時貼圖 API 不給真資料', () => {
    beforeEach(() => {
        h.state.disguised = true
        h.state.unlocked = false
    })

    it('清單：空形狀＋X-DM-Locked，不查資料庫；圖片 404', async () => {
        const pack = seedPack()
        const stk = seedSticker(pack.id)
        const res = await libraryRoute.GET()
        expect(res.status).toBe(200)
        expect(res.headers.get('x-dm-locked')).toBe('1')
        expect(await res.json()).toEqual({ packs: [], recent: [] })
        expect(h.prisma.dmStickerPack.findMany).not.toHaveBeenCalled()
        const img = await stickerImageRoute.GET(new NextRequest('http://localhost/x'), ctx(stk.id))
        expect(img.status).toBe(404)
        expect(h.prisma.dmSticker.findUnique).not.toHaveBeenCalled()
    })

    it('送貼圖 404、什麼都不寫；admin 的管理 API 也是 404（不能繞過偽裝）', async () => {
        const pack = seedPack()
        const stk = seedSticker(pack.id)
        expect((await messagesRoute.POST(jsonReq('/api/messages', { stickerId: stk.id }))).status).toBe(404)
        expect(h.state.messages).toHaveLength(0)
        expect(h.state.usage).toHaveLength(0)
        const png1 = await png(30, 30)
        const results = await Promise.all([
            packsRoute.POST(jsonReq('/x', { name: '鎖住時建立' })),
            packRoute.DELETE(jsonReq('/x', {}, 'DELETE'), ctx(pack.id)),
            packUploadRoute.POST(uploadReq(png1), ctx(pack.id)),
            stickerDeleteRoute.DELETE(jsonReq('/x', {}, 'DELETE'), ctx(stk.id)),
        ])
        expect(results.map(r => r.status)).toEqual([404, 404, 404, 404])
        expect(h.state.packs).toHaveLength(1)
        expect(h.state.stickers).toHaveLength(1)
    })

    it('解鎖後恢復正常', async () => {
        const pack = seedPack()
        seedSticker(pack.id)
        h.state.unlocked = true
        const res = await libraryRoute.GET()
        expect(res.headers.get('x-dm-locked')).toBeNull()
        expect((await res.json()).packs).toHaveLength(1)
    })
})

describe('貼圖圖片 endpoint', () => {
    it('Cache-Control 為 private, max-age=86400, immutable，帶 ETag，If-None-Match 回 304', async () => {
        const pack = seedPack()
        const stk = seedSticker(pack.id)
        const res = await stickerImageRoute.GET(new NextRequest('http://localhost/x'), ctx(stk.id))
        expect(res.status).toBe(200)
        expect(res.headers.get('cache-control')).toBe('private, max-age=86400, immutable')
        expect(res.headers.get('content-type')).toBe('image/webp')
        expect(res.headers.get('x-content-type-options')).toBe('nosniff')
        const etag = res.headers.get('etag')!
        const cond = await stickerImageRoute.GET(new NextRequest('http://localhost/x', { headers: { 'if-none-match': etag } }), ctx(stk.id))
        expect(cond.status).toBe(304)
    })
})


// ---------------------------------------------------------------------------
// T-GB-028b: inline stickers in text, keywords, typing suggestions
// ---------------------------------------------------------------------------
import {
    DM_INLINE_STICKER_MAX,
    bodyDisplayLength,
    defaultKeywordsFromFilename,
    extractStickerIds,
    inputEqualsTerm,
    matchStickers,
    parseBodyParts,
    parseKeywordInput,
    plainBody,
    replaceUnknownTokens,
    stickerToken,
    type StickerPackDto,
    type StickerRef,
} from '../lib/dm-stickers'
import { quoteSummary } from '../lib/sheet-notes'
import { recordStickerUses } from '../lib/sticker-store'

const T = (id: string) => stickerToken(id)

describe('行內貼圖 token', () => {
    it('解析：文字與貼圖依序切開，重複的 id 各算一次，壞格式原樣當文字', () => {
        expect(parseBodyParts(`好累${T('a1')}${T('a1')}真的`)).toEqual([
            { t: 'text', v: '好累' }, { t: 'sticker', id: 'a1' }, { t: 'sticker', id: 'a1' }, { t: 'text', v: '真的' },
        ])
        expect(extractStickerIds(`${T('a1')}x${T('b2')}${T('a1')}`)).toEqual(['a1', 'b2', 'a1'])
        expect(parseBodyParts('[[s:]] [[s:a b]] [[x:a]]')).toEqual([{ t: 'text', v: '[[s:]] [[s:a b]] [[x:a]]' }])
    })

    it('長度：每個 token 只算 1 個字；摘要與複製把 token 換成「[貼圖]」', () => {
        const body = `好累${T('cabcdefghijklmnopqrstuvwx')}${T('cabcdefghijklmnopqrstuvwy')}`
        expect(bodyDisplayLength(body)).toBe(4)
        expect(plainBody(body)).toBe('好累[貼圖][貼圖]')
        expect(quoteSummary({ body, hasImage: false })).toBe('好累[貼圖][貼圖]')
    })

    it('不存在的 token 換成純文字「[貼圖]」，存在的保留', () => {
        expect(replaceUnknownTokens(`${T('ok')}和${T('nope')}`, new Set(['ok']))).toBe(`${T('ok')}和[貼圖]`)
    })
})

describe('送出含行內貼圖的文字', () => {
    it('存成文字訊息、回應附 inlineStickers、每個貼圖累計常用（同一張用兩次算兩次）', async () => {
        const pack = seedPack()
        const a = seedSticker(pack.id)
        const b = seedSticker(pack.id)
        asUser(PEER)
        const res = await messagesRoute.POST(jsonReq('/api/messages', { body: `好累${T(a.id)}${T(a.id)}${T(b.id)}` }))
        expect(res.status).toBe(201)
        const { message } = await res.json()
        expect(message.kind).toBe('text')
        expect(message.body).toBe(`好累${T(a.id)}${T(a.id)}${T(b.id)}`)
        expect(Object.keys(message.inlineStickers).sort()).toEqual([a.id, b.id].sort())
        expect(message.inlineStickers[a.id]).toMatchObject({ id: a.id, w: 320, h: 240 })
        expect(h.state.usage.find(u => u.stickerId === a.id)?.count).toBe(2)
        expect(h.state.usage.find(u => u.stickerId === b.id)?.count).toBe(1)
        expect(h.state.usage.every(u => u.userId === PEER)).toBe(true)
    })

    it('不存在的 token 在儲存時換成「[貼圖]」，訊息照送、不記使用', async () => {
        const pack = seedPack()
        const a = seedSticker(pack.id)
        const res = await messagesRoute.POST(jsonReq('/api/messages', { body: `嗨${T(a.id)}${T('ghost-id')}` }))
        expect(res.status).toBe(201)
        expect(h.state.messages[0].body).toBe(`嗨${T(a.id)}[貼圖]`)
        expect(h.state.usage).toHaveLength(1)
    })

    it('上限：最多 20 個貼圖（超過 400、沒寫入）；token 計 1 字，2000 字加貼圖不會誤擋', async () => {
        const pack = seedPack()
        const a = seedSticker(pack.id)
        const over = Array.from({ length: DM_INLINE_STICKER_MAX + 1 }, () => T(a.id)).join('')
        const bad = await messagesRoute.POST(jsonReq('/api/messages', { body: `好${over}` }))
        expect(bad.status).toBe(400)
        expect(h.state.messages).toHaveLength(0)
        const full = '字'.repeat(2000 - DM_INLINE_STICKER_MAX) + Array.from({ length: DM_INLINE_STICKER_MAX }, () => T(a.id)).join('')
        expect((await messagesRoute.POST(jsonReq('/api/messages', { body: full }))).status).toBe(201)
        const tooLong = '字'.repeat(2001 - 1) + T(a.id)
        expect((await messagesRoute.POST(jsonReq('/api/messages', { body: tooLong }))).status).toBe(400)
    })

    it('推播不帶訊息文字，含貼圖的文字訊息也一樣只說誰傳了訊息', () => {
        expect(dmPushBody('小明', 'text')).toBe('小明 傳了一則訊息')
        expect(dmPushBody('小明', 'text')).not.toContain('s:')
    })

    it('列表：含 token 的訊息附 inlineStickers，已刪的貼圖不在裡面（顯示成「[貼圖]」）；引用預覽換成「[貼圖]」', async () => {
        const pack = seedPack()
        const a = seedSticker(pack.id)
        const row = (id: string, body: string, extra: Record<string, unknown> = {}) => ({
            id, senderId: PEER, body, imageMime: null, ephemeral: false, readAt: null, createdAt: new Date(), isReply: false, replyToId: null,
            kind: 'text', callType: null, callDurationSec: null, callResult: null, sticker: null, replyTo: null, ...extra,
        })
        const rows = [
            row('m1', `嗨${T(a.id)}${T('已刪除的id')}`),
            row('m2', '回', { isReply: true, replyToId: 'm1', replyTo: { id: 'm1', senderId: PEER, body: `嗨${T(a.id)}`, imageMime: null, kind: 'text' } }),
        ]
        h.prisma.directMessage.findMany.mockResolvedValueOnce([] as never[]).mockResolvedValueOnce(rows.slice().reverse() as never[])
        const res = await messagesRoute.GET(new NextRequest('http://localhost/api/messages'))
        const data = await res.json()
        const m1 = data.messages.find((m: { id: string }) => m.id === 'm1')
        expect(Object.keys(m1.inlineStickers)).toEqual([a.id])
        const m2 = data.messages.find((m: { id: string }) => m.id === 'm2')
        expect(m2.replyTo.body).toBe('嗨[貼圖]')
        expect(m2.inlineStickers).toBeUndefined()
    })

    it('鎖住時送出含 token 的文字：404、什麼都不寫', async () => {
        const pack = seedPack()
        const a = seedSticker(pack.id)
        h.state.disguised = true
        h.state.unlocked = false
        expect((await messagesRoute.POST(jsonReq('/api/messages', { body: `嗨${T(a.id)}` }))).status).toBe(404)
        expect(h.state.messages).toHaveLength(0)
        expect(h.state.usage).toHaveLength(0)
    })
})

describe('三條送貼圖路徑都會累計常用，送出後清單馬上變', () => {
    it('大貼圖（手機、電腦一般聊天、試算表共用同一個送出 API）與行內貼圖都進 GET 清單的 recent', async () => {
        const pack = seedPack()
        const a = seedSticker(pack.id)
        const b = seedSticker(pack.id)
        const c = seedSticker(pack.id)
        asUser(PEER)
        await messagesRoute.POST(jsonReq('/api/messages', { stickerId: a.id }))
        let lib = await (await libraryRoute.GET()).json()
        expect(lib.recent.map((s: StickerRef) => s.id)).toEqual([a.id])
        await messagesRoute.POST(jsonReq('/api/messages', { body: `好累${T(b.id)}${T(c.id)}${T(c.id)}` }))
        lib = await (await libraryRoute.GET()).json()
        expect(lib.recent[0].id).toBe(c.id)
        expect(new Set(lib.recent.map((s: StickerRef) => s.id))).toEqual(new Set([a.id, b.id, c.id]))
    })

    it('recordStickerUses：同一張多次一次寫入，出錯不影響送出', async () => {
        const pack = seedPack()
        const a = seedSticker(pack.id)
        await recordStickerUses(h.prisma as never, OWNER, [a.id, a.id, a.id])
        expect(h.state.usage[0].count).toBe(3)
        h.prisma.dmStickerUsage.upsert.mockRejectedValueOnce(new Error('db down'))
        await expect(recordStickerUses(h.prisma as never, OWNER, [a.id])).resolves.toBeUndefined()
    })
})

describe('關鍵字：檔名預設與解析', () => {
    it('檔名預設：去副檔名、非字母數字都當分隔、去掉前後數字、純數字或空就留空', () => {
        expect(defaultKeywordsFromFilename('好累.png')).toEqual(['好累'])
        expect(defaultKeywordsFromFilename('好累_03.png')).toEqual(['好累'])
        expect(defaultKeywordsFromFilename('好累01.gif')).toEqual(['好累'])
        expect(defaultKeywordsFromFilename('開心-大笑_2.webp')).toEqual(['開心', '大笑'])
        expect(defaultKeywordsFromFilename('12.png')).toEqual([])
        expect(defaultKeywordsFromFilename('001_002.png')).toEqual([])
        expect(defaultKeywordsFromFilename('IMG_2031.jpg')).toEqual([])
        expect(defaultKeywordsFromFilename('')).toEqual([])
        expect(defaultKeywordsFromFilename('貼圖/子資料夾/Tired Cat.PNG')).toEqual(['tired', 'cat'])
    })

    it('owner 輸入：逗號、空白、頓號分隔，去重、轉小寫、最多 12 個', () => {
        expect(parseKeywordInput('好累, 累　睏、好累')).toEqual(['好累', '累', '睏'])
        expect(parseKeywordInput('')).toEqual([])
        expect(parseKeywordInput(Array.from({ length: 30 }, (_, i) => `詞${String.fromCharCode(0x4e00 + i)}`).join(','))).toHaveLength(12)
        expect(parseKeywordInput(['A', 'b'])).toEqual(['a', 'b'])
    })

    it('上傳時用檔名當預設關鍵字（中文檔名），重複上傳不改已存在的', async () => {
        const pack = seedPack()
        const res = await packUploadRoute.POST(uploadReq(await png(64, 64), '好累_03.png'), ctx(pack.id))
        expect(res.status).toBe(201)
        expect(h.state.stickers[0].keywords).toEqual(['好累'])
        const res2 = await packUploadRoute.POST(uploadReq(await png(64, 64, [1, 2, 3, 255]), '12.png'), ctx(pack.id))
        expect(res2.status).toBe(201)
        expect(h.state.stickers[1].keywords).toEqual([])
        const lib = await (await libraryRoute.GET()).json()
        expect(lib.packs[0].stickers[0].k).toEqual(['好累'])
        expect(lib.packs[0].stickers[1].k).toBeUndefined()
    })

    it('owner 改關鍵字：admin 才能改，非 admin 與匿名 404；清空可行', async () => {
        const pack = seedPack()
        const a = seedSticker(pack.id)
        asUser(PEER)
        expect((await stickerDeleteRoute.PATCH(jsonReq('/x', { keywords: '亂改' }, 'PATCH'), ctx(a.id))).status).toBe(404)
        expect(a.keywords).toBeUndefined()
        asUser(OWNER)
        const ok = await stickerDeleteRoute.PATCH(jsonReq('/x', { keywords: '好累, 累 睏' }, 'PATCH'), ctx(a.id))
        expect(ok.status).toBe(200)
        expect((await ok.json()).keywords).toEqual(['好累', '累', '睏'])
        expect(a.keywords).toEqual(['好累', '累', '睏'])
        expect((await stickerDeleteRoute.PATCH(jsonReq('/x', { keywords: '' }, 'PATCH'), ctx(a.id))).status).toBe(200)
        expect(a.keywords).toEqual([])
        expect((await stickerDeleteRoute.PATCH(jsonReq('/x', { keywords: 'x' }, 'PATCH'), ctx('不存在'))).status).toBe(404)
        expect((await stickerDeleteRoute.PATCH(jsonReq('/x', {}, 'PATCH'), ctx(a.id))).status).toBe(400)
    })
})

describe('打字推薦：比對與排序', () => {
    const mk = (id: string, k?: string[]): StickerRef => ({ id, v: 'v', w: 100, h: 100, ...(k ? { k } : {}) })
    const lib: { packs: StickerPackDto[] } = {
        packs: [
            { id: 'p1', name: '甲', stickers: [mk('contains', ['超級好累啊']), mk('prefix', ['好累的貓']), mk('exact', ['好累']), mk('nokw'), mk('other', ['開心'])] },
            { id: 'p2', name: '乙', stickers: [mk('exact2', ['累']), mk('latin', ['tired', 'sleepy'])] },
        ],
    }

    it('完全相同優先，再來前綴，再來包含；最多 8 個；沒關鍵字或不符的不出現', () => {
        const ids = matchStickers('好累', lib).map(m => m.sticker.id)
        expect(ids).toEqual(['exact', 'exact2', 'prefix', 'contains'])
        expect(ids).not.toContain('nokw')
        expect(ids).not.toContain('other')
    })

    it('取最後 1 到 4 個字：「今天好累」比到「好累」，term 是被比到的詞', () => {
        const hit = matchStickers('今天好累', lib)
        expect(hit[0]).toMatchObject({ term: '好累' })
        expect(hit[0].sticker.id).toBe('exact')
        expect(matchStickers('累', lib)[0]).toMatchObject({ term: '累', sticker: { id: 'exact2' } })
    })

    it('英文取最後一個單字（至少 2 字、不分大小寫）', () => {
        expect(matchStickers('so Tired', lib)[0]).toMatchObject({ term: 'tired', sticker: { id: 'latin' } })
        expect(matchStickers('a', lib)).toEqual([])
    })

    it('組字中、空輸入、結尾是空白或標點、只有 token：都不推薦', () => {
        expect(matchStickers('好累', lib, { composing: true })).toEqual([])
        expect(matchStickers('', lib)).toEqual([])
        expect(matchStickers('好累 ', lib)).toEqual([])
        expect(matchStickers('好累！', lib)).toEqual([])
        expect(matchStickers(T('abc'), lib)).toEqual([])
    })

    it('上限 8 個', () => {
        const many: { packs: StickerPackDto[] } = { packs: [{ id: 'p', name: 'p', stickers: Array.from({ length: 12 }, (_, i) => mk(`s${i}`, ['好累'])) }] }
        expect(matchStickers('好累', many)).toHaveLength(8)
    })

    it('點推薦：輸入剛好等於被比到的詞才送大貼圖；其他情況插入行內', () => {
        expect(inputEqualsTerm('好累', '好累')).toBe(true)
        expect(inputEqualsTerm('  好累 ', '好累')).toBe(true)
        expect(inputEqualsTerm('今天好累', '好累')).toBe(false)
        expect(inputEqualsTerm('Tired', 'tired')).toBe(true)
    })
})
