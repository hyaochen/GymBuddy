import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const REAL_NAME = '王小明'

const mocks = vi.hoisted(() => ({
    getCurrentUser: vi.fn(),
    prisma: {
        directMessage: { deleteMany: vi.fn(), updateMany: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
        dmClear: { findUnique: vi.fn(), upsert: vi.fn() },
        dmDisguise: { findUnique: vi.fn() },
        userProfile: { findUnique: vi.fn(), upsert: vi.fn() },
        user: { findUnique: vi.fn() },
        $transaction: vi.fn(),
    },
}))

vi.mock('@/lib/prisma', () => ({ default: mocks.prisma }))
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }))
vi.mock('@/lib/rate-limiter', () => ({
    createRateLimiter: () => ({ isBlocked: vi.fn().mockResolvedValue(false), record: vi.fn(), reset: vi.fn(), remainingSeconds: vi.fn() }),
}))

import { NextRequest } from 'next/server'
import { PEER_ALIAS_MAX, cleanPeerAlias, getPeerName, getPeerNameInfo } from '../lib/dm-alias'
import * as settingsRoute from '../app/api/messages/settings/route'
import * as messagesRoute from '../app/api/messages/route'

const ME = '甲-id-0001'
const PEER = '乙-id-0002'

describe('對方代稱', () => {
    it('代稱上限 12 字', () => {
        expect(PEER_ALIAS_MAX).toBe(12)
    })

    it('cleanPeerAlias：去頭尾空白、1 到 12 字、不收控制字元與非字串', () => {
        expect(cleanPeerAlias('  阿宏  ')).toBe('阿宏')
        expect(cleanPeerAlias('一二三四五六七八九十甲乙')).toBe('一二三四五六七八九十甲乙')
        expect(cleanPeerAlias('一二三四五六七八九十甲乙丙')).toBeNull()
        expect(cleanPeerAlias('')).toBeNull()
        expect(cleanPeerAlias('   ')).toBeNull()
        expect(cleanPeerAlias('a\u0000b')).toBeNull()
        expect(cleanPeerAlias(123)).toBeNull()
        expect(cleanPeerAlias(null)).toBeNull()
    })

    it('getPeerName：有代稱用代稱，且不去讀對方的使用者資料', async () => {
        mocks.prisma.user.findUnique.mockClear()
        mocks.prisma.userProfile.findUnique.mockResolvedValueOnce({ dmPeerAlias: '測試' })
        expect(await getPeerName(ME, PEER)).toBe('測試')
        expect(mocks.prisma.userProfile.findUnique).toHaveBeenLastCalledWith({ where: { userId: ME }, select: { dmPeerAlias: true } })
        expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled()
    })

    it('getPeerName：沒代稱（null、空字串、沒有 profile）用對方的顯示名稱，沒有顯示名稱用帳號名稱', async () => {
        for (const row of [null, { dmPeerAlias: null }, { dmPeerAlias: '   ' }]) {
            mocks.prisma.userProfile.findUnique.mockResolvedValueOnce(row)
            mocks.prisma.user.findUnique.mockResolvedValueOnce({ name: '帳號乙', profile: { displayName: ' 王小明 ' } })
            expect(await getPeerName(ME, PEER)).toBe('王小明')
        }
        expect(mocks.prisma.user.findUnique).toHaveBeenLastCalledWith({ where: { id: PEER }, select: { name: true, profile: { select: { displayName: true } } } })
        mocks.prisma.userProfile.findUnique.mockResolvedValueOnce(null)
        mocks.prisma.user.findUnique.mockResolvedValueOnce({ name: '帳號乙', profile: { displayName: '   ' } })
        expect(await getPeerName(ME, PEER)).toBe('帳號乙')
        mocks.prisma.userProfile.findUnique.mockResolvedValueOnce(null)
        mocks.prisma.user.findUnique.mockResolvedValueOnce({ name: '帳號乙', profile: null })
        expect(await getPeerNameInfo(ME, PEER)).toEqual({ name: '帳號乙', alias: null })
    })

    it('getPeerName：查詢失敗或找不到對方時回「對方」', async () => {
        mocks.prisma.userProfile.findUnique.mockRejectedValueOnce(new Error('db down'))
        expect(await getPeerName(ME, PEER)).toBe('對方')
        mocks.prisma.userProfile.findUnique.mockResolvedValueOnce(null)
        mocks.prisma.user.findUnique.mockResolvedValueOnce(null)
        expect(await getPeerName(ME, PEER)).toBe('對方')
    })
})

describe('私訊 API 的對方名稱', () => {
    const OLD = process.env.DM_ALLOWED_USER_IDS
    beforeEach(() => {
        vi.clearAllMocks()
        process.env.DM_ALLOWED_USER_IDS = `${ME},${PEER}`
        mocks.getCurrentUser.mockResolvedValue({ id: ME, email: 'a@example.test', name: '陳大華' })
        mocks.prisma.dmDisguise.findUnique.mockResolvedValue(null)
        // if anything did read the peer, the real name would be right here
        mocks.prisma.user.findUnique.mockResolvedValue({ name: REAL_NAME, image: 'https://example.test/real.png', profile: { displayName: REAL_NAME, avatarUrl: '/uploads/avatars/real.png' } })
        mocks.prisma.directMessage.findMany.mockResolvedValue([])
        mocks.prisma.directMessage.updateMany.mockResolvedValue({ count: 0 })
        mocks.prisma.directMessage.deleteMany.mockResolvedValue({ count: 0 })
        mocks.prisma.dmClear.findUnique.mockResolvedValue(null)
        mocks.prisma.$transaction.mockImplementation(async (fn: (t: unknown) => unknown) => fn(mocks.prisma))
    })
    afterEach(() => {
        if (OLD === undefined) delete process.env.DM_ALLOWED_USER_IDS
        else process.env.DM_ALLOWED_USER_IDS = OLD
    })

    it('GET /api/messages 的回應沒有對方名稱與頭像，也沒有去查對方的使用者資料', async () => {
        const res = await messagesRoute.GET(new NextRequest('http://localhost/api/messages'))
        expect(res.status).toBe(200)
        const text = await res.text()
        expect(text).not.toContain(REAL_NAME)
        expect(text).not.toContain('real.png')
        expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled()
    })

    it('設定 API：有代稱不回真名；沒代稱回對方顯示名稱；改成自訂；清空回 NULL；超過 12 字 400', async () => {
        const jget = async () => (await settingsRoute.GET()).json()
        mocks.prisma.userProfile.findUnique.mockResolvedValue({ dmNotify: true, dmPeerAlias: '測試' })
        const withAlias = await jget()
        expect(withAlias).toEqual({ dmNotify: true, peerAlias: '測試', peerName: '測試' })
        expect(JSON.stringify(withAlias)).not.toContain(REAL_NAME)
        expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled()

        mocks.prisma.userProfile.findUnique.mockResolvedValue({ dmNotify: true, dmPeerAlias: null })
        expect(await jget()).toEqual({ dmNotify: true, peerAlias: '', peerName: REAL_NAME })
        expect(JSON.stringify(mocks.prisma.user.findUnique.mock.calls)).not.toContain('avatarUrl')

        const put = (body: unknown) => settingsRoute.PUT(new NextRequest('http://localhost/api/messages/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
        mocks.prisma.userProfile.findUnique.mockResolvedValue({ dmPeerAlias: '阿宏' })
        mocks.prisma.userProfile.upsert.mockResolvedValue({ dmNotify: true, dmPeerAlias: '阿宏' })
        const ok = await put({ peerAlias: ' 阿宏 ' })
        expect(ok.status).toBe(200)
        expect(await ok.json()).toEqual({ dmNotify: true, peerAlias: '阿宏', peerName: '阿宏' })
        expect(mocks.prisma.userProfile.upsert.mock.calls[0][0].where).toEqual({ userId: ME })
        expect(mocks.prisma.userProfile.upsert.mock.calls[0][0].update).toEqual({ dmPeerAlias: '阿宏' })

        mocks.prisma.userProfile.findUnique.mockResolvedValue({ dmPeerAlias: null })
        mocks.prisma.userProfile.upsert.mockResolvedValue({ dmNotify: true, dmPeerAlias: null })
        const reset = await put({ peerAlias: '   ' })
        expect(await reset.json()).toEqual({ dmNotify: true, peerAlias: '', peerName: REAL_NAME })
        expect(mocks.prisma.userProfile.upsert.mock.calls[1][0].update).toEqual({ dmPeerAlias: null })

        expect((await put({ peerAlias: '一二三四五六七八九十甲乙丙' })).status).toBe(400)
        expect((await put({ peerAlias: 5 })).status).toBe(400)
        expect((await put({})).status).toBe(400)
    })

    it('只能改自己的設定，非成員 404', async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: 'outsider', name: '路人' })
        expect((await settingsRoute.GET()).status).toBe(404)
    })
})

function walk(dir: string, out: string[] = []): string[] {
    for (const f of readdirSync(dir)) {
        const p = join(dir, f)
        if (statSync(p).isDirectory()) walk(p, out)
        else if (/\.(ts|tsx)$/.test(f)) out.push(p)
    }
    return out
}

describe('私訊程式碼不讀對方頭像，姓名只經 dm-alias（靜態檢查）', () => {
    const root = join(__dirname, '..')
    const files = [
        ...walk(join(root, 'app/api/messages')),
        ...walk(join(root, 'app/(app)/messages')),
        ...walk(join(root, 'components/call')),
        join(root, 'app/(app)/layout.tsx'),
        join(root, 'lib/dm-notify.ts'),
        join(root, 'lib/call-service.ts'),
    ]

    it('這些檔案沒有 displayName、avatarUrl、peer.name、user.image 的存取', () => {
        const offenders: string[] = []
        for (const f of files) {
            const src = readFileSync(f, 'utf8')
            // the app layout may read the viewer's own avatar for the sidebar; nothing else of that kind
            const cleaned = f.endsWith('layout.tsx') ? src.replace(/avatarUrl/g, '') : src
            if (/displayName|avatarUrl|peer\.name|peer\.profile|\.image\b/.test(cleaned)) offenders.push(f)
        }
        expect(offenders).toEqual([])
    })

    it('入口頁與通話層只取 getPeerName', () => {
        const entry = readFileSync(join(root, 'app/(app)/messages/MessagesEntry.tsx'), 'utf8')
        expect(entry).toContain('getPeerNameInfo(user.id')
        expect(entry).not.toContain('prisma.user')
        const layout = readFileSync(join(root, 'app/(app)/layout.tsx'), 'utf8')
        expect(layout).toContain('getPeerName(user.id')
        expect(layout).not.toContain('prisma.user.findUnique')
    })
})
