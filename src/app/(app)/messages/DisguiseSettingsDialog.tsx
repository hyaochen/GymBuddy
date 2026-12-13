"use client"

import { useEffect, useState } from "react"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DM_THEME_ATTR, DM_THEME_OPTIONS } from "@/lib/dm-theme"
import { useDmTheme } from "./DmThemeRoot"

const CODE_MAX = 32
const ALIAS_MAX = 12

/**
 * Set, change or turn off disguise mode. Only reachable while unlocked (or before it was ever set up), so no
 * extra proof is asked for. The phrase is typed once and shown as plain text on purpose.
 */
export default function DisguiseSettingsDialog({
    open,
    onOpenChange,
    enabled,
    onSaved,
    onRemoved,
    peerAlias,
    onAliasSaved,
    sheet = false,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    enabled: boolean
    onSaved: () => void
    onRemoved: () => void
    /** The alias this person saved ("" when none) and the callback after it was changed (alias, name now shown). */
    peerAlias: string
    onAliasSaved: (alias: string, shownName: string) => void
    /** Spreadsheet look (plain slate modal) for the desktop sheet view, where the app's own dialog would sit underneath. */
    sheet?: boolean
}) {
    const { theme, setTheme } = useDmTheme()
    const [code, setCode] = useState("")
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [alias, setAlias] = useState(peerAlias)
    const [aliasMsg, setAliasMsg] = useState<string | null>(null)

    useEffect(() => {
        if (open) setAlias(peerAlias)
        // only when the dialog opens
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open])

    async function saveAlias() {
        const v = alias.trim()
        if (Array.from(v).length > ALIAS_MAX) return setAliasMsg(`代稱最多 ${ALIAS_MAX} 個字`)
        setBusy(true)
        setAliasMsg(null)
        try {
            const res = await fetch("/api/messages/settings", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ peerAlias: v }),
            })
            if (res.ok) {
                const data = (await res.json().catch(() => ({}))) as { peerAlias?: string; peerName?: string }
                const saved = data.peerAlias || ""
                setAlias(saved)
                setAliasMsg("已儲存")
                onAliasSaved(saved, data.peerName || saved || "對方")
            } else if (res.status === 404) setAliasMsg("目前無法變更，請重新解鎖")
            else setAliasMsg("儲存失敗，請檢查輸入內容")
        } catch {
            setAliasMsg("網路異常，請再試一次")
        } finally {
            setBusy(false)
        }
    }

    useEffect(() => {
        if (!open) {
            setAliasMsg(null)
            setCode("")
            setError(null)
            setBusy(false)
        }
    }, [open])

    async function request(method: "PUT" | "DELETE", body: Record<string, string> | null, done: () => void) {
        setBusy(true)
        setError(null)
        try {
            const res = await fetch("/api/messages/disguise", {
                method,
                headers: { "Content-Type": "application/json" },
                body: body ? JSON.stringify(body) : undefined,
            })
            if (res.ok) {
                done()
                return
            }
            const data = await res.json().catch(() => ({}))
            if (data.error === "rate-limited") setError("操作太頻繁，請稍後再試")
            else if (res.status === 404) setError("目前無法變更，請重新解鎖")
            else setError("儲存失敗，請檢查輸入內容")
        } catch {
            setError("網路異常，請再試一次")
        } finally {
            setBusy(false)
        }
    }

    function save() {
        const trimmed = code.trim()
        if (trimmed.length < 1 || trimmed.length > CODE_MAX) return setError(`暗號需為 1 到 ${CODE_MAX} 個字`)
        void request("PUT", { code: trimmed }, onSaved)
    }

    // The plain modal of the sheet view closes on Escape like the app's own dialog does.
    useEffect(() => {
        if (!sheet || !open) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape" && !busy) onOpenChange(false)
        }
        window.addEventListener("keydown", onKey)
        return () => window.removeEventListener("keydown", onKey)
    }, [sheet, open, busy, onOpenChange])

    const description = enabled
        ? "輸入新的暗號即可變更。儲存後會立即回到偽裝畫面。"
        : "開啟後，平常這一頁會顯示成沒有對話的樣子（電腦版是一份試算表），輸入暗號才會看到真正的對話。儲存後會立即進入偽裝。"

    if (sheet) {
        if (!open) return null
        return (
            <div className="fixed inset-0 z-[63] flex items-center justify-center bg-slate-900/30" onMouseDown={() => { if (!busy) onOpenChange(false) }}>
                <form
                    role="dialog"
                    aria-label="偽裝設定"
                    onMouseDown={e => e.stopPropagation()}
                    onSubmit={e => {
                        e.preventDefault()
                        save()
                    }}
                    className="w-[420px] max-w-[92vw] rounded-md border border-slate-300 bg-white p-4 text-[13px] text-slate-800 shadow-2xl"
                    style={{ colorScheme: "light" }}
                >
                    <p className="text-base font-medium">偽裝設定</p>
                    <p className="mt-1 text-xs text-slate-500">{description}</p>
                    <div className="mt-3 grid gap-1">
                        <label htmlFor="peer-alias-sheet">對方代稱（1 到 {ALIAS_MAX} 字）</label>
                        <div className="flex gap-2">
                            <input
                                id="peer-alias-sheet"
                                placeholder="例如：測試"
                                type="text"
                                autoComplete="off"
                                spellCheck={false}
                                value={alias}
                                onChange={e => setAlias(e.target.value)}
                                maxLength={ALIAS_MAX}
                                data-testid="peer-alias-input"
                                className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1.5 text-slate-900 focus:border-indigo-500 focus:outline-none"
                            />
                            <button type="button" disabled={busy} onClick={() => void saveAlias()} data-testid="peer-alias-save" className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-50">
                                儲存代稱
                            </button>
                        </div>
                        <p className="text-xs text-slate-500" data-testid="peer-alias-hint">偽裝時顯示的名稱，解鎖後顯示對方名稱；未啟用偽裝時則一律顯示此名稱。留空：偽裝時顯示「測試」，未啟用偽裝時顯示對方名稱。</p>
                        {aliasMsg && <p role="status" className="text-xs text-slate-500">{aliasMsg}</p>}
                    </div>
                    <label className="mt-3 grid gap-1">
                        暗號（1 到 {CODE_MAX} 字）
                        <input
                            type="text"
                            autoFocus
                            autoComplete="off"
                            autoCapitalize="off"
                            spellCheck={false}
                            value={code}
                            onChange={e => setCode(e.target.value)}
                            maxLength={CODE_MAX}
                            data-testid="disguise-code-input"
                            className="rounded border border-slate-300 px-2 py-1.5 text-slate-900 focus:border-indigo-500 focus:outline-none"
                        />
                    </label>
                    {error && <p role="alert" className="mt-2 text-xs text-red-600">{error}</p>}
                    <div className="mt-4 flex flex-wrap justify-end gap-2">
                        {enabled && (
                            <button type="button" disabled={busy} onClick={() => void request("DELETE", null, onRemoved)} className="mr-auto rounded px-3 py-1.5 text-red-600 hover:bg-red-50 disabled:opacity-50">
                                關閉偽裝
                            </button>
                        )}
                        <button type="button" disabled={busy} onClick={() => onOpenChange(false)} className="rounded px-3 py-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-50">
                            取消
                        </button>
                        <button type="submit" disabled={busy} className="inline-flex items-center gap-1 rounded bg-indigo-600 px-3 py-1.5 text-white hover:bg-indigo-500 disabled:opacity-50">
                            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            儲存
                        </button>
                    </div>
                </form>
            </div>
        )
    }

    return (
        <Dialog open={open} onOpenChange={o => { if (!busy) onOpenChange(o) }}>
            <DialogContent className="max-w-[420px]" data-dm-root="" {...{ [DM_THEME_ATTR]: theme }}>
                <DialogHeader>
                    <DialogTitle>偽裝設定</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                <form
                    className="grid gap-3"
                    onSubmit={e => {
                        e.preventDefault()
                        save()
                    }}
                >
                    <fieldset className="grid gap-1.5 text-sm" data-testid="dm-theme-picker">
                        <legend className="mb-1.5">聊天配色</legend>
                        <div className="grid grid-cols-2 gap-2">
                            {DM_THEME_OPTIONS.map(o => (
                                <button
                                    key={o.value}
                                    type="button"
                                    aria-pressed={theme === o.value}
                                    data-testid={`dm-theme-${o.value}`}
                                    onClick={() => setTheme(o.value)}
                                    className={`flex flex-col gap-2 rounded-lg border p-2 text-left ${theme === o.value ? "border-ring ring-2 ring-ring" : "border-border hover:bg-muted"}`}
                                >
                                    <span className="flex h-12 flex-col justify-center gap-1 rounded-md px-2" style={{ backgroundColor: o.bg }} aria-hidden="true">
                                        <span className="h-3 w-3/5 rounded-full" style={{ backgroundColor: o.peer }} />
                                        <span className="ml-auto h-3 w-3/5 rounded-full" style={{ backgroundColor: o.mine }} />
                                    </span>
                                    <span className="flex items-center gap-1.5">
                                        <span className={`inline-block h-3.5 w-3.5 rounded-full border ${theme === o.value ? "border-ring bg-ring" : "border-muted-foreground"}`} aria-hidden="true" />
                                        {o.label}
                                    </span>
                                </button>
                            ))}
                        </div>
                        <p className="text-xs text-muted-foreground">只影響這台裝置的聊天畫面，點選後立即套用。</p>
                    </fieldset>
                    <div className="grid gap-1 text-sm">
                        <label htmlFor="peer-alias">對方代稱（1 到 {ALIAS_MAX} 字）</label>
                        <div className="flex gap-2">
                            <Input
                                id="peer-alias"
                                placeholder="例如：測試"
                                type="text"
                                autoComplete="off"
                                spellCheck={false}
                                value={alias}
                                onChange={e => setAlias(e.target.value)}
                                maxLength={ALIAS_MAX}
                                className="text-base"
                                data-testid="peer-alias-input"
                            />
                            <Button type="button" variant="outline" disabled={busy} onClick={() => void saveAlias()} data-testid="peer-alias-save">
                                儲存代稱
                            </Button>
                        </div>
                        <p className="text-xs text-muted-foreground" data-testid="peer-alias-hint">偽裝時顯示的名稱，解鎖後顯示對方名稱；未啟用偽裝時則一律顯示此名稱。留空：偽裝時顯示「測試」，未啟用偽裝時顯示對方名稱。</p>
                        {aliasMsg && <p role="status" className="text-xs text-muted-foreground">{aliasMsg}</p>}
                    </div>
                    <label className="grid gap-1 text-sm">
                        暗號（1 到 {CODE_MAX} 字）
                        <Input
                            type="text"
                            autoComplete="off"
                            autoCapitalize="off"
                            spellCheck={false}
                            value={code}
                            onChange={e => setCode(e.target.value)}
                            maxLength={CODE_MAX}
                            className="text-base"
                            data-testid="disguise-code-input"
                        />
                    </label>
                    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
                    <div className="flex flex-wrap justify-end gap-2 pt-1">
                        {enabled && (
                            <Button type="button" variant="outline" disabled={busy} onClick={() => void request("DELETE", null, onRemoved)} className="mr-auto text-destructive">
                                關閉偽裝
                            </Button>
                        )}
                        <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
                            取消
                        </Button>
                        <Button type="submit" disabled={busy}>
                            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                            儲存
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    )
}
