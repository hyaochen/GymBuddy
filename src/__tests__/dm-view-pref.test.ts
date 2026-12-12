import { describe, it, expect, beforeEach } from "vitest"
import { readFileSync } from "node:fs"
import { DEFAULT_DM_VIEW, DM_VIEW_KEY, loadDmView, parseDmView, saveDmView } from "@/lib/dm-view-pref"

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

describe("檢視偏好（試算表檢視／對話框檢視）", () => {
    beforeEach(() => {
        installStorage()
    })

    it("預設是試算表檢視", () => {
        expect(DEFAULT_DM_VIEW).toBe("sheet")
        expect(loadDmView()).toBe("sheet")
    })

    it("只認得 chat，其他任何值都回到 sheet", () => {
        expect(parseDmView("chat")).toBe("chat")
        expect(parseDmView("sheet")).toBe("sheet")
        expect(parseDmView("工作紀錄")).toBe("sheet")
        expect(parseDmView(null)).toBe("sheet")
        expect(parseDmView(undefined)).toBe("sheet")
    })

    it("存取只留下 sheet 或 chat 兩個字", () => {
        const store = installStorage()
        saveDmView("chat")
        expect(store.get(DM_VIEW_KEY)).toBe("chat")
        expect(loadDmView()).toBe("chat")
        saveDmView("sheet")
        expect(store.get(DM_VIEW_KEY)).toBe("sheet")
        expect(loadDmView()).toBe("sheet")
    })

    it("儲存空間不可用時不丟錯、回到預設", () => {
        installStorage(true)
        expect(() => saveDmView("chat")).not.toThrow()
        expect(loadDmView()).toBe("sheet")
    })
})

describe("切換檢視共用同一份對話狀態", () => {
    const dir = "src/app/(app)/messages/"
    const read = (f: string) => readFileSync(dir + f, "utf8")

    it("兩個檢視元件都不自己呼叫 useDmChat，狀態只在 RealChat 建一次", () => {
        expect(read("SheetChat.tsx")).not.toMatch(/useDmChat\(/)
        expect(read("MessagesClient.tsx")).not.toMatch(/useDmChat\(/)
        const shell = read("MessagesShell.tsx")
        expect(shell.match(/useDmChat\(/g)?.length).toBe(1)
    })

    it("鎖住時 RealChat 不會被掛載（狀態不留在記憶體）", () => {
        const shell = read("MessagesShell.tsx")
        const lockedReturn = shell.indexOf("if (enabled && locked)")
        const realChatUse = shell.indexOf("<RealChat")
        expect(lockedReturn).toBeGreaterThan(0)
        expect(realChatUse).toBeGreaterThan(lockedReturn)
    })
})
