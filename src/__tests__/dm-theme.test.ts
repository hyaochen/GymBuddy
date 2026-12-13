import { describe, it, expect, beforeEach } from "vitest"
import { readFileSync } from "node:fs"
import { DEFAULT_DM_THEME, DM_THEME_KEY, DM_THEME_PRE_PAINT_SCRIPT, loadDmTheme, parseDmTheme, saveDmTheme } from "@/lib/dm-theme"

function installStorage(failing = false) {
    const store = new Map<string, string>()
    ;(globalThis as { localStorage?: unknown }).localStorage = {
        getItem: (k: string) => {
            if (failing) throw new Error("denied")
            return store.get(k) ?? null
        },
        setItem: (k: string, v: string) => {
            if (failing) throw new Error("denied")
            store.set(k, v)
        },
    }
    return store
}

describe("聊天配色偏好（大地色／灰底）", () => {
    beforeEach(() => {
        installStorage()
    })

    it("沒選過就是大地色", () => {
        expect(DEFAULT_DM_THEME).toBe("earth")
        expect(loadDmTheme()).toBe("earth")
    })

    it("只認得 gray，其他任何值都回到大地色", () => {
        expect(parseDmTheme("gray")).toBe("gray")
        expect(parseDmTheme("earth")).toBe("earth")
        expect(parseDmTheme("black")).toBe("earth")
        expect(parseDmTheme(null)).toBe("earth")
    })

    it("存了灰底之後讀得回來", () => {
        saveDmTheme("gray")
        expect(loadDmTheme()).toBe("gray")
    })

    it("儲存空間不能用時不丟錯、退回大地色", () => {
        installStorage(true)
        expect(() => saveDmTheme("gray")).not.toThrow()
        expect(loadDmTheme()).toBe("earth")
    })

    it("繪製前腳本讀同一個鍵，且作用在自己的父層", () => {
        expect(DM_THEME_PRE_PAINT_SCRIPT).toContain(DM_THEME_KEY)
        expect(DM_THEME_PRE_PAINT_SCRIPT).toContain("parentElement")
    })

    it("配色變數寫在 globals.css 的 data-dm-root 範圍，不動全站 :root 的橘色", () => {
        const css = readFileSync("src/app/globals.css", "utf8")
        expect(css).toContain('[data-dm-root][data-dm-theme="gray"]')
        expect(css).toContain("--primary: 16 100% 55%;")
        expect(css).toContain("--primary: 15 36% 44%;")
    })
})
