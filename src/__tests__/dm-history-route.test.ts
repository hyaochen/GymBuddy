import { describe, it, expect, vi, beforeEach } from 'vitest'

type Row = {
    id: string; senderId: string; receiverId: string; body: string
    imageMime: string | null; replyToId: string | null; isReply: boolean
    ephemeral: boolean; readAt: Date | null; createdAt: Date; kind: string
}

const db = vi.hoisted(() => {
    const state = {
        rows: [] as Row[],
        clears: new Map<string, Date>(),
        guard: null as unknown,
        sweeps: 0,
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const match = (r: any, w: any): boolean => {
        if (!w) return true
        return Object.entries(w).every(([k, v]) => {
            if (k === 'OR') return (v as unknown[]).some(x => match(r, x))
            if (k === 'AND') return (v as unknown[]).every(x => match(r, x))
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const val = (r as any)[k]
            if (v instanceof Date) return val instanceof Date && val.getTime() === v.getTime()
            if (v !== null && typeof v === 'object') {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const o = v as any
                if ('contains' in o) return typeof val === 'string' && val.toLowerCase().includes(String(o.contains).toLowerCase())
                if ('not' in o) return val !== o.not
                if ('gt' in o) return val > o.gt
                if ('lt' in o) return val < o.lt
                if ('gte' in o) return val >= o.gte
                if ('lte' in o) return val <= o.lte
            }
            return val === v
        })
    }
    const cmp = (a: Row, b: Row, order: Array<Record<string, 'asc' | 'desc'>>) => {
        for (const o of order) {
            const [k, d] = Object.entries(o)[0]
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const av = (a as any)[k] instanceof Date ? (a as any)[k].getTime() : (a as any)[k]
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const bv = (b as any)[k] instanceof Date ? (b as any)[k].getTime() : (b as any)[k]
            if (av !== bv) return (av < bv ? -1 : 1) * (d === 'asc' ? 1 : -1)
        }
        return 0
    }
    const hydrate = (r: Row) => ({ ...r, imageData: undefined, replyTo: null, sticker: null })
    const prisma = {
        directMessage: {
            findMany: vi.fn(async ({ where, orderBy, take }: { where: unknown; orderBy: Array<Record<string, 'asc' | 'desc'>>; take?: number }) =>
                state.rows.filter(r => match(r, where)).sort((a, b) => cmp(a, b, orderBy)).slice(0, take ?? 9999).map(hydrate)),
            findFirst: vi.fn(async ({ where }: { where: unknown }) => {
                const r = state.rows.find(x => match(x, where))
                return r ? hydrate(r) : null
            }),
            updateMany: vi.fn(async () => ({ count: 0 })),
            deleteMany: vi.fn(async () => { state.sweeps++; return { count: 0 } }),
        },
        dmClear: {
            findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => {
                const c = state.clears.get(where.userId)
                return c ? { clearedAt: c } : null
            }),
        },
        dmSticker: { findMany: vi.fn(async () => []) },
    }
    return { state, prisma }
})

vi.mock('@/lib/prisma', () => ({ default: db.prisma }))
vi.mock('@/lib/rate-limiter', () => ({
    createRateLimiter: () => ({ isBlocked: vi.fn().mockResolvedValue(false), record: vi.fn(), reset: vi.fn(), remainingSeconds: vi.fn() }),
}))
vi.mock('@/lib/push-scheduler', () => ({ sendPushToMany: vi.fn() }))
vi.mock('@/lib/dm-access', async () => {
    const { NextResponse } = await import('next/server')
    return {
        dmNotFound: () => NextResponse.json({ error: 'Not found' }, { status: 404 }),
        requireDmUser: vi.fn(async () => db.state.guard ?? NextResponse.json({ error: 'Not found' }, { status: 404 })),
    }
})

import { NextRequest } from 'next/server'
import * as listRoute from '../app/api/messages/route'
import * as searchRoute from '../app/api/messages/search/route'

const A = '測試甲-id-aaaa'
const B = '測試乙-id-bbbb'
const T0 = Date.UTC(2026, 11, 1, 0, 0, 0)

function seed(n: number, extra: Partial<Row> = {}) {
    const from = n % 2 === 0 ? A : B
    db.state.rows.push({
        id: `m${String(n).padStart(4, '0')}`, senderId: from, receiverId: from === A ? B : A, body: `第 ${n} 則 今天練腿`,
        imageMime: null, replyToId: null, isReply: false, ephemeral: false, readAt: null,
        createdAt: new Date(T0 + n * 60_000), kind: 'text', ...extra,
    })
}
const open = () => { db.state.guard = { user: { id: A }, peerId: B, disguised: false, locked: false, token: undefined } }
const lock = () => { db.state.guard = { user: { id: A }, peerId: B, disguised: true, locked: true, token: undefined } }
const anon = () => { db.state.guard = null }
const get = (url: string) => listRoute.GET(new NextRequest(`http://localhost${url}`))
const search = (url: string) => searchRoute.GET(new NextRequest(`http://localhost${url}`))
const cur = (n: number) => `${T0 + n * 60_000}_m${String(n).padStart(4, '0')}`

describe('歷史分頁 API', () => {
    beforeEach(() => {
        db.state.rows = []
        db.state.clears = new Map()
        db.state.sweeps = 0
        vi.clearAllMocks()
        for (let n = 1; n <= 300; n++) seed(n)
        open()
    })

    it('before：回游標之前的 50 則（舊到新），hasMore 為真', async () => {
        const body = await (await get(`/api/messages?before=${cur(101)}`)).json()
        expect(body.messages).toHaveLength(50)
        expect(body.messages[0].id).toBe('m0051')
        expect(body.messages[49].id).toBe('m0100')
        expect(body.hasMore).toBe(true)
    })

    it('一路翻到最早：最後一頁 hasMore=false，沒有重複也沒有漏', async () => {
        const seen: string[] = []
        let cursor = cur(301)
        for (let i = 0; i < 10; i++) {
            const body = await (await get(`/api/messages?before=${cursor}&limit=100`)).json()
            seen.unshift(...body.messages.map((m: { id: string }) => m.id))
            if (!body.hasMore) break
            cursor = `${Date.parse(body.messages[0].createdAt)}_${body.messages[0].id}`
        }
        expect(seen).toHaveLength(300)
        expect(new Set(seen).size).toBe(300)
        expect(seen[0]).toBe('m0001')
    })

    it('同一毫秒的訊息用 id 當 tie-breaker，不重複不漏', async () => {
        db.state.rows = []
        for (const id of ['mA', 'mB', 'mC', 'mD']) {
            db.state.rows.push({ id, senderId: A, receiverId: B, body: id, imageMime: null, replyToId: null, isReply: false, ephemeral: false, readAt: null, createdAt: new Date(T0), kind: 'text' })
        }
        const p1 = await (await get(`/api/messages?before=${T0 + 1}_mZ&limit=2`)).json()
        expect(p1.messages.map((m: { id: string }) => m.id)).toEqual(['mC', 'mD'])
        const p2 = await (await get(`/api/messages?before=${T0}_mC&limit=2`)).json()
        expect(p2.messages.map((m: { id: string }) => m.id)).toEqual(['mA', 'mB'])
    })

    it('after：往新的方向翻頁', async () => {
        const body = await (await get(`/api/messages?after=${cur(280)}&limit=50`)).json()
        expect(body.messages.map((m: { id: string }) => m.id)[0]).toBe('m0281')
        expect(body.messages).toHaveLength(20)
        expect(body.hasMore).toBe(false)
    })

    it('around：目標前後各 25 則，標示還有沒有更舊／更新', async () => {
        const body = await (await get(`/api/messages?around=m0150`)).json()
        expect(body.found).toBe(true)
        expect(body.messages).toHaveLength(51)
        expect(body.messages[25].id).toBe('m0150')
        expect(body.hasOlder).toBe(true)
        expect(body.hasNewer).toBe(true)
        const edge = await (await get(`/api/messages?around=m0298`)).json()
        expect(edge.hasNewer).toBe(false)
        expect(edge.messages[edge.messages.length - 1].id).toBe('m0300')
    })

    it('壞游標回 400、不存在的 around 回 found=false', async () => {
        expect((await get(`/api/messages?before=garbage`)).status).toBe(400)
        expect((await get(`/api/messages?around=${encodeURIComponent("x'y")}`)).status).toBe(400)
        const none = await (await get(`/api/messages?around=nope`)).json()
        expect(none.found).toBe(false)
    })

    it('自己的清除點（clearedAt）以前的訊息分頁看不到，around 也找不到', async () => {
        db.state.clears.set(A, new Date(T0 + 100 * 60_000))
        const page = await (await get(`/api/messages?before=${cur(150)}&limit=100`)).json()
        expect(page.messages[0].id).toBe('m0101')
        expect(page.messages).toHaveLength(49)
        expect(page.hasMore).toBe(false)
        expect((await (await get(`/api/messages?around=m0050`)).json()).found).toBe(false)
    })

    it('鎖定中（偽裝）：分頁參數也只拿到空資料與 X-DM-Locked，不查訊息', async () => {
        lock()
        for (const q of [`before=${cur(100)}`, `after=${cur(1)}`, 'around=m0150']) {
            const res = await get(`/api/messages?${q}`)
            expect(res.headers.get('x-dm-locked')).toBe('1')
            expect((await res.json()).messages).toEqual([])
        }
        expect(db.prisma.directMessage.findMany).not.toHaveBeenCalled()
        expect(db.prisma.directMessage.findFirst).not.toHaveBeenCalled()
    })

    it('匿名：404，也不查資料', async () => {
        anon()
        expect((await get(`/api/messages?before=${cur(100)}`)).status).toBe(404)
        expect(db.prisma.directMessage.findMany).not.toHaveBeenCalled()
    })

    it('分頁不會把對方訊息標成已讀', async () => {
        await get(`/api/messages?before=${cur(100)}&visible=1`)
        expect(db.prisma.directMessage.updateMany).not.toHaveBeenCalled()
    })
})

describe('搜尋 API', () => {
    beforeEach(() => {
        db.state.rows = []
        db.state.clears = new Map()
        vi.clearAllMocks()
        for (let n = 1; n <= 120; n++) seed(n)
        open()
    })

    it('不分大小寫比對、新到舊、每頁最多 50 並給下一頁游標', async () => {
        seed(500, { body: 'Leg Day 紀錄' })
        const hit = await (await search('/api/messages/search?q=leg%20day')).json()
        expect(hit.results.map((r: { id: string }) => r.id)).toEqual(['m0500'])

        const p1 = await (await search('/api/messages/search?q=練腿')).json()
        expect(p1.results).toHaveLength(50)
        expect(p1.results[0].id).toBe('m0120')
        expect(p1.hasMore).toBe(true)
        const p2 = await (await search(`/api/messages/search?q=練腿&before=${p1.next}`)).json()
        expect(p2.results[0].id).toBe('m0070')
        const p3 = await (await search(`/api/messages/search?q=練腿&before=${p2.next}`)).json()
        expect(p3.results).toHaveLength(20)
        expect(p3.hasMore).toBe(false)
    })

    it('結果帶時間與命中片段，不含圖片資料', async () => {
        const body = await (await search('/api/messages/search?q=第 7 則')).json()
        expect(body.results[0]).toMatchObject({ id: 'm0007', mine: false })
        expect(body.results[0].snippet).toContain('第 7 則')
        expect(Date.parse(body.results[0].createdAt)).toBe(T0 + 7 * 60_000)
    })

    it('排除限時（閱後即焚）、通話紀錄、貼圖訊息', async () => {
        seed(600, { body: '焚燒關鍵字甲', ephemeral: true })
        seed(601, { body: '焚燒關鍵字乙', kind: 'call' })
        seed(602, { body: '焚燒關鍵字丙', kind: 'sticker' })
        seed(603, { body: '焚燒關鍵字丁' })
        const body = await (await search('/api/messages/search?q=焚燒關鍵字')).json()
        expect(body.results.map((r: { id: string }) => r.id)).toEqual(['m0603'])
    })

    it('貼圖 token 不算文字：搜 s: 不會撈到只有 token 的訊息', async () => {
        seed(700, { body: '[[s:abc123]]' })
        const body = await (await search('/api/messages/search?q=abc123')).json()
        expect(body.results).toEqual([])
    })

    it('自己的清除點之前的訊息搜不到', async () => {
        db.state.clears.set(A, new Date(T0 + 100 * 60_000))
        const body = await (await search('/api/messages/search?q=練腿&before=' + cur(500))).json()
        expect(body.results.map((r: { id: string }) => r.id)[body.results.length - 1]).toBe('m0101')
        expect(body.results).toHaveLength(20)
    })

    it('空查詢、過長查詢：空結果，不查資料庫', async () => {
        for (const q of ['', '%20%20', 'x'.repeat(101)]) {
            const body = await (await search(`/api/messages/search?q=${q}`)).json()
            expect(body.results).toEqual([])
        }
        expect(db.prisma.directMessage.findMany).not.toHaveBeenCalled()
    })

    it('鎖定中（偽裝）：空結果 + X-DM-Locked，不查資料', async () => {
        lock()
        const res = await search('/api/messages/search?q=練腿')
        expect(res.headers.get('x-dm-locked')).toBe('1')
        expect((await res.json()).results).toEqual([])
        expect(db.prisma.directMessage.findMany).not.toHaveBeenCalled()
    })

    it('匿名：404', async () => {
        anon()
        expect((await search('/api/messages/search?q=練腿')).status).toBe(404)
        expect(db.prisma.directMessage.findMany).not.toHaveBeenCalled()
    })

    it('壞游標回 400', async () => {
        expect((await search('/api/messages/search?q=練腿&before=zzz')).status).toBe(400)
    })
})
