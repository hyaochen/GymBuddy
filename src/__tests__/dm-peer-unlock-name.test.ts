import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REAL = '陳大華'

const mocks = vi.hoisted(() => ({
    getCurrentUser: vi.fn(),
    isDisguised: vi.fn(),
    hasValidUnlock: vi.fn(),
    sendPushToMany: vi.fn(),
    prisma: {
        userProfile: { findUnique: vi.fn(), upsert: vi.fn() },
        user: { findUnique: vi.fn() },
    },
}))

vi.mock('@/lib/prisma', () => ({ default: mocks.prisma }))
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: 'tok' }) }) }))
vi.mock('@/lib/dm-disguise', () => ({
    DM_UNLOCK_COOKIE: 'dm_unlock',
    isDisguised: mocks.isDisguised,
    hasValidUnlock: mocks.hasValidUnlock,
}))
vi.mock('@/lib/push-scheduler', () => ({ sendPushToMany: mocks.sendPushToMany }))
vi.mock('@/lib/social-privacy', () => ({ canNotify: async () => true }))

import { getPeerName, getPeerNameInfo } from '../lib/dm-alias'
import * as peerRoute from '../app/api/messages/peer/route'
import * as settingsRoute from '../app/api/messages/settings/route'
import { notifyDmRecipient } from '../lib/dm-notify'

const ME = '王-id-0001'
const PEER = '陳-id-0002'

describe('T-GB-027j 代稱只在偽裝／鎖定時顯示', () => {
    const OLD = process.env.DM_ALLOWED_USER_IDS
    beforeEach(() => {
        vi.clearAllMocks()
        process.env.DM_ALLOWED_USER_IDS = `${ME},${PEER}`
        mocks.getCurrentUser.mockResolvedValue({ id: ME, name: '王小明' })
        mocks.prisma.user.findUnique.mockResolvedValue({ name: REAL, profile: { displayName: REAL } })
        mocks.prisma.userProfile.findUnique.mockResolvedValue({ dmNotify: true, dmPeerAlias: null })
    })
    afterEach(() => {
        if (OLD === undefined) delete process.env.DM_ALLOWED_USER_IDS
        else process.env.DM_ALLOWED_USER_IDS = OLD
    })

    it('偽裝者沒設代稱：頁面與設定 API 用「測試」，不查也不回真名', async () => {
        mocks.isDisguised.mockResolvedValue(true)
        mocks.hasValidUnlock.mockResolvedValue(false)
        expect(await getPeerNameInfo(ME, PEER)).toEqual({ name: '測試', alias: null })
        expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled()
        mocks.hasValidUnlock.mockResolvedValue(true)
        const res = await settingsRoute.GET()
        expect(JSON.stringify(await res.json())).not.toContain(REAL)
    })

    it('偽裝者有代稱：頁面名稱是代稱', async () => {
        mocks.isDisguised.mockResolvedValue(true)
        mocks.prisma.userProfile.findUnique.mockResolvedValue({ dmPeerAlias: '阿宏' })
        expect(await getPeerName(ME, PEER)).toBe('阿宏')
        expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled()
    })

    it('鎖定中：/api/messages/peer 回 404 且不含真名、不查對方', async () => {
        mocks.isDisguised.mockResolvedValue(true)
        mocks.hasValidUnlock.mockResolvedValue(false)
        const res = await peerRoute.GET()
        expect(res.status).toBe(404)
        expect(await res.text()).not.toContain(REAL)
        expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled()
    })

    it('token 過期（hasValidUnlock 為 false）一樣沒有真名', async () => {
        mocks.isDisguised.mockResolvedValue(true)
        mocks.hasValidUnlock.mockResolvedValueOnce(false)
        const res = await peerRoute.GET()
        expect(res.status).toBe(404)
        expect(await res.text()).not.toContain(REAL)
    })

    it('解鎖後：/api/messages/peer 回對方正常名稱（即使有代稱）', async () => {
        mocks.isDisguised.mockResolvedValue(true)
        mocks.hasValidUnlock.mockResolvedValue(true)
        mocks.prisma.userProfile.findUnique.mockResolvedValue({ dmPeerAlias: '測試' })
        const res = await peerRoute.GET()
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ peerName: REAL })
        expect(res.headers.get('cache-control')).toContain('no-store')
    })

    it('沒有偽裝者：有代稱一律代稱，沒代稱用本名（維持 027h）', async () => {
        mocks.isDisguised.mockResolvedValue(false)
        mocks.prisma.userProfile.findUnique.mockResolvedValue({ dmPeerAlias: '測試' })
        expect(await getPeerName(ME, PEER)).toBe('測試')
        expect(await (await peerRoute.GET()).json()).toEqual({ peerName: '測試' })
        mocks.prisma.userProfile.findUnique.mockResolvedValue({ dmPeerAlias: null })
        expect(await getPeerName(ME, PEER)).toBe(REAL)
        expect(await (await peerRoute.GET()).json()).toEqual({ peerName: REAL })
    })

    it('推播：偽裝收件人是中性文字、不帶名字', async () => {
        mocks.isDisguised.mockResolvedValue(true)
        await notifyDmRecipient(ME, 'text', PEER)
        expect(mocks.sendPushToMany).toHaveBeenCalledTimes(1)
        expect(JSON.stringify(mocks.sendPushToMany.mock.calls[0])).not.toContain(REAL)
        expect(JSON.stringify(mocks.sendPushToMany.mock.calls[0])).not.toContain('測試')
    })

    it('推播：未偽裝收件人沒代稱用寄件人本名', async () => {
        mocks.isDisguised.mockResolvedValue(false)
        await notifyDmRecipient(ME, 'text', PEER)
        expect(JSON.stringify(mocks.sendPushToMany.mock.calls[0])).toContain(REAL)
    })

    it('靜態檢查：頁面入口與 layout 不呼叫 getUnlockedPeerName，只有 peer 路由用', () => {
        const root = join(__dirname, '..')
        for (const f of ['app/(app)/messages/MessagesEntry.tsx', 'app/(app)/layout.tsx', 'lib/dm-notify.ts', 'lib/call-service.ts', 'app/api/messages/settings/route.ts']) {
            expect(readFileSync(join(root, f), 'utf8')).not.toContain('getUnlockedPeerName')
        }
        const shell = readFileSync(join(root, 'app/(app)/messages/MessagesShell.tsx'), 'utf8')
        // lock() clears the real name synchronously
        expect(shell).toMatch(/lockedRef\.current = true\s+setUnlockedName\(null\)/)
    })
})
