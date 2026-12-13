import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DM_COVER_IDLE_MS, coverIdleMs, shouldIdleCover } from '@/lib/dm-lock-events'
import { COVER_ID, hidePrivacyCover, isPrivacyCoverShown, showPrivacyCover } from '@/lib/dm-privacy-cover'

const base = { now: 100_000, lastActivity: 100_000 - DM_COVER_IDLE_MS, idleMs: DM_COVER_IDLE_MS, isPhone: true, callPhase: 'idle', holdOpen: false }

describe('idle cover rule', () => {
    it('15 秒沒有操作就遮住', () => {
        expect(shouldIdleCover(base)).toBe(true)
        expect(shouldIdleCover({ ...base, lastActivity: base.now - DM_COVER_IDLE_MS + 1 })).toBe(false)
    })
    it('電腦版不套用', () => expect(shouldIdleCover({ ...base, isPhone: false })).toBe(false))
    it('通話中、貼圖預覽中不遮', () => {
        expect(shouldIdleCover({ ...base, callPhase: 'connected' })).toBe(false)
        expect(shouldIdleCover({ ...base, callPhase: 'ended' })).toBe(true)
        expect(shouldIdleCover({ ...base, holdOpen: true })).toBe(false)
    })
    it('秒數可由測試覆寫但不低於 500ms', () => {
        const w = globalThis as unknown as { window?: Record<string, unknown> }
        w.window = { __DM_COVER_IDLE_MS: 2000 }
        expect(coverIdleMs()).toBe(2000)
        w.window = { __DM_COVER_IDLE_MS: 10 }
        expect(coverIdleMs()).toBe(DM_COVER_IDLE_MS)
        delete w.window
        expect(coverIdleMs()).toBe(DM_COVER_IDLE_MS)
    })
})

describe('synchronous cover helpers', () => {
    const cover = { style: { display: 'none' } as Record<string, string> }
    const real = { style: { visibility: '' } as Record<string, string> }
    const g = globalThis as unknown as { document?: unknown }
    g.document = {
        getElementById: (id: string) => (id === COVER_ID ? cover : null),
        querySelectorAll: () => [real],
    }
    afterEach(() => {
        cover.style.display = 'none'
        real.style.visibility = ''
    })
    it('顯示遮罩並同步隱藏真實對話，恢復時還原', () => {
        showPrivacyCover()
        expect(cover.style.display).toBe('block')
        expect(real.style.visibility).toBe('hidden')
        expect(isPrivacyCoverShown()).toBe(true)
        hidePrivacyCover()
        expect(cover.style.display).toBe('none')
        expect(real.style.visibility).toBe('')
    })
})

describe('shell wiring (source)', () => {
    const src = readFileSync(path.join(process.cwd(), 'src/app/(app)/messages/MessagesShell.tsx'), 'utf8')
    it('每個背景事件處理函式先同步遮罩再上鎖', () => {
        for (const name of ['onVisibility', 'onPageHide', 'onFreeze', 'onBlur']) {
            const m = src.match(new RegExp(`const ${name} = \\([^)]*\\) => \\{([\\s\\S]*?)\\n        \\}`))
            expect(m, name).toBeTruthy()
            const body = m![1]
            expect(body.indexOf('showPrivacyCover()'), name).toBeGreaterThanOrEqual(0)
            expect(body.indexOf('showPrivacyCover()'), name).toBeLessThan(body.indexOf('lock(true)'))
            expect(body).not.toMatch(/requestAnimationFrame|setState|setLocked/)
        }
        expect(src).toContain('addEventListener("freeze"')
    })
    it('真實對話包在 data-dm-real-root 內，遮罩常駐', () => {
        expect(src).toContain('REAL_ROOT_ATTR')
        expect(src).toContain('<DmPrivacyCover')
    })
    it('遮罩元件沒有 emoji 也不帶訊息資料', () => {
        const c = readFileSync(path.join(process.cwd(), 'src/app/(app)/messages/DmPrivacyCover.tsx'), 'utf8')
        expect(c).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u)
        expect(c).not.toMatch(/useDmChat|messages\./)
    })
})
