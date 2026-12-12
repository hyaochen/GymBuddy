"use client"

import { useEffect, useState } from "react"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"

const CODE_MAX = 32

/** Set, change or turn off disguise mode. Only reachable while unlocked (or before it was ever set up). */
export default function DisguiseSettingsDialog({
    open,
    onOpenChange,
    enabled,
    onSaved,
    onRemoved,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    enabled: boolean
    onSaved: () => void
    onRemoved: () => void
}) {
    const [code, setCode] = useState("")
    const [pin, setPin] = useState("")
    const [pin2, setPin2] = useState("")
    const [currentPin, setCurrentPin] = useState("")
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        if (!open) {
            setCode("")
            setPin("")
            setPin2("")
            setCurrentPin("")
            setError(null)
            setBusy(false)
        }
    }, [open])

    const digits = (v: string) => v.replace(/\D/g, "").slice(0, 6)

    async function request(method: "PUT" | "DELETE", body: Record<string, string>, done: () => void) {
        setBusy(true)
        setError(null)
        try {
            const res = await fetch("/api/messages/disguise", {
                method,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
            })
            if (res.ok) {
                done()
                return
            }
            const data = await res.json().catch(() => ({}))
            if (data.error === "bad-pin") setError("目前的 PIN 不正確")
            else if (data.error === "rate-limited") setError("操作太頻繁，請稍後再試")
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
        if (!/^\d{6}$/.test(pin)) return setError("PIN 必須是 6 位數字")
        if (pin !== pin2) return setError("兩次輸入的 PIN 不一致")
        if (enabled && !/^\d{6}$/.test(currentPin)) return setError("請輸入目前的 PIN")
        void request("PUT", { code: trimmed, pin, ...(enabled ? { currentPin } : {}) }, onSaved)
    }

    function remove() {
        if (!/^\d{6}$/.test(currentPin)) return setError("請輸入目前的 PIN")
        void request("DELETE", { currentPin }, onRemoved)
    }

    return (
        <Dialog open={open} onOpenChange={o => { if (!busy) onOpenChange(o) }}>
            <DialogContent className="max-w-[420px]">
                <DialogHeader>
                    <DialogTitle>偽裝設定</DialogTitle>
                    <DialogDescription>
                        {enabled
                            ? "變更暗號與 PIN 需要輸入目前的 PIN。儲存後會立即回到偽裝畫面。"
                            : "開啟後，平常這一頁會顯示成沒有對話的樣子，輸入暗號並通過 PIN 才會看到真正的對話。儲存後會立即進入偽裝。"}
                    </DialogDescription>
                </DialogHeader>
                <form
                    className="grid gap-3"
                    onSubmit={e => {
                        e.preventDefault()
                        save()
                    }}
                >
                    {enabled && (
                        <label className="grid gap-1 text-sm">
                            目前的 PIN
                            <Input
                                type="password"
                                inputMode="numeric"
                                autoComplete="off"
                                value={currentPin}
                                onChange={e => setCurrentPin(digits(e.target.value))}
                                maxLength={6}
                                className="text-base"
                            />
                        </label>
                    )}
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
                        />
                    </label>
                    <label className="grid gap-1 text-sm">
                        新的 PIN（6 位數字）
                        <Input
                            type="password"
                            inputMode="numeric"
                            autoComplete="new-password"
                            value={pin}
                            onChange={e => setPin(digits(e.target.value))}
                            maxLength={6}
                            className="text-base"
                        />
                    </label>
                    <label className="grid gap-1 text-sm">
                        再輸入一次 PIN
                        <Input
                            type="password"
                            inputMode="numeric"
                            autoComplete="new-password"
                            value={pin2}
                            onChange={e => setPin2(digits(e.target.value))}
                            maxLength={6}
                            className="text-base"
                        />
                    </label>
                    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
                    <div className="flex flex-wrap justify-end gap-2 pt-1">
                        {enabled && (
                            <Button type="button" variant="outline" disabled={busy} onClick={remove} className="mr-auto text-destructive">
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
