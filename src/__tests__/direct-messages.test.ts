import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mocks = vi.hoisted(() => ({
    getCurrentUser: vi.fn(),
    sendPushToMany: vi.fn(),
    canNotify: vi.fn(),
    prisma: {
        directMessage: {
            deleteMany: vi.fn(),
            updateMany: vi.fn(),
            findMany: vi.fn(),
            findFirst: vi.fn(),
            create: vi.fn(),
        },
        dmClear: { findUnique: vi.fn(), upsert: vi.fn() },
        dmDisguise: { findUnique: vi.fn() },
        userProfile: { findUnique: vi.fn() },
        user: { findUnique: vi.fn() },
        $transaction: vi.fn(),
    },
}))

vi.mock('@/lib/prisma', () => ({ default: mocks.prisma }))
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }))
vi.mock('@/lib/push-scheduler', () => ({ sendPushToMany: mocks.sendPushToMany }))
vi.mock('@/lib/social-privacy', () => ({ canNotify: mocks.canNotify }))
vi.mock('@/lib/rate-limiter', () => ({
    createRateLimiter: () => ({
        isBlocked: vi.fn().mockResolvedValue(false),
        record: vi.fn(),
        reset: vi.fn(),
        remainingSeconds: vi.fn(),
    }),
}))

import { NextRequest } from 'next/server'
import { parseDmAllowedIds, getDmPeerId, canUseDm } from '../lib/dm-access'
import { detectImageMime, validateDmImage, DM_IMAGE_MAX_BYTES } from '../lib/dm-image'
import {
    EPHEMERAL_TTL_MS,
    burnConversation,
    isEphemeralExpired,
    reconcileMessages,
    sweepEphemeral,
    toLiveState,
    toMessageDto,
    type DmMessageDto,
    type DmRow,
} from '../lib/dm-messages'
import { fitWithin } from '../lib/dm-client-image'
import { notifyDmRecipient } from '../lib/dm-notify'
import * as messagesRoute from '../app/api/messages/route'
import * as imageRoute from '../app/api/messages/[id]/image/route'

const ALICE = '測試甲-id-aaaa'
const BOB = '測試乙-id-bbbb'
const OUTSIDER = '路人丙-id-cccc'

describe('白名單解析', () => {
    it('未設定、空字串、只有空白 → 關閉', () => {
        expect(parseDmAllowedIds(undefined)).toEqual([])
        expect(parseDmAllowedIds('')).toEqual([])
        expect(parseDmAllowedIds('  ,  , ')).toEqual([])
    })
    it('只有 1 個 → 關閉', () => {
        expect(parseDmAllowedIds(ALICE)).toEqual([])
        expect(parseDmAllowedIds(`${ALICE},${ALICE}`)).toEqual([])
    })
    it('恰好 2 個（含前後空白）→ 啟用', () => {
        expect(parseDmAllowedIds(` ${ALICE} , ${BOB} `)).toEqual([ALICE, BOB])
    })
    it('超過 2 個 → 關閉', () => {
        expect(parseDmAllowedIds(`${ALICE},${BOB},${OUTSIDER}`)).toEqual([])
    })
    it('對象 id 與入口判斷', () => {
        const allowed = [ALICE, BOB]
        expect(getDmPeerId(ALICE, allowed)).toBe(BOB)
        expect(getDmPeerId(BOB, allowed)).toBe(ALICE)
        expect(getDmPeerId(OUTSIDER, allowed)).toBeNull()
        expect(canUseDm(OUTSIDER, allowed)).toBe(false)
        expect(canUseDm(ALICE, [])).toBe(false)
    })
})

describe('圖片 magic bytes 驗證', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50])
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0])

    it('認得 jpeg/png/webp', () => {
        expect(detectImageMime(jpeg)).toBe('image/jpeg')
        expect(detectImageMime(png)).toBe('image/png')
        expect(detectImageMime(webp)).toBe('image/webp')
    })
    it('拒絕 gif、文字、被改副檔名的檔案、空檔', () => {
        expect(detectImageMime(gif)).toBeNull()
        expect(detectImageMime(new TextEncoder().encode('<svg>測試</svg>'))).toBeNull()
        expect(validateDmImage(new TextEncoder().encode('我是文字檔偽裝成 photo.jpg'))).toMatchObject({ ok: false, status: 400 })
        expect(validateDmImage(new Uint8Array())).toMatchObject({ ok: false })
    })
    it('RIFF 但不是 WEBP（例如 WAV）要拒絕', () => {
        const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45])
        expect(detectImageMime(wav)).toBeNull()
    })
    it('超過 2MB → 413；剛好 2MB 可過', () => {
        const big = new Uint8Array(DM_IMAGE_MAX_BYTES + 1)
        big.set(jpeg)
        expect(validateDmImage(big)).toMatchObject({ ok: false, status: 413 })
        const edge = new Uint8Array(DM_IMAGE_MAX_BYTES)
        edge.set(jpeg)
        expect(validateDmImage(edge)).toEqual({ ok: true, mime: 'image/jpeg' })
    })
    it('client 縮圖：長邊上限 1600 且不放大', () => {
        expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 })
        expect(fitWithin(3000, 4000)).toEqual({ width: 1200, height: 1600 })
        expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 })
    })
})

describe('閱後即焚 sweep 規則', () => {
    const now = new Date('2026-12-12T10:00:00.000Z')
    const at = (secAgo: number) => new Date(now.getTime() - secAgo * 1000)

    it('readAt 未設 → 不刪', () => {
        expect(isEphemeralExpired({ ephemeral: true, readAt: null }, now)).toBe(false)
    })
    it('讀取後 29 秒 → 不刪', () => {
        expect(isEphemeralExpired({ ephemeral: true, readAt: at(29) }, now)).toBe(false)
    })
    it('剛好 30 秒 → 不刪（嚴格小於）', () => {
        expect(isEphemeralExpired({ ephemeral: true, readAt: at(30) }, now)).toBe(false)
    })
    it('讀取後 31 秒 → 刪', () => {
        expect(isEphemeralExpired({ ephemeral: true, readAt: at(31) }, now)).toBe(true)
    })
    it('非 ephemeral 永不刪', () => {
        expect(isEphemeralExpired({ ephemeral: false, readAt: at(3600) }, now)).toBe(false)
    })
    it('sweepEphemeral 以 ephemeral AND readAt < now-30s 刪除', async () => {
        const deleteMany = vi.fn().mockResolvedValue({ count: 2 })
        const n = await sweepEphemeral({ directMessage: { deleteMany } } as never, now)
        expect(n).toBe(2)
        expect(deleteMany).toHaveBeenCalledWith({
            where: { ephemeral: true, readAt: { lt: new Date(now.getTime() - EPHEMERAL_TTL_MS) } },
        })
    })
})

describe('焚燒（單邊）', () => {
    it('只寫自己的 clearedAt（upsert），對方沒清過就不硬刪', async () => {
        const now = new Date('2026-12-12T12:00:00Z')
        const upsert = vi.fn().mockResolvedValue({})
        const findUnique = vi.fn(async ({ where }: { where: { userId: string } }) =>
            where.userId === ALICE ? { clearedAt: now } : null)
        const deleteMany = vi.fn()
        const tx = vi.fn(async (fn: (t: unknown) => unknown) => fn({ dmClear: { upsert, findUnique }, directMessage: { deleteMany } }))
        const count = await burnConversation({ $transaction: tx } as never, ALICE, BOB, now)
        expect(count).toBe(0)
        expect(tx).toHaveBeenCalledTimes(1)
        expect(upsert).toHaveBeenCalledWith({
            where: { userId: ALICE },
            create: { userId: ALICE, clearedAt: now },
            update: { clearedAt: now },
        })
        expect(deleteMany).not.toHaveBeenCalled()
    })
})

describe('引用回覆', () => {
    const base: DmRow = {
        id: 'm2', senderId: ALICE, body: '回你的話', imageMime: null, ephemeral: false,
        readAt: null, createdAt: new Date('2026-12-12T10:00:00Z'), isReply: true, replyToId: null, replyTo: null,
    }
    it('被引用訊息已被刪（replyToId 被 SetNull）→ gone', () => {
        expect(toMessageDto(base, ALICE).replyTo).toBe('gone')
        expect(toLiveState(base).replyGone).toBe(true)
    })
    it('不是回覆 → null', () => {
        expect(toMessageDto({ ...base, isReply: false }, ALICE).replyTo).toBeNull()
    })
    it('引用圖片訊息 → hasImage，摘要由 UI 顯示 [圖片]', () => {
        const dto = toMessageDto(
            { ...base, replyToId: 'm1', replyTo: { id: 'm1', senderId: BOB, body: '', imageMime: 'image/jpeg' } },
            ALICE,
        )
        expect(dto.replyTo).toEqual({ id: 'm1', body: '', hasImage: true, mine: false })
    })
    it('輪詢時被引用訊息消失 → 已載入的回覆變成 gone', () => {
        const quoted = toMessageDto({ ...base, id: 'm1', isReply: false, body: '原文' }, ALICE)
        const reply = toMessageDto(
            { ...base, replyToId: 'm1', replyTo: { id: 'm1', senderId: ALICE, body: '原文', imageMime: null } },
            ALICE,
        )
        const after = reconcileMessages([quoted, reply], [], [toLiveState(base)])
        expect(after.map(m => m.id)).toEqual(['m2'])
        expect(after[0].replyTo).toBe('gone')
    })
    it('輪詢 live 為空（被焚燒）→ 畫面清空', () => {
        const m = toMessageDto({ ...base, isReply: false }, ALICE)
        expect(reconcileMessages([m], [], [])).toEqual([])
    })
    it('輪詢更新已讀、加入新訊息、依時間排序', () => {
        const a: DmMessageDto = toMessageDto({ ...base, id: 'a', isReply: false }, ALICE)
        const b: DmMessageDto = toMessageDto({ ...base, id: 'b', isReply: false, createdAt: new Date('2026-12-12T10:00:05Z') }, ALICE)
        const readAt = '2026-12-12T10:00:09.000Z'
        const out = reconcileMessages([a], [b], [
            { id: 'a', readAt, replyGone: false },
            { id: 'b', readAt: null, replyGone: false },
        ])
        expect(out.map(m => m.id)).toEqual(['a', 'b'])
        expect(out[0].readAt).toBe(readAt)
    })
})

describe('私訊 API：非成員一律 404', () => {
    const OLD = process.env.DM_ALLOWED_USER_IDS
    beforeEach(() => {
        vi.clearAllMocks()
        process.env.DM_ALLOWED_USER_IDS = `${ALICE},${BOB}`
    })
    afterEach(() => {
        if (OLD === undefined) delete process.env.DM_ALLOWED_USER_IDS
        else process.env.DM_ALLOWED_USER_IDS = OLD
    })

    const get = () => new NextRequest('http://localhost/api/messages')
    const post = () => new NextRequest('http://localhost/api/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: '你好，測試' }),
    })
    const imgParams = { params: Promise.resolve({ id: 'x' }) }

    it('不在白名單的登入者：GET/POST/DELETE/圖片 都是 404 且不碰 DB', async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: OUTSIDER, email: 'x@example.test', name: '路人' })
        for (const res of [
            await messagesRoute.GET(get()),
            await messagesRoute.POST(post()),
            await messagesRoute.DELETE(),
            await imageRoute.GET(get(), imgParams),
        ]) {
            expect(res.status).toBe(404)
        }
        expect(mocks.prisma.directMessage.deleteMany).not.toHaveBeenCalled()
        expect(mocks.prisma.directMessage.findMany).not.toHaveBeenCalled()
        expect(mocks.prisma.directMessage.create).not.toHaveBeenCalled()
        expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    })

    it('未登入也是 404（不是 401）', async () => {
        mocks.getCurrentUser.mockResolvedValue(null)
        expect((await messagesRoute.GET(get())).status).toBe(404)
        expect((await messagesRoute.DELETE()).status).toBe(404)
    })

    it('功能未啟用（env 只有 1 個 id）→ 白名單內的人也是 404', async () => {
        process.env.DM_ALLOWED_USER_IDS = ALICE
        mocks.getCurrentUser.mockResolvedValue({ id: ALICE, email: 'a@example.test', name: '甲' })
        expect((await messagesRoute.GET(get())).status).toBe(404)
    })

    it('成員 GET：先 sweep，再回傳訊息；回應為 no-store', async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: ALICE, email: 'a@example.test', name: '甲' })
        mocks.prisma.directMessage.deleteMany.mockResolvedValue({ count: 0 })
        mocks.prisma.directMessage.updateMany.mockResolvedValue({ count: 1 })
        mocks.prisma.directMessage.findMany.mockResolvedValue([])
        const res = await messagesRoute.GET(new NextRequest('http://localhost/api/messages?visible=1'))
        expect(res.status).toBe(200)
        expect(res.headers.get('cache-control')).toBe('private, no-store')
        expect(mocks.prisma.directMessage.deleteMany).toHaveBeenCalledTimes(1)
        // 已讀只標記「對方寄給我、尚未讀」的訊息
        expect(mocks.prisma.directMessage.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { senderId: BOB, receiverId: ALICE, readAt: null } }),
        )
        expect(await res.json()).toMatchObject({ messages: [], live: [] })
    })

    it('成員 POST 偽造的圖片（文字檔）→ 400，不寫入', async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: ALICE, email: 'a@example.test', name: '甲' })
        const form = new FormData()
        form.set('body', '')
        form.set('image', new File(['我是文字不是圖片'], 'a.jpg', { type: 'image/jpeg' }))
        const res = await messagesRoute.POST(new NextRequest('http://localhost/api/messages', { method: 'POST', body: form }))
        expect(res.status).toBe(400)
        expect(mocks.prisma.directMessage.create).not.toHaveBeenCalled()
    })

    it('成員 POST 超過 2000 字 → 400', async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: ALICE, email: 'a@example.test', name: '甲' })
        const res = await messagesRoute.POST(new NextRequest('http://localhost/api/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ body: '字'.repeat(2001) }),
        }))
        expect(res.status).toBe(400)
    })

    it('成員 DELETE → 焚燒交易只寫自己的清除點，回應不含對方資訊', async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: BOB, email: 'b@example.test', name: '乙' })
        mocks.prisma.$transaction.mockImplementation(async (fn: (t: unknown) => unknown) =>
            fn({ dmClear: mocks.prisma.dmClear, directMessage: { deleteMany: mocks.prisma.directMessage.deleteMany } }))
        mocks.prisma.dmClear.upsert.mockResolvedValue({})
        mocks.prisma.dmClear.findUnique.mockResolvedValue(null)
        const res = await messagesRoute.DELETE()
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ ok: true })
        expect(mocks.prisma.dmClear.upsert.mock.calls[0][0].where).toEqual({ userId: BOB })
        expect(mocks.prisma.directMessage.deleteMany).not.toHaveBeenCalled()
    })
})

describe('私訊推播開關', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        mocks.canNotify.mockResolvedValue(true)
        mocks.sendPushToMany.mockResolvedValue(undefined)
    })

    it('dmNotify=true 會推播，內容不含訊息文字', async () => {
        mocks.prisma.userProfile.findUnique
            .mockResolvedValueOnce({ dmNotify: true })
            .mockResolvedValueOnce({ dmPeerAlias: '小明' })
        expect(await notifyDmRecipient(BOB, 'text', ALICE)).toBe(true)
        expect(mocks.sendPushToMany).toHaveBeenCalledWith([BOB], '新訊息', '小明 傳了一則訊息', 'dm')
        // an alias means the sender's real name is never read
        expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled()
    })

    it('dmNotify=false 不推播', async () => {
        mocks.prisma.userProfile.findUnique.mockResolvedValueOnce({ dmNotify: false })
        expect(await notifyDmRecipient(BOB)).toBe(false)
        expect(mocks.sendPushToMany).not.toHaveBeenCalled()
    })

    it('notifySocial 關閉時即使 dmNotify=true 也不推播', async () => {
        mocks.prisma.userProfile.findUnique.mockResolvedValueOnce({ dmNotify: true })
        mocks.canNotify.mockResolvedValue(false)
        expect(await notifyDmRecipient(BOB)).toBe(false)
        expect(mocks.sendPushToMany).not.toHaveBeenCalled()
    })

    it('收件人沒設代稱 → 推播用寄件人的正常名稱（顯示名稱去空白，沒有則帳號名稱）', async () => {
        mocks.prisma.userProfile.findUnique.mockResolvedValueOnce({ dmNotify: true }).mockResolvedValueOnce({ dmPeerAlias: null })
        mocks.prisma.user.findUnique.mockResolvedValueOnce({ name: '帳號甲', profile: { displayName: ' 王小明 ' } })
        expect(await notifyDmRecipient(BOB, 'text', ALICE)).toBe(true)
        expect(mocks.sendPushToMany).toHaveBeenCalledWith([BOB], '新訊息', '王小明 傳了一則訊息', 'dm')
        expect(mocks.prisma.user.findUnique.mock.calls[0][0].where).toEqual({ id: ALICE })

        mocks.prisma.userProfile.findUnique.mockResolvedValueOnce({ dmNotify: true }).mockResolvedValueOnce({ dmPeerAlias: null })
        mocks.prisma.user.findUnique.mockResolvedValueOnce({ name: '帳號甲', profile: { displayName: null } })
        await notifyDmRecipient(BOB, 'text', ALICE)
        expect(mocks.sendPushToMany).toHaveBeenLastCalledWith([BOB], '新訊息', '帳號甲 傳了一則訊息', 'dm')
    })

    it('收件人沒有 profile 列 → 預設推播，名稱用寄件人的正常名稱', async () => {
        mocks.prisma.userProfile.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
        mocks.prisma.user.findUnique.mockResolvedValueOnce({ name: '帳號甲', profile: null })
        expect(await notifyDmRecipient(BOB, 'text', ALICE)).toBe(true)
        expect(mocks.sendPushToMany).toHaveBeenCalledWith([BOB], '新訊息', '帳號甲 傳了一則訊息', 'dm')
    })
})
