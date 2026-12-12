import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

type Row = {
    id: string; senderId: string; receiverId: string; body: string
    imageData: Buffer | null; imageMime: string | null; replyToId: string | null; isReply: boolean
    ephemeral: boolean; readAt: Date | null; createdAt: Date
    kind: string; callType: string | null; callDurationSec: number | null; callResult: string | null
}

const db = vi.hoisted(() => {
    const state = { rows: [] as Row[], clears: new Map<string, Date>() }
    // Tiny where-evaluator covering only the shapes the dm code uses.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const match = (r: any, w: any): boolean => {
        if (!w) return true
        return Object.entries(w).every(([k, v]) => {
            if (k === 'OR') return (v as unknown[]).some(x => match(r, x))
            if (k === 'AND') return (v as unknown[]).every(x => match(r, x))
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const val = (r as any)[k]
            if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const o = v as any
                if ('not' in o) return val !== o.not
                if ('gt' in o) return val > o.gt
                if ('gte' in o) return val >= o.gte
                if ('lt' in o) return val !== null && val < o.lt
                if ('lte' in o) return val <= o.lte
            }
            return val === v
        })
    }
    const hydrate = (r: Row) => {
        const q = state.rows.find(x => x.id === r.replyToId)
        return { ...r, replyTo: q ? { id: q.id, senderId: q.senderId, body: q.body, imageMime: q.imageMime, createdAt: q.createdAt } : null }
    }
    const prisma = {
        directMessage: {
            findMany: vi.fn(async ({ where, orderBy, take }: { where: unknown; orderBy?: Array<Record<string, 'asc' | 'desc'>>; take?: number }) => {
                const dir = orderBy?.[0]?.createdAt ?? 'asc'
                const out = state.rows.filter(r => match(r, where)).sort((a, b) =>
                    (a.createdAt.getTime() - b.createdAt.getTime()) * (dir === 'asc' ? 1 : -1))
                return out.slice(0, take ?? out.length).map(hydrate)
            }),
            findFirst: vi.fn(async ({ where }: { where: unknown }) => {
                const r = state.rows.find(x => match(x, where))
                return r ? hydrate(r) : null
            }),
            updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Partial<Row> }) => {
                const hit = state.rows.filter(r => match(r, where))
                hit.forEach(r => Object.assign(r, data))
                return { count: hit.length }
            }),
            deleteMany: vi.fn(async ({ where }: { where: unknown }) => {
                const gone = new Set(state.rows.filter(r => match(r, where)).map(r => r.id))
                state.rows = state.rows.filter(r => !gone.has(r.id))
                state.rows.forEach(r => { if (r.replyToId && gone.has(r.replyToId)) r.replyToId = null })
                return { count: gone.size }
            }),
            create: vi.fn(async ({ data }: { data: Partial<Row> }) => {
                const r: Row = {
                    id: `m${state.rows.length + 1}-${Math.random().toString(36).slice(2, 6)}`,
                    senderId: '', receiverId: '', body: '', imageData: null, imageMime: null, replyToId: null,
                    isReply: false, ephemeral: false, readAt: null, createdAt: new Date(),
                    kind: 'text', callType: null, callDurationSec: null, callResult: null, ...data,
                }
                state.rows.push(r)
                return hydrate(r)
            }),
        },
        dmClear: {
            findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => {
                const c = state.clears.get(where.userId)
                return c ? { clearedAt: c } : null
            }),
            upsert: vi.fn(async ({ where, create, update }: { where: { userId: string }; create: { clearedAt: Date }; update: { clearedAt: Date } }) => {
                state.clears.set(where.userId, state.clears.has(where.userId) ? update.clearedAt : create.clearedAt)
                return {}
            }),
        },
        dmDisguise: { findUnique: vi.fn(async () => null) },
        $transaction: async (fn: (t: unknown) => unknown) => fn(prisma),
    }
    return { state, prisma, getCurrentUser: vi.fn() }
})

vi.mock('@/lib/prisma', () => ({ default: db.prisma }))
vi.mock('@/lib/auth', () => ({ getCurrentUser: db.getCurrentUser }))
vi.mock('@/lib/push-scheduler', () => ({ sendPushToMany: vi.fn() }))
vi.mock('@/lib/social-privacy', () => ({ canNotify: vi.fn().mockResolvedValue(false) }))
vi.mock('@/lib/rate-limiter', () => ({
    createRateLimiter: () => ({ isBlocked: vi.fn().mockResolvedValue(false), record: vi.fn(), reset: vi.fn(), remainingSeconds: vi.fn() }),
}))

import { NextRequest } from 'next/server'
import * as messagesRoute from '../app/api/messages/route'
import * as imageRoute from '../app/api/messages/[id]/image/route'

const A = '測試甲-id-aaaa'
const B = '測試乙-id-bbbb'
const C = '路人丙-id-cccc'

const at = (min: number) => new Date(Date.UTC(2026, 11, 12, 10, min, 0))

function seed(id: string, from: string, min: number, extra: Partial<Row> = {}) {
    db.state.rows.push({
        id, senderId: from, receiverId: from === A ? B : A, body: `內容-${id}`, imageData: null, imageMime: null,
        replyToId: null, isReply: false, ephemeral: false, readAt: null, createdAt: at(min),
        kind: 'text', callType: null, callDurationSec: null, callResult: null, ...extra,
    })
}

async function asUser(id: string) { db.getCurrentUser.mockResolvedValue({ id, email: 'x@example.test', name: id }) }
async function list(id: string) {
    await asUser(id)
    const res = await messagesRoute.GET(new NextRequest('http://localhost/api/messages'))
    return res.json() as Promise<{ messages: Array<{ id: string; replyTo: unknown }>; live: Array<{ id: string; replyGone: boolean }> }>
}
async function burn(id: string, nowMin: number) {
    await asUser(id)
    vi.useFakeTimers(); vi.setSystemTime(at(nowMin))
    try { return await messagesRoute.DELETE() } finally { vi.useRealTimers() }
}
const ids = (r: { messages: Array<{ id: string }> }) => r.messages.map(m => m.id)
const dbIds = () => db.state.rows.map(r => r.id).sort()

describe('單邊焚燒', () => {
    const OLD = process.env.DM_ALLOWED_USER_IDS
    beforeEach(() => {
        process.env.DM_ALLOWED_USER_IDS = `${A},${B}`
        db.state.rows = []
        db.state.clears = new Map()
        vi.clearAllMocks()
    })
    afterEach(() => {
        if (OLD === undefined) delete process.env.DM_ALLOWED_USER_IDS
        else process.env.DM_ALLOWED_USER_IDS = OLD
    })

    it('A 焚燒後 A 看不到舊訊息，B 全部看得到；沒有任何東西被刪', async () => {
        seed('m1', A, 1); seed('m2', B, 2); seed('m3', A, 3)
        const res = await burn(A, 10)
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ ok: true })
        const a = await list(A)
        expect(ids(a)).toEqual([])
        expect(a.live).toEqual([])
        expect(ids(await list(B))).toEqual(['m1', 'm2', 'm3'])
        expect(dbIds()).toEqual(['m1', 'm2', 'm3'])
    })

    it('焚燒之後的新訊息雙方都看得到', async () => {
        seed('m1', A, 1); seed('m2', B, 2)
        await burn(A, 10)
        seed('m3', B, 11); seed('m4', A, 12)
        expect(ids(await list(A))).toEqual(['m3', 'm4'])
        expect(ids(await list(B))).toEqual(['m1', 'm2', 'm3', 'm4'])
    })

    it('只有 A 清時不硬刪（包含 A 重複焚燒）', async () => {
        seed('m1', A, 1); seed('m2', B, 2)
        await burn(A, 10)
        await burn(A, 20)
        expect(dbIds()).toEqual(['m1', 'm2'])
        expect(db.prisma.directMessage.deleteMany).not.toHaveBeenCalled()
    })

    it('A、B 都清後：早於 min 的硬刪；介於兩個時間點之間的只有較早清除的一方看得到', async () => {
        seed('m1', A, 1); seed('m2', B, 2) // 早於兩個清除點
        await burn(A, 5)
        seed('m3', A, 6); seed('m4', B, 7) // 介於 A 清(5) 與 B 清(10) 之間
        const res = await burn(B, 10)
        expect(res.status).toBe(200)
        expect(dbIds()).toEqual(['m3', 'm4']) // m1 m2 <= min(5,10)=5 被硬刪
        expect(ids(await list(A))).toEqual(['m3', 'm4']) // A 在 5 清，6 7 在其後
        expect(ids(await list(B))).toEqual([]) // B 在 10 清，6 7 都已清
        // 之後 A 也清到 11，m3 m4 <= min(11,10)=10 才被硬刪
        await burn(A, 11)
        expect(dbIds()).toEqual([])
    })

    it('lazy sweep：GET 也會把雙方都清過的訊息硬刪（含圖片與通話紀錄）', async () => {
        seed('m1', A, 1, { imageData: Buffer.from([1, 2, 3]), imageMime: 'image/png' })
        seed('call1', A, 2, { kind: 'call', callType: 'audio', callResult: 'completed', callDurationSec: 9 })
        db.state.clears.set(A, at(5)); db.state.clears.set(B, at(6))
        seed('m2', B, 7)
        await list(A)
        expect(dbIds()).toEqual(['m2'])
    })

    it('通話紀錄同樣只對清除者隱藏', async () => {
        seed('call1', A, 1, { kind: 'call', callType: 'video', callResult: 'completed', callDurationSec: 30 })
        await burn(B, 5)
        expect(ids(await list(B))).toEqual([])
        const a = await list(A)
        expect(ids(a)).toEqual(['call1'])
    })

    it('圖片：createdAt <= 我的清除點回 404，對方仍可取得', async () => {
        seed('img1', B, 1, { imageData: Buffer.from([0xff, 0xd8, 0xff, 1]), imageMime: 'image/jpeg' })
        await burn(A, 5)
        seed('img2', B, 6, { imageData: Buffer.from([0xff, 0xd8, 0xff, 2]), imageMime: 'image/jpeg' })
        const get = (id: string) => imageRoute.GET(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id }) })
        await asUser(A)
        expect((await get('img1')).status).toBe(404)
        expect((await get('img2')).status).toBe(200)
        await asUser(B)
        expect((await get('img1')).status).toBe(200)
    })

    it('引用指向我已清除的訊息：只對我是 replyGone，對方照常顯示原文', async () => {
        seed('m1', B, 1)
        seed('m2', A, 2, { isReply: true, replyToId: 'm1' })
        await burn(A, 3)
        seed('m3', B, 4, { isReply: true, replyToId: 'm1' }) // 清除後新訊息引用舊訊息
        const a = await list(A)
        expect(ids(a)).toEqual(['m3'])
        expect(a.messages[0].replyTo).toBe('gone')
        expect(a.live[0].replyGone).toBe(true)
        const b = await list(B)
        const m2 = b.messages.find(m => m.id === 'm2')!
        const m3 = b.messages.find(m => m.id === 'm3')!
        expect(m2.replyTo).toMatchObject({ id: 'm1', body: '內容-m1' })
        expect(m3.replyTo).toMatchObject({ id: 'm1', body: '內容-m1' })
        expect(b.live.every(l => !l.replyGone)).toBe(true)
    })

    it('不能引用自己已清除的訊息（視為「訊息已不存在」）', async () => {
        seed('m1', B, 1)
        await burn(A, 3)
        await asUser(A)
        const res = await messagesRoute.POST(new NextRequest('http://localhost/api/messages', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ body: '回覆', replyToId: 'm1' }),
        }))
        expect(res.status).toBe(201)
        const created = db.state.rows.find(r => r.body === '回覆')!
        expect(created.replyToId).toBeNull()
        expect(created.isReply).toBe(true)
    })

    it('API 回應不透露對方的清除點，焚燒不產生任何訊息列或推播', async () => {
        seed('m1', A, 1)
        await burn(A, 5)
        const b = await list(B)
        expect(JSON.stringify(b)).not.toContain(at(5).toISOString())
        expect(Object.keys(b).sort()).toEqual(['live', 'messages', 'now'])
        expect(db.prisma.directMessage.create).not.toHaveBeenCalled()
        const push = await import('../lib/push-scheduler')
        expect(push.sendPushToMany).not.toHaveBeenCalled()
    })

    it('閱後即焚維持原規則：讀後 30 秒兩邊硬刪', async () => {
        seed('e1', A, 1, { ephemeral: true, readAt: new Date(Date.now() - 31_000), createdAt: new Date(Date.now() - 60_000) })
        await list(B)
        expect(dbIds()).toEqual([])
    })

    it('非白名單仍是 404，且不碰清除點', async () => {
        await asUser(C)
        expect((await messagesRoute.GET(new NextRequest('http://localhost/api/messages'))).status).toBe(404)
        expect((await messagesRoute.DELETE()).status).toBe(404)
        expect(db.prisma.dmClear.upsert).not.toHaveBeenCalled()
        expect(db.state.clears.size).toBe(0)
    })
})
