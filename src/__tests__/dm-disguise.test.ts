import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

interface DisguiseRow { userId: string; codeHash: string }
interface TokenRow { id: string; userId: string; kind: string; tokenHash: string; expiresAt: Date }
type Where = { tokenHash?: string; userId?: string; kind?: string; expiresAt?: { gt?: Date; lte?: Date } }

const h = vi.hoisted(() => {
    const state = { disguise: new Map<string, DisguiseRow>(), tokens: [] as TokenRow[], cookie: undefined as string | undefined, seq: 0, limits: new Map<string, number>() }
    const match = (t: TokenRow, w: Where) =>
        (w.tokenHash === undefined || t.tokenHash === w.tokenHash) &&
        (w.userId === undefined || t.userId === w.userId) &&
        (w.kind === undefined || t.kind === w.kind) &&
        (w.expiresAt?.gt === undefined || t.expiresAt.getTime() > w.expiresAt.gt.getTime()) &&
        (w.expiresAt?.lte === undefined || t.expiresAt.getTime() <= w.expiresAt.lte.getTime())
    const prisma = {
        dmDisguise: {
            findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => state.disguise.get(where.userId) ?? null),
            upsert: vi.fn(async ({ where, create, update }: { where: { userId: string }; create: Partial<DisguiseRow>; update: Partial<DisguiseRow> }) => {
                const cur = state.disguise.get(where.userId)
                const next = { ...(cur ?? {}), ...(cur ? update : create), userId: where.userId } as DisguiseRow
                state.disguise.set(where.userId, next)
                return next
            }),
            deleteMany: vi.fn(async ({ where }: { where: { userId: string } }) => ({ count: state.disguise.delete(where.userId) ? 1 : 0 })),
        },
        dmDisguiseToken: {
            create: vi.fn(async ({ data }: { data: Omit<TokenRow, 'id'> }) => {
                const r = { id: `t${++state.seq}`, ...data }
                state.tokens.push(r)
                return r
            }),
            findUnique: vi.fn(async ({ where }: { where: { tokenHash: string } }) => state.tokens.find(t => t.tokenHash === where.tokenHash) ?? null),
            findFirst: vi.fn(async ({ where }: { where: Where }) => state.tokens.find(t => match(t, where)) ?? null),
            update: vi.fn(async ({ where, data }: { where: { tokenHash: string }; data: { expiresAt: Date } }) => {
                const t = state.tokens.find(x => x.tokenHash === where.tokenHash)!
                t.expiresAt = data.expiresAt
                return t
            }),
            deleteMany: vi.fn(async ({ where }: { where: Where }) => {
                const before = state.tokens.length
                state.tokens = state.tokens.filter(t => !match(t, where))
                return { count: before - state.tokens.length }
            }),
        },
        directMessage: {
            deleteMany: vi.fn(async () => ({ count: 0 })),
            updateMany: vi.fn(async () => ({ count: 0 })),
            findMany: vi.fn(async () => []),
            findFirst: vi.fn(async () => null),
            create: vi.fn(),
        },
        dmClear: { findUnique: vi.fn(async () => null), upsert: vi.fn() },
        userProfile: { findUnique: vi.fn(async () => ({ dmNotify: true, displayName: '小明' })) },
        user: { findUnique: vi.fn(async () => ({ name: '小明', profile: { displayName: '小明' } })) },
        $transaction: vi.fn(),
    }
    return { state, prisma, getCurrentUser: vi.fn(), sendPushToMany: vi.fn(), canNotify: vi.fn(async () => true) }
})

vi.mock('@/lib/prisma', () => ({ default: h.prisma }))
vi.mock('@/lib/auth', () => ({ getCurrentUser: h.getCurrentUser }))
vi.mock('@/lib/push-scheduler', () => ({ sendPushToMany: h.sendPushToMany }))
vi.mock('@/lib/social-privacy', () => ({ canNotify: h.canNotify }))
vi.mock('next/headers', () => ({
    cookies: async () => ({ get: (name: string) => (name === 'dm_unlock' && h.state.cookie ? { name, value: h.state.cookie } : undefined) }),
}))
// Counts per namespace and key, like the real fixed-window limiter; h.state.limits.clear() = the window rolled over.
vi.mock('@/lib/rate-limiter', () => ({
    createRateLimiter: (o: { namespace?: string; maxAttempts: number }) => {
        const k = (key: string) => `${o.namespace}:${key}`
        return {
            isBlocked: async (key: string) => (h.state.limits.get(k(key)) ?? 0) >= o.maxAttempts,
            record: async (key: string) => { h.state.limits.set(k(key), (h.state.limits.get(k(key)) ?? 0) + 1) },
            reset: async (key: string) => { h.state.limits.delete(k(key)) },
            remainingSeconds: async () => 0,
        }
    },
}))

import { NextRequest } from 'next/server'
import * as dis from '../lib/dm-disguise'
import { notifyDmRecipient } from '../lib/dm-notify'
import { CallHub } from '../lib/call-hub'
import { shouldIdleLock, DM_IDLE_LOCK_MS } from '../lib/dm-lock-events'
import { displayValue, parseRef } from '../lib/disguise-sheet'
import { SHEET_TEMPLATE_COUNT, buildSheet, nextSheet, pickTemplateIndex } from '../lib/sheet-templates'
import { existsSync } from 'node:fs'
import path from 'node:path'
import * as messagesRoute from '../app/api/messages/route'
import * as imageRoute from '../app/api/messages/[id]/image/route'
import * as settingsRoute from '../app/api/messages/settings/route'
import * as iceRoute from '../app/api/messages/call/ice/route'
import * as eventsRoute from '../app/api/messages/call/events/route'
import * as probeRoute from '../app/api/messages/disguise/probe/route'
import * as lockRoute from '../app/api/messages/disguise/lock/route'
import * as heartbeatRoute from '../app/api/messages/disguise/heartbeat/route'
import * as settingsDisguiseRoute from '../app/api/messages/disguise/route'

const ME = '測試甲-id-aaaa'
const PEER = '測試乙-id-bbbb'
const CODE = '通關密語'
const t0 = new Date(Date.UTC(2026, 11, 12, 10, 0, 0))
const plus = (ms: number) => new Date(t0.getTime() + ms)

async function setup(userId = ME) {
    const res = await dis.saveDisguise(userId, { code: CODE })
    expect(res).toEqual({ ok: true })
}

function jsonReq(path: string, body: unknown, method = 'POST') {
    return new NextRequest(`http://localhost${path}`, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
}

/** The phrase through the probe route: it unlocks directly. Returns the unlock token cookie value. */
async function unlockViaRoutes(): Promise<string> {
    const res = await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: CODE }))
    expect((await res.json()).u).toBe(true)
    const cookie = res.cookies.get('dm_unlock')
    expect(cookie?.value).toBeTruthy()
    return cookie!.value
}

const OLD_ENV = process.env.DM_ALLOWED_USER_IDS
const OLD_COOKIE_SECURE = process.env.COOKIE_SECURE
beforeEach(() => {
    process.env.DM_ALLOWED_USER_IDS = `${ME},${PEER}`
    process.env.COOKIE_SECURE = 'true'
    h.state.disguise.clear()
    h.state.tokens = []
    h.state.cookie = undefined
    h.state.limits.clear()
    h.getCurrentUser.mockReset()
    h.getCurrentUser.mockResolvedValue({ id: ME, email: 'a@example.test', name: '測試甲' })
    h.sendPushToMany.mockReset()
    h.canNotify.mockResolvedValue(true)
    h.prisma.directMessage.findMany.mockClear()
    h.prisma.directMessage.create.mockClear()
    h.prisma.directMessage.updateMany.mockClear()
    h.prisma.directMessage.deleteMany.mockClear()
    h.prisma.directMessage.findFirst.mockClear()
    h.prisma.dmClear.upsert.mockClear()
    h.prisma.dmDisguiseToken.findUnique.mockClear()
    h.prisma.userProfile.findUnique.mockClear()
    h.prisma.userProfile.findUnique.mockImplementation(async () => ({ dmNotify: true, displayName: '小明' }))
})
afterEach(() => {
    if (OLD_ENV === undefined) delete process.env.DM_ALLOWED_USER_IDS
    else process.env.DM_ALLOWED_USER_IDS = OLD_ENV
    if (OLD_COOKIE_SECURE === undefined) delete process.env.COOKIE_SECURE
    else process.env.COOKIE_SECURE = OLD_COOKIE_SECURE
})

describe('暗號雜湊', () => {
    it('scrypt 加鹽：同一個值雜湊兩次不同，驗證只對得上原值，且不含明文', async () => {
        const a = await dis.hashSecret(CODE)
        const b = await dis.hashSecret(CODE)
        expect(a).not.toBe(b)
        expect(a.startsWith('scrypt1$')).toBe(true)
        expect(a).not.toContain(CODE)
        expect(await dis.verifySecret(CODE, a)).toBe(true)
        expect(await dis.verifySecret('別的暗號', a)).toBe(false)
    })

    it('沒有儲存值或格式壞掉一律驗證失敗，不丟錯', async () => {
        expect(await dis.verifySecret(CODE, null)).toBe(false)
        expect(await dis.verifySecret(CODE, 'garbage')).toBe(false)
        expect(await dis.verifySecret(CODE, 'scrypt1$zz$zz')).toBe(false)
    })

    it('設定時只存雜湊，DB 裡看不到暗號明文；整列只剩 userId 與 codeHash（沒有 PIN 相關欄位）', async () => {
        await setup()
        const row = h.state.disguise.get(ME)!
        expect(JSON.stringify(row)).not.toContain(CODE)
        expect(Object.keys(row).sort()).toEqual(['codeHash', 'userId'])
    })

    it('輸入檢查：暗號 1 到 32 字，前後空白會去掉', async () => {
        expect(await dis.saveDisguise(ME, { code: '   ' })).toEqual({ ok: false, error: 'bad-input' })
        expect(await dis.saveDisguise(ME, { code: '字'.repeat(33) })).toEqual({ ok: false, error: 'bad-input' })
        expect(await dis.saveDisguise(ME, { code: 42 })).toEqual({ ok: false, error: 'bad-input' })
        expect(await dis.saveDisguise(ME, { code: '字'.repeat(32) })).toEqual({ ok: true })
    })

    it('已解鎖就能變更或關閉，不再要任何第二道密碼', async () => {
        await setup()
        expect(await dis.saveDisguise(ME, { code: '新暗號' })).toEqual({ ok: true })
        expect(await dis.probeCode(ME, CODE, t0)).toBeNull()
        expect(await dis.probeCode(ME, '新暗號', t0)).toBeTruthy()
        expect(await dis.removeDisguise(ME)).toEqual({ ok: true })
        expect(h.state.disguise.has(ME)).toBe(false)
    })

    it('設定完成立刻上鎖：所有已發出的解鎖 token 作廢', async () => {
        await setup()
        const token = await dis.probeCode(ME, CODE, t0)
        expect(await dis.hasValidUnlock(ME, token, t0)).toBe(true)
        await dis.saveDisguise(ME, { code: CODE })
        expect(await dis.hasValidUnlock(ME, token, t0)).toBe(false)
    })
})

describe('probe：暗號命中就直接解鎖', () => {
    it('命中直接發出解鎖 token（不是 challenge）；前後空白會被 trim；大小寫敏感', async () => {
        await setup()
        const token = await dis.probeCode(ME, `  ${CODE}  `, t0)
        expect(token).toBeTruthy()
        expect(await dis.hasValidUnlock(ME, token, t0)).toBe(true)
        expect(h.state.tokens.every(t => t.kind === 'session')).toBe(true)
        await dis.saveDisguise(ME, { code: 'AbC' })
        expect(await dis.probeCode(ME, 'AbC', t0)).toBeTruthy()
        expect(await dis.probeCode(ME, 'abc', t0)).toBeNull()
    })

    it('token 只存 sha256，不存明文', async () => {
        await setup()
        const token = (await dis.probeCode(ME, CODE, t0))!
        expect(h.state.tokens.some(t => t.tokenHash === token || t.tokenHash.includes(token))).toBe(false)
        expect(h.state.tokens.every(t => /^[0-9a-f]{64}$/.test(t.tokenHash))).toBe(true)
    })

    it('未命中、空字串、過長、沒設定偽裝，全都回 null', async () => {
        expect(await dis.probeCode(ME, CODE, t0)).toBeNull()
        await setup()
        expect(await dis.probeCode(ME, '你好', t0)).toBeNull()
        expect(await dis.probeCode(ME, '   ', t0)).toBeNull()
        expect(await dis.probeCode(ME, CODE.repeat(20), t0)).toBeNull()
        expect(await dis.probeCode(ME, 123, t0)).toBeNull()
        expect(h.state.tokens).toHaveLength(0)
    })

    it('HTTP：命中與未命中回同樣形狀 { ok, u }，回應不帶暗號或雜湊', async () => {
        await setup()
        const hitRes = await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: CODE }))
        const missRes = await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: '早安' }))
        const hit = await hitRes.json()
        const miss = await missRes.json()
        expect(Object.keys(hit).sort()).toEqual(Object.keys(miss).sort())
        expect(hit).toEqual({ ok: true, u: true })
        expect(miss).toEqual({ ok: true, u: false })
        const body = JSON.stringify(hit) + JSON.stringify(miss)
        expect(body).not.toContain(CODE)
        expect(body).not.toContain('scrypt1')
        expect(missRes.cookies.get('dm_unlock')).toBeUndefined()
    })

    it('HTTP：解鎖 cookie 是 httpOnly、SameSite=Strict、Secure', async () => {
        await setup()
        const res = await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: CODE }))
        const raw = res.headers.get('set-cookie') ?? ''
        expect(raw).toMatch(/dm_unlock=/)
        expect(raw).toMatch(/HttpOnly/i)
        expect(raw).toMatch(/SameSite=strict/i)
        expect(raw).toMatch(/Secure/i)
    })

    it('HTTP：命中的暗號不會被當成訊息寫進 DM，也不碰訊息表', async () => {
        await setup()
        const res = await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: CODE }))
        expect((await res.json()).u).toBe(true)
        expect(h.prisma.directMessage.create).not.toHaveBeenCalled()
        expect(h.prisma.directMessage.updateMany).not.toHaveBeenCalled()
        expect(h.prisma.directMessage.findMany).not.toHaveBeenCalled()
    })

    it('HTTP：非白名單 404；壞 body 與非字串當未命中', async () => {
        h.getCurrentUser.mockResolvedValue({ id: '路人丙-id-cccc', email: 'c@example.test', name: '丙' })
        expect((await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: CODE }))).status).toBe(404)
        h.getCurrentUser.mockResolvedValue({ id: ME, email: 'a@example.test', name: '甲' })
        await setup()
        const bad = await probeRoute.POST(new NextRequest('http://localhost/api/messages/disguise/probe', { method: 'POST', body: 'not json' }))
        expect((await bad.json()).u).toBe(false)
        const num = await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: 5 }))
        expect((await num.json()).u).toBe(false)
    })
})

describe('probe 限流：只會讓暗號暫時不生效，不會把人鎖死', () => {
    const probe = (text: string) => probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text }))

    it('正常打字（29 次一般訊息）之後，暗號仍然有效', async () => {
        await setup()
        for (let i = 0; i < dis.PROBE_MAX_PER_WINDOW - 1; i++) expect((await (await probe(`你好 ${i}`)).json()).u).toBe(false)
        expect((await (await probe(CODE)).json()).u).toBe(true)
    })

    it('超過上限：連對的暗號也當作未命中，回應跟一般未命中一模一樣', async () => {
        await setup()
        for (let i = 0; i < dis.PROBE_MAX_PER_WINDOW; i++) await probe(`亂打 ${i}`)
        const res = await probe(CODE)
        expect(await res.json()).toEqual({ ok: true, u: false })
        expect(res.cookies.get('dm_unlock')).toBeUndefined()
        expect(h.state.tokens).toHaveLength(0)
    })

    it('時間窗過去就自動恢復，不留任何永久鎖定：偽裝列沒有計數欄位，清掉計數後暗號立刻能用', async () => {
        await setup()
        for (let i = 0; i < dis.PROBE_MAX_PER_WINDOW + 5; i++) await probe(`亂打 ${i}`)
        expect((await (await probe(CODE)).json()).u).toBe(false)
        expect(Object.keys(h.state.disguise.get(ME)!).sort()).toEqual(['codeHash', 'userId'])
        h.state.limits.clear() // the 10 minute window rolled over
        expect((await (await probe(CODE)).json()).u).toBe(true)
    })

    it('限流是各使用者各算各的', async () => {
        await setup()
        await setup(PEER)
        for (let i = 0; i < dis.PROBE_MAX_PER_WINDOW; i++) await probe(`亂打 ${i}`)
        h.getCurrentUser.mockResolvedValue({ id: PEER, email: 'b@example.test', name: '乙' })
        expect((await (await probe(CODE)).json()).u).toBe(true)
    })
})

describe('PIN 已移除', () => {
    it('unlock 路由檔不存在（Next 對不存在的路由回 404），PIN 輸入元件也不在了', () => {
        const root = process.cwd()
        expect(existsSync(path.join(root, 'src/app/api/messages/disguise/unlock/route.ts'))).toBe(false)
        expect(existsSync(path.join(root, 'src/app/(app)/messages/PinOverlay.tsx'))).toBe(false)
    })

    it('Prisma schema 的 DmDisguise 沒有 PIN、錯誤次數、鎖定欄位', async () => {
        const { readFileSync } = await import('node:fs')
        const schema = readFileSync(path.join(process.cwd(), 'prisma/schema.prisma'), 'utf8')
        const model = schema.slice(schema.indexOf('model DmDisguise {'), schema.indexOf('}', schema.indexOf('model DmDisguise {')))
        expect(model).toContain('codeHash')
        expect(model).not.toMatch(/pinHash|failCount|lockedUntil/)
    })

    it('migration 只動 PIN 相關欄位，不碰 codeHash', async () => {
        const { readFileSync } = await import('node:fs')
        const sql = readFileSync(path.join(process.cwd(), 'prisma/migrations/20261213100000_dm_disguise_no_pin/migration.sql'), 'utf8')
        const live = sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
        expect(live).toMatch(/DROP COLUMN "pinHash"/)
        expect(live).not.toMatch(/codeHash/)
    })
})

describe('token 效期與上鎖', () => {
    it('10 分鐘過期；heartbeat 會延長；撤銷後失效', async () => {
        await setup()
        const token = (await dis.probeCode(ME, CODE, t0))!
        expect(await dis.hasValidUnlock(ME, token, plus(dis.UNLOCK_TTL_MS - 1000))).toBe(true)
        expect(await dis.hasValidUnlock(ME, token, plus(dis.UNLOCK_TTL_MS + 1000))).toBe(false)
        expect(await dis.extendUnlock(ME, token, plus(9 * 60 * 1000))).toBe(true)
        expect(await dis.hasValidUnlock(ME, token, plus(15 * 60 * 1000))).toBe(true)
        expect(await dis.extendUnlock(ME, token, plus(40 * 60 * 1000))).toBe(false)
        await dis.revokeToken(ME, token)
        expect(await dis.hasValidUnlock(ME, token, plus(15 * 60 * 1000))).toBe(false)
    })

    it('別人的 token 不能用在我身上', async () => {
        await setup(ME)
        await setup(PEER)
        const token = (await dis.probeCode(PEER, CODE, t0))!
        expect(await dis.hasValidUnlock(ME, token, t0)).toBe(false)
    })

    it('HTTP：lock 會撤銷這台的 token 並清 cookie；之後 heartbeat 回 unlocked=false', async () => {
        await setup()
        h.state.cookie = await unlockViaRoutes()
        const heartbeat = await (await heartbeatRoute.POST()).json()
        expect(heartbeat.unlocked).toBe(true)
        const res = await lockRoute.POST()
        expect(res.headers.get('set-cookie')).toMatch(/dm_unlock=;/)
        const after = await (await heartbeatRoute.POST()).json()
        expect(after.unlocked).toBe(false)
    })

    it('HTTP：沒有偽裝設定的人 heartbeat 永遠 unlocked', async () => {
        expect((await (await heartbeatRoute.POST()).json()).unlocked).toBe(true)
    })

    it('拿資料庫裡的 hash 當 cookie 值沒有用（只認原始 token）', async () => {
        await setup()
        await dis.probeCode(ME, CODE, t0)
        const stored = h.state.tokens.find(t => t.kind === 'session')!.tokenHash
        expect(await dis.hasValidUnlock(ME, stored, t0)).toBe(false)
    })
})

describe('鎖住時所有私訊 API 都不回真資料', () => {
    beforeEach(async () => {
        await setup()
    })

    it('列表／輪詢：回跟空對話一樣的形狀，不查訊息、不標已讀，並帶 X-DM-Locked', async () => {
        const res = await messagesRoute.GET(new NextRequest('http://localhost/api/messages?visible=1&since=0'))
        expect(res.status).toBe(200)
        const body = await res.json()
        expect(body.messages).toEqual([])
        expect(body.live).toEqual([])
        expect(typeof body.now).toBe('number')
        expect(Object.keys(body).sort()).toEqual(['live', 'messages', 'now'])
        expect(res.headers.get('x-dm-locked')).toBe('1')
        expect(h.prisma.directMessage.findMany).not.toHaveBeenCalled()
        expect(h.prisma.directMessage.updateMany).not.toHaveBeenCalled()
        expect(h.prisma.directMessage.deleteMany).not.toHaveBeenCalled()
    })

    it('送出：404，不寫入 DM 表', async () => {
        const res = await messagesRoute.POST(jsonReq('/api/messages', { body: '你好' }))
        expect(res.status).toBe(404)
        expect(h.prisma.directMessage.create).not.toHaveBeenCalled()
    })

    it('焚燒：404，不動資料', async () => {
        const res = await messagesRoute.DELETE()
        expect(res.status).toBe(404)
        expect(h.prisma.dmClear.upsert).not.toHaveBeenCalled()
    })

    it('圖片：404，不查詢', async () => {
        const res = await imageRoute.GET(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id: 'abc' }) })
        expect(res.status).toBe(404)
        expect(h.prisma.directMessage.findFirst).not.toHaveBeenCalled()
    })

    it('通知設定：讀回固定值、不寫入', async () => {
        const get = await settingsRoute.GET()
        expect(await get.json()).toEqual({ dmNotify: true })
        expect(h.prisma.userProfile.findUnique).not.toHaveBeenCalled()
        const put = await settingsRoute.PUT(jsonReq('/api/messages/settings', { dmNotify: false }, 'PUT'))
        expect(put.status).toBe(404)
    })

    it('TURN 憑證：沒有通話時 404', async () => {
        expect((await iceRoute.GET()).status).toBe(404)
    })

    it('通話事件輪詢：回空，也不回報在線', async () => {
        const res = await eventsRoute.GET(new NextRequest('http://localhost/api/messages/call/events?poll=1&since=5'))
        expect(await res.json()).toEqual({ events: [], lastSeq: 5 })
    })

    it('偽裝設定 API 在鎖住時 404，不能用來改暗號', async () => {
        const res = await settingsDisguiseRoute.PUT(jsonReq('/api/messages/disguise', { code: '新' }, 'PUT'))
        expect(res.status).toBe(404)
        expect(await dis.probeCode(ME, CODE, t0)).toBeTruthy()
        const del = await settingsDisguiseRoute.DELETE()
        expect(del.status).toBe(404)
        expect(h.state.disguise.has(ME)).toBe(true)
    })

    it('解鎖之後同一批 API 回真資料；token 一過期又回空', async () => {
        h.state.cookie = await unlockViaRoutes()
        const open = await messagesRoute.GET(new NextRequest('http://localhost/api/messages'))
        expect(open.headers.get('x-dm-locked')).toBeNull()
        expect(h.prisma.directMessage.findMany).toHaveBeenCalled()
        for (const t of h.state.tokens) t.expiresAt = new Date(Date.now() - 1000)
        h.prisma.directMessage.findMany.mockClear()
        const closed = await messagesRoute.GET(new NextRequest('http://localhost/api/messages'))
        expect(closed.headers.get('x-dm-locked')).toBe('1')
        expect(h.prisma.directMessage.findMany).not.toHaveBeenCalled()
    })

    it('解鎖後可以變更設定，結果是所有裝置上鎖', async () => {
        h.state.cookie = await unlockViaRoutes()
        const bad = await settingsDisguiseRoute.PUT(jsonReq('/api/messages/disguise', { code: '   ' }, 'PUT'))
        expect(bad.status).toBe(400)
        const ok = await settingsDisguiseRoute.PUT(jsonReq('/api/messages/disguise', { code: '新暗號' }, 'PUT'))
        expect(ok.status).toBe(200)
        const after = await messagesRoute.GET(new NextRequest('http://localhost/api/messages'))
        expect(after.headers.get('x-dm-locked')).toBe('1')
    })
})

describe('未設定偽裝的人：行為不變', () => {
    it('列表照常查詢、沒有 X-DM-Locked，也不去讀 unlock token 表', async () => {
        const res = await messagesRoute.GET(new NextRequest('http://localhost/api/messages'))
        expect(res.headers.get('x-dm-locked')).toBeNull()
        expect(h.prisma.directMessage.findMany).toHaveBeenCalled()
        expect(h.prisma.dmDisguiseToken.findUnique).not.toHaveBeenCalled()
    })

    it('第一次設定只要暗號', async () => {
        const res = await settingsDisguiseRoute.PUT(jsonReq('/api/messages/disguise', { code: CODE }, 'PUT'))
        expect(res.status).toBe(200)
        expect(h.state.disguise.has(ME)).toBe(true)
    })

    it('通知設定照常讀 profile', async () => {
        await settingsRoute.GET()
        expect(h.prisma.userProfile.findUnique).toHaveBeenCalled()
    })
})

describe('推播中性文字', () => {
    it('已設定偽裝的收件人：標題「通知」、內容「你有一則新通知」，不帶名字與訊息', async () => {
        await setup(PEER)
        await notifyDmRecipient(PEER, ME, '測試甲')
        expect(h.sendPushToMany).toHaveBeenCalledTimes(1)
        const [ids, title, body, tag] = h.sendPushToMany.mock.calls[0]
        expect(ids).toEqual([PEER])
        expect(title).toBe('通知')
        expect(body).toBe('你有一則新通知')
        expect(tag).toBe('dm')
        expect(JSON.stringify(h.sendPushToMany.mock.calls[0])).not.toContain('小明')
        expect(JSON.stringify(h.sendPushToMany.mock.calls[0])).not.toContain('測試甲')
    })

    it('未設定偽裝的收件人：維持現行「新訊息」加名字', async () => {
        await notifyDmRecipient(PEER, ME, '測試甲')
        const [, title, body] = h.sendPushToMany.mock.calls[0]
        expect(title).toBe('新訊息')
        expect(body).toContain('小明')
    })

    it('偽裝收件人關掉私訊通知時仍然不發', async () => {
        await setup(PEER)
        h.prisma.userProfile.findUnique.mockImplementation(async () => ({ dmNotify: false, displayName: '小明' }))
        expect(await notifyDmRecipient(PEER, ME, '測試甲')).toBe(false)
        expect(h.sendPushToMany).not.toHaveBeenCalled()
    })
})

describe('來電：偽裝且鎖住時不響鈴', () => {
    const offer = { type: 'offer' as const, callType: 'audio' as const, sdp: { type: 'offer' as const, sdp: 'v=0' } }

    function hubWith() {
        const invited: string[] = []
        const ended: Array<{ result: string; callerId: string; calleeId: string }> = []
        const hub = new CallHub({
            ringTimeoutMs: 30_000,
            idGen: () => 'call-1',
            onInvite: c => invited.push(c.id),
            onEnded: e => ended.push({ result: e.result, callerId: e.call.callerId, calleeId: e.call.calleeId }),
        })
        return { hub, invited, ended }
    }

    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    it('被叫方一個事件都收不到、不觸發來電推播；撥打方 30 秒後看到「未接」並留下紀錄', () => {
        const { hub, invited, ended } = hubWith()
        const res = hub.handle(ME, PEER, offer, { silentCallee: true })
        expect(res.status).toBe(200)
        expect(res.body.callId).toBe('call-1')
        expect(invited).toEqual([])
        expect(hub.replay(PEER, null)).toEqual([])
        expect(hub.isParticipant(PEER)).toBe(false)
        expect(hub.isParticipant(ME)).toBe(true)
        vi.advanceTimersByTime(30_001)
        expect(ended).toEqual([{ result: 'missed', callerId: ME, calleeId: PEER }])
        expect(hub.replay(PEER, null)).toEqual([])
        const callerEvents = hub.replay(ME, 0)
        expect(callerEvents.map(e => e.type)).toEqual(['ended'])
        expect(callerEvents[0].data).toMatchObject({ result: 'missed' })
    })

    it('被叫方就算猜到 callId 也不能接聽', () => {
        const { hub } = hubWith()
        hub.handle(ME, PEER, offer, { silentCallee: true })
        expect(hub.handle(PEER, ME, { type: 'accept', callId: 'call-1' }).status).toBe(409)
        expect(hub.getCall()?.phase).toBe('ringing')
    })

    it('撥打方中途取消：被叫方一樣什麼都沒收到', () => {
        const { hub, ended } = hubWith()
        hub.handle(ME, PEER, offer, { silentCallee: true })
        hub.handle(ME, PEER, { type: 'cancel', callId: 'call-1' })
        expect(ended[0].result).toBe('cancelled')
        expect(hub.replay(PEER, null)).toEqual([])
    })

    it('收件人已解鎖：照常響鈴與推播', () => {
        const { hub, invited } = hubWith()
        hub.handle(ME, PEER, offer, { silentCallee: false })
        expect(invited).toEqual(['call-1'])
        expect(hub.replay(PEER, null).map(e => e.type)).toEqual(['offer'])
        expect(hub.isParticipant(PEER)).toBe(true)
    })
})

describe('自動上鎖規則', () => {
    it('閒置滿 3 分鐘上鎖，未滿不鎖', () => {
        expect(shouldIdleLock(DM_IDLE_LOCK_MS - 1, 0, 'idle')).toBe(false)
        expect(shouldIdleLock(DM_IDLE_LOCK_MS, 0, 'idle')).toBe(true)
        expect(shouldIdleLock(DM_IDLE_LOCK_MS, 0, undefined)).toBe(true)
    })

    it('通話中不因閒置上鎖；通話結束後恢復', () => {
        for (const phase of ['calling', 'ringing', 'connecting', 'in-call']) {
            expect(shouldIdleLock(DM_IDLE_LOCK_MS * 5, 0, phase)).toBe(false)
        }
        expect(shouldIdleLock(DM_IDLE_LOCK_MS * 5, 0, 'ended')).toBe(true)
    })
})

describe('偽裝試算表', () => {
    it('加總公式與相加公式會算，格式錯誤顯示錯誤值而不是丟例外', () => {
        const cells: Record<string, string> = { B4: '12000', B5: '1850', B6: '9600' }
        const get = (k: string) => cells[k] ?? ''
        expect(displayValue('=SUM(B4:B6)', get)).toBe(String(12000 + 1850 + 9600))
        expect(displayValue('=B4+B5-100', get)).toBe(String(12000 + 1850 - 100))
        expect(displayValue('=NOPE(1)', get)).toBe('#NAME?')
        expect(() => displayValue('=A1', () => '=A1')).not.toThrow()
        expect(displayValue('一般文字', get)).toBe('一般文字')
    })

    it('儲存格參照只接受 A 到 L、1 到 40 列', () => {
        expect(parseRef('B3')).toEqual({ col: 1, row: 2 })
        expect(parseRef('M3')).toBeNull()
        expect(parseRef('A41')).toBeNull()
    })
})

/** Deterministic random source for the template tests. */
function seeded(seed: number) {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = a
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

describe('輪換的假試算表', () => {
    const now = new Date(2026, 11, 12, 21, 30)

    it('至少 8 種模板，檔名與分頁名稱各不相同', () => {
        expect(SHEET_TEMPLATE_COUNT).toBeGreaterThanOrEqual(8)
        const titles = new Set<string>()
        const tabSets = new Set<string>()
        for (let i = 0; i < SHEET_TEMPLATE_COUNT; i++) {
            const sheet = buildSheet(i, seeded(i + 1), now)
            titles.add(sheet.title)
            tabSets.add(sheet.tabs.join('|'))
            expect(sheet.tabs.length).toBeGreaterThanOrEqual(2)
        }
        expect(titles.size).toBe(SHEET_TEMPLATE_COUNT)
        expect(tabSets.size).toBe(SHEET_TEMPLATE_COUNT)
    })

    it('連續上鎖不會抽到同一種：任何前一種、任何隨機值都不重複，且每一種都有機會被抽到', () => {
        const rand = seeded(7)
        let prev: number | null = null
        const seen = new Set<number>()
        for (let i = 0; i < 400; i++) {
            const next = pickTemplateIndex(prev, rand)
            expect(next).toBeGreaterThanOrEqual(0)
            expect(next).toBeLessThan(SHEET_TEMPLATE_COUNT)
            expect(next).not.toBe(prev)
            seen.add(next)
            prev = next
        }
        expect(seen.size).toBe(SHEET_TEMPLATE_COUNT)
        for (let p = 0; p < SHEET_TEMPLATE_COUNT; p++) {
            for (const r of [0, 0.0001, 0.5, 0.9999]) expect(pickTemplateIndex(p, () => r)).not.toBe(p)
        }
    })

    it('nextSheet 記得上一次：連抽 50 次都不連續重複，即使隨機源每次都回同一個數', () => {
        let last = -1
        for (let i = 0; i < 50; i++) {
            const sheet = nextSheet(() => 0.3, now)
            expect(sheet.templateIndex).not.toBe(last)
            last = sheet.templateIndex
        }
    })

    it('每個模板、多組隨機數：合計公式的結果等於上面數字的總和', () => {
        for (let i = 0; i < SHEET_TEMPLATE_COUNT; i++) {
            for (let seed = 1; seed <= 25; seed++) {
                const { cells } = buildSheet(i, seeded(seed * 31 + i), now)
                const get = (k: string) => cells[k] ?? ''
                let formulas = 0
                for (const [key, raw] of Object.entries(cells)) {
                    expect(key).toMatch(/^[A-L]\d+$/)
                    if (!raw.startsWith('=')) continue
                    formulas++
                    const m = /^=SUM\(([A-L])(\d+):([A-L])(\d+)\)$/.exec(raw)
                    expect(m).not.toBeNull()
                    expect(m![1]).toBe(m![3])
                    let expected = 0
                    for (let r = Number(m![2]); r <= Number(m![4]); r++) {
                        const v = Number(cells[`${m![1]}${r}`])
                        expect(Number.isFinite(v)).toBe(true)
                        expected += v
                    }
                    expect(Number(displayValue(raw, get))).toBeCloseTo(expected, 2)
                }
                expect(formulas).toBeGreaterThan(0)
            }
        }
    })

    it('日期欄都在今天前後 30 天內，格式為 月/日', () => {
        let dates = 0
        for (let i = 0; i < SHEET_TEMPLATE_COUNT; i++) {
            for (let seed = 1; seed <= 25; seed++) {
                const { cells } = buildSheet(i, seeded(seed * 17 + i), now)
                for (const v of Object.values(cells)) {
                    const m = /^(\d{1,2})\/(\d{1,2})$/.exec(v)
                    if (!m) continue
                    dates++
                    const month = Number(m[1])
                    const day = Number(m[2])
                    expect(month).toBeGreaterThanOrEqual(1)
                    expect(month).toBeLessThanOrEqual(12)
                    const dist = Math.min(...[2025, 2026, 2027].map(y => Math.abs(new Date(y, month - 1, day).getTime() - now.getTime()))) / 86_400_000
                    expect(dist).toBeLessThanOrEqual(31)
                }
            }
        }
        expect(dates).toBeGreaterThan(100)
    })

    it('內容完全不含暗號、私訊字樣或品牌名稱；每次抽到的數字不一樣', () => {
        const all = Array.from({ length: SHEET_TEMPLATE_COUNT }, (_, i) => JSON.stringify(buildSheet(i, seeded(i + 99), now))).join('')
        for (const bad of [CODE, '私訊', '聊天', 'Google', 'Excel', 'Microsoft']) expect(all).not.toContain(bad)
        const a = JSON.stringify(buildSheet(0, seeded(1), now).cells)
        const b = JSON.stringify(buildSheet(0, seeded(2), now).cells)
        expect(a).not.toBe(b)
    })
})
