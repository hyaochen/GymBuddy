import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

interface DisguiseRow { userId: string; codeHash: string; pinHash: string; failCount: number; lockedUntil: Date | null }
interface TokenRow { id: string; userId: string; kind: string; tokenHash: string; expiresAt: Date }
type Where = { tokenHash?: string; userId?: string; kind?: string; expiresAt?: { gt?: Date; lte?: Date } }

const h = vi.hoisted(() => {
    const state = { disguise: new Map<string, DisguiseRow>(), tokens: [] as TokenRow[], cookie: undefined as string | undefined, seq: 0 }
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
                const next = { ...(cur ?? { failCount: 0, lockedUntil: null }), ...(cur ? update : create), userId: where.userId } as DisguiseRow
                state.disguise.set(where.userId, next)
                return next
            }),
            update: vi.fn(async ({ where, data }: { where: { userId: string }; data: { failCount?: number | { increment: number }; lockedUntil?: Date | null } }) => {
                const cur = state.disguise.get(where.userId)!
                if (typeof data.failCount === 'object') cur.failCount += data.failCount.increment
                else if (typeof data.failCount === 'number') cur.failCount = data.failCount
                if (data.lockedUntil !== undefined) cur.lockedUntil = data.lockedUntil
                return { ...cur }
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
vi.mock('@/lib/rate-limiter', () => ({
    createRateLimiter: () => ({ isBlocked: vi.fn().mockResolvedValue(false), record: vi.fn(), reset: vi.fn(), remainingSeconds: vi.fn() }),
}))

import { NextRequest } from 'next/server'
import * as dis from '../lib/dm-disguise'
import { notifyDmRecipient } from '../lib/dm-notify'
import { CallHub } from '../lib/call-hub'
import { shouldIdleLock, DM_IDLE_LOCK_MS } from '../lib/dm-lock-events'
import { displayValue, parseRef, SHEET_SEED } from '../lib/disguise-sheet'
import * as messagesRoute from '../app/api/messages/route'
import * as imageRoute from '../app/api/messages/[id]/image/route'
import * as settingsRoute from '../app/api/messages/settings/route'
import * as iceRoute from '../app/api/messages/call/ice/route'
import * as eventsRoute from '../app/api/messages/call/events/route'
import * as probeRoute from '../app/api/messages/disguise/probe/route'
import * as unlockRoute from '../app/api/messages/disguise/unlock/route'
import * as lockRoute from '../app/api/messages/disguise/lock/route'
import * as heartbeatRoute from '../app/api/messages/disguise/heartbeat/route'
import * as settingsDisguiseRoute from '../app/api/messages/disguise/route'

const ME = '測試甲-id-aaaa'
const PEER = '測試乙-id-bbbb'
const CODE = '通關密語'
const PIN = '482915'
const WRONG = '000000'
const t0 = new Date(Date.UTC(2026, 11, 12, 10, 0, 0))
const plus = (ms: number) => new Date(t0.getTime() + ms)

async function setup(userId = ME) {
    const res = await dis.saveDisguise(userId, { code: CODE, pin: PIN }, t0)
    expect(res).toEqual({ ok: true })
}

function jsonReq(path: string, body: unknown, method = 'POST') {
    return new NextRequest(`http://localhost${path}`, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
}

/** Full happy path through the HTTP routes; returns the unlock token cookie value. */
async function unlockViaRoutes(): Promise<string> {
    const probe = await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: CODE }))
    const { c } = await probe.json()
    const res = await unlockRoute.POST(jsonReq('/api/messages/disguise/unlock', { challenge: c, pin: PIN }))
    expect((await res.json()).ok).toBe(true)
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

describe('暗號與 PIN 雜湊', () => {
    it('scrypt 加鹽：同一個值雜湊兩次不同，驗證只對得上原值，且不含明文', async () => {
        const a = await dis.hashSecret(PIN)
        const b = await dis.hashSecret(PIN)
        expect(a).not.toBe(b)
        expect(a.startsWith('scrypt1$')).toBe(true)
        expect(a).not.toContain(PIN)
        expect(await dis.verifySecret(PIN, a)).toBe(true)
        expect(await dis.verifySecret(WRONG, a)).toBe(false)
    })

    it('沒有儲存值或格式壞掉一律驗證失敗，不丟錯', async () => {
        expect(await dis.verifySecret(PIN, null)).toBe(false)
        expect(await dis.verifySecret(PIN, 'garbage')).toBe(false)
        expect(await dis.verifySecret(PIN, 'scrypt1$zz$zz')).toBe(false)
    })

    it('設定時只存雜湊，DB 裡看不到暗號與 PIN 明文', async () => {
        await setup()
        const row = h.state.disguise.get(ME)!
        expect(JSON.stringify(row)).not.toContain(CODE)
        expect(JSON.stringify(row)).not.toContain(PIN)
    })

    it('輸入檢查：暗號 1 到 32 字、PIN 必須 6 位數字', async () => {
        expect(await dis.saveDisguise(ME, { code: '   ', pin: PIN })).toEqual({ ok: false, error: 'bad-input' })
        expect(await dis.saveDisguise(ME, { code: '字'.repeat(33), pin: PIN })).toEqual({ ok: false, error: 'bad-input' })
        expect(await dis.saveDisguise(ME, { code: CODE, pin: '12345' })).toEqual({ ok: false, error: 'bad-input' })
        expect(await dis.saveDisguise(ME, { code: CODE, pin: '12345a' })).toEqual({ ok: false, error: 'bad-input' })
        expect(await dis.saveDisguise(ME, { code: '字'.repeat(32), pin: PIN })).toEqual({ ok: true })
    })

    it('變更已存在的設定需要目前的 PIN；關閉也是', async () => {
        await setup()
        expect(await dis.saveDisguise(ME, { code: '新暗號', pin: '111111' }, t0)).toEqual({ ok: false, error: 'bad-pin' })
        expect(await dis.saveDisguise(ME, { code: '新暗號', pin: '111111', currentPin: WRONG }, t0)).toEqual({ ok: false, error: 'bad-pin' })
        expect(await dis.removeDisguise(ME, WRONG, t0)).toEqual({ ok: false, error: 'bad-pin' })
        expect(h.state.disguise.has(ME)).toBe(true)
        expect(await dis.saveDisguise(ME, { code: '新暗號', pin: '111111', currentPin: PIN }, t0)).toEqual({ ok: true })
        expect(await dis.probeCode(ME, CODE, t0)).toBeNull()
        expect(await dis.probeCode(ME, '新暗號', t0)).toBeTruthy()
        expect(await dis.removeDisguise(ME, '111111', t0)).toEqual({ ok: true })
        expect(h.state.disguise.has(ME)).toBe(false)
    })

    it('設定完成立刻上鎖：所有已發出的解鎖 token 作廢', async () => {
        await setup()
        const c = await dis.probeCode(ME, CODE, t0)
        const token = await dis.unlockWithPin(ME, c, PIN, t0)
        expect(await dis.hasValidUnlock(ME, token, t0)).toBe(true)
        await dis.saveDisguise(ME, { code: CODE, pin: PIN, currentPin: PIN }, t0)
        expect(await dis.hasValidUnlock(ME, token, t0)).toBe(false)
    })
})

describe('probe：暗號命中與未命中', () => {
    it('命中回傳一次性 challenge；前後空白會被 trim；大小寫敏感', async () => {
        await setup()
        expect(await dis.probeCode(ME, `  ${CODE}  `, t0)).toBeTruthy()
        await dis.saveDisguise(ME, { code: 'AbC', pin: PIN, currentPin: PIN }, t0)
        expect(await dis.probeCode(ME, 'AbC', t0)).toBeTruthy()
        expect(await dis.probeCode(ME, 'abc', t0)).toBeNull()
    })

    it('未命中、空字串、過長、沒設定偽裝，全都回 null', async () => {
        expect(await dis.probeCode(ME, CODE, t0)).toBeNull()
        await setup()
        expect(await dis.probeCode(ME, '你好', t0)).toBeNull()
        expect(await dis.probeCode(ME, '   ', t0)).toBeNull()
        expect(await dis.probeCode(ME, CODE.repeat(20), t0)).toBeNull()
        expect(await dis.probeCode(ME, 123, t0)).toBeNull()
    })

    it('HTTP：命中與未命中回同樣形狀 { ok, c }，回應不帶暗號或雜湊', async () => {
        await setup()
        const hit = await (await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: CODE }))).json()
        const miss = await (await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: '早安' }))).json()
        expect(Object.keys(hit).sort()).toEqual(Object.keys(miss).sort())
        expect(hit.ok).toBe(true)
        expect(typeof hit.c).toBe('string')
        expect(miss.c).toBeNull()
        const body = JSON.stringify(hit) + JSON.stringify(miss)
        expect(body).not.toContain(CODE)
        expect(body).not.toContain('scrypt1')
    })

    it('HTTP：非白名單 404；壞 body 與非字串當未命中', async () => {
        h.getCurrentUser.mockResolvedValue({ id: '路人丙-id-cccc', email: 'c@example.test', name: '丙' })
        expect((await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: CODE }))).status).toBe(404)
        h.getCurrentUser.mockResolvedValue({ id: ME, email: 'a@example.test', name: '甲' })
        await setup()
        const bad = await probeRoute.POST(new NextRequest('http://localhost/api/messages/disguise/probe', { method: 'POST', body: 'not json' }))
        expect((await bad.json()).c).toBeNull()
        const num = await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: 5 }))
        expect((await num.json()).c).toBeNull()
    })
})

describe('PIN 驗證與鎖定', () => {
    it('challenge 加正確 PIN 發出解鎖 token；challenge 只能用一次', async () => {
        await setup()
        const c = (await dis.probeCode(ME, CODE, t0))!
        const token = await dis.unlockWithPin(ME, c, PIN, plus(1000))
        expect(token).toBeTruthy()
        expect(await dis.hasValidUnlock(ME, token, plus(1000))).toBe(true)
        expect(await dis.unlockWithPin(ME, c, PIN, plus(2000))).toBeNull()
    })

    it('token 只存 sha256，不存明文', async () => {
        await setup()
        const c = (await dis.probeCode(ME, CODE, t0))!
        const token = (await dis.unlockWithPin(ME, c, PIN, t0))!
        expect(h.state.tokens.some(t => t.tokenHash === token || t.tokenHash.includes(token))).toBe(false)
        expect(h.state.tokens.every(t => /^[0-9a-f]{64}$/.test(t.tokenHash))).toBe(true)
    })

    it('challenge 2 分鐘後過期；別人的 challenge 不能用', async () => {
        await setup()
        const c = (await dis.probeCode(ME, CODE, t0))!
        expect(await dis.unlockWithPin(ME, c, PIN, plus(dis.CHALLENGE_TTL_MS + 1))).toBeNull()
        const c2 = (await dis.probeCode(ME, CODE, t0))!
        expect(await dis.unlockWithPin(PEER, c2, PIN, t0)).toBeNull()
    })

    it('PIN 錯誤回 null，且該 challenge 作廢（要重新輸入暗號）', async () => {
        await setup()
        const c = (await dis.probeCode(ME, CODE, t0))!
        expect(await dis.unlockWithPin(ME, c, WRONG, t0)).toBeNull()
        expect(await dis.unlockWithPin(ME, c, PIN, t0)).toBeNull()
        expect(h.state.disguise.get(ME)!.failCount).toBe(1)
    })

    it('連錯 5 次鎖 30 分鐘：鎖住期間正確 PIN 也進不去，30 分鐘後恢復', async () => {
        await setup()
        for (let i = 0; i < dis.MAX_PIN_FAILS; i++) {
            const c = (await dis.probeCode(ME, CODE, t0))!
            expect(await dis.unlockWithPin(ME, c, WRONG, plus(i * 1000))).toBeNull()
        }
        const row = h.state.disguise.get(ME)!
        expect(row.lockedUntil).not.toBeNull()
        const during = plus(10 * 60 * 1000)
        const c = (await dis.probeCode(ME, CODE, during))! // probing still looks normal while locked
        expect(c).toBeTruthy()
        expect(await dis.unlockWithPin(ME, c, PIN, during)).toBeNull()
        const after = plus(dis.PIN_LOCK_MS + 10_000)
        const c2 = (await dis.probeCode(ME, CODE, after))!
        expect(await dis.unlockWithPin(ME, c2, PIN, after)).toBeTruthy()
        expect(h.state.disguise.get(ME)!.lockedUntil).toBeNull()
    })

    it('成功解鎖會把錯誤次數歸零', async () => {
        await setup()
        for (let i = 0; i < 3; i++) {
            const c = (await dis.probeCode(ME, CODE, t0))!
            await dis.unlockWithPin(ME, c, WRONG, t0)
        }
        const c = (await dis.probeCode(ME, CODE, t0))!
        expect(await dis.unlockWithPin(ME, c, PIN, t0)).toBeTruthy()
        expect(h.state.disguise.get(ME)!.failCount).toBe(0)
    })

    it('HTTP：PIN 錯誤回 { ok: false }，沒有 Set-Cookie 也沒有錯誤訊息', async () => {
        await setup()
        const probe = await (await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: CODE }))).json()
        const res = await unlockRoute.POST(jsonReq('/api/messages/disguise/unlock', { challenge: probe.c, pin: WRONG }))
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ ok: false })
        expect(res.cookies.get('dm_unlock')).toBeUndefined()
    })

    it('HTTP：解鎖 cookie 是 httpOnly、SameSite=Strict、Secure', async () => {
        await setup()
        const probe = await (await probeRoute.POST(jsonReq('/api/messages/disguise/probe', { text: CODE }))).json()
        const res = await unlockRoute.POST(jsonReq('/api/messages/disguise/unlock', { challenge: probe.c, pin: PIN }))
        const raw = res.headers.get('set-cookie') ?? ''
        expect(raw).toMatch(/dm_unlock=/)
        expect(raw).toMatch(/HttpOnly/i)
        expect(raw).toMatch(/SameSite=strict/i)
        expect(raw).toMatch(/Secure/i)
    })
})

describe('token 效期與上鎖', () => {
    it('10 分鐘過期；heartbeat 會延長；撤銷後失效', async () => {
        await setup()
        const c = (await dis.probeCode(ME, CODE, t0))!
        const token = (await dis.unlockWithPin(ME, c, PIN, t0))!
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
        const c = (await dis.probeCode(PEER, CODE, t0))!
        const token = (await dis.unlockWithPin(PEER, c, PIN, t0))!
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
        const c = (await dis.probeCode(ME, CODE, t0))!
        await dis.unlockWithPin(ME, c, PIN, t0)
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
        const res = await settingsDisguiseRoute.PUT(jsonReq('/api/messages/disguise', { code: '新', pin: '111111', currentPin: PIN }, 'PUT'))
        expect(res.status).toBe(404)
        expect(h.state.disguise.get(ME)!.failCount).toBe(0)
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
        const bad = await settingsDisguiseRoute.PUT(jsonReq('/api/messages/disguise', { code: '新暗號', pin: '111111', currentPin: WRONG }, 'PUT'))
        expect(bad.status).toBe(403)
        const ok = await settingsDisguiseRoute.PUT(jsonReq('/api/messages/disguise', { code: '新暗號', pin: '111111', currentPin: PIN }, 'PUT'))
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

    it('第一次設定不需要目前的 PIN', async () => {
        const res = await settingsDisguiseRoute.PUT(jsonReq('/api/messages/disguise', { code: CODE, pin: PIN }, 'PUT'))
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
        const get = (k: string) => SHEET_SEED[k] ?? ''
        expect(displayValue(SHEET_SEED.B11, get)).toBe(String(12000 + 1850 + 9600 + 2300 + 599 + 1500))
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

    it('種子資料是一般預算，不含暗號或 PIN', () => {
        const all = JSON.stringify(SHEET_SEED)
        expect(all).not.toContain(CODE)
        expect(all).not.toContain(PIN)
    })
})
