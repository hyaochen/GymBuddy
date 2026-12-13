import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { COVER_ID, EDGE_BOTTOM_PX, hidePrivacyCover, isPrivacyCoverShown, isSystemGestureStart, showPrivacyCover } from '@/lib/dm-privacy-cover'

const screen = { viewportWidth: 390, viewportHeight: 844, safeBottom: 34 }

describe('system gesture start rule', () => {
    it('底邊 34px 內算系統手勢起點', () => {
        expect(isSystemGestureStart({ ...screen, x: 200, y: 844 - 1 })).toBe(true)
        expect(isSystemGestureStart({ ...screen, x: 200, y: 844 - EDGE_BOTTOM_PX })).toBe(true)
        expect(isSystemGestureStart({ ...screen, x: 200, y: 844 - EDGE_BOTTOM_PX - 1 })).toBe(false)
    })
    it('沒有 home indicator 時底邊縮成 20px', () => {
        expect(isSystemGestureStart({ ...screen, safeBottom: 0, x: 10, y: 844 - 25 })).toBe(false)
        expect(isSystemGestureStart({ ...screen, safeBottom: 0, x: 10, y: 844 - 10 })).toBe(true)
    })
    it('右上角算控制中心，左上角與一般位置不算', () => {
        expect(isSystemGestureStart({ ...screen, x: 380, y: 5 })).toBe(true)
        expect(isSystemGestureStart({ ...screen, x: 20, y: 5 })).toBe(false)
        expect(isSystemGestureStart({ ...screen, x: 380, y: 60 })).toBe(false)
        expect(isSystemGestureStart({ ...screen, x: 200, y: 400 })).toBe(false)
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
    it('底邊 touchstart 同步遮罩、touchcancel 維持並上鎖、touchend 延遲後確認可見才恢復', () => {
        const start = src.match(/const onEdgeStart = \([^)]*\) => \{([\s\S]*?)\n        \}/)![1]
        expect(start).toContain('showPrivacyCover()')
        expect(start).not.toMatch(/requestAnimationFrame|setState|setLocked|setTimeout/)
        const cancel = src.match(/const onEdgeCancel = \([^)]*\) => \{([\s\S]*?)\n        \}/)![1]
        expect(cancel.indexOf('showPrivacyCover()')).toBeLessThan(cancel.indexOf('lock(true)'))
        expect(cancel).not.toContain('hidePrivacyCover')
        const end = src.match(/const onEdgeEnd = \([^)]*\) => \{([\s\S]*?)\n        \}/)![1]
        expect(end).toContain('EDGE_RESTORE_MS')
        expect(end).toContain('hasFocus()')
        expect(end).toContain('visibilityState === "visible"')
        expect(src).toMatch(/matchMedia\("\(pointer: coarse\)"\)/)
    })
    it('閒置遮罩已移除', () => {
        expect(src).not.toMatch(/coverIdleMs|shouldIdleCover|__DM_COVER_IDLE_MS|coverTimer/)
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
