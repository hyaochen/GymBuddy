"use client"

import { useEffect, useRef, useState } from "react"
import { Delete } from "lucide-react"

const PIN_LENGTH = 6
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const

/**
 * Centred PIN entry (number pad on a phone, also typeable on a keyboard). It never says whether the PIN
 * was wrong: the parent simply closes it and goes back to the disguise.
 */
export default function PinOverlay({
    onSubmit,
    onCancel,
}: {
    onSubmit: (pin: string) => Promise<void>
    onCancel: () => void
}) {
    const [pin, setPin] = useState("")
    const [busy, setBusy] = useState(false)
    const busyRef = useRef(false)
    const pinRef = useRef("")

    function push(d: string) {
        if (busyRef.current || pinRef.current.length >= PIN_LENGTH) return
        const next = pinRef.current + d
        pinRef.current = next
        setPin(next)
        if (next.length === PIN_LENGTH) {
            busyRef.current = true
            setBusy(true)
            void onSubmit(next)
        }
    }

    function back() {
        if (busyRef.current) return
        pinRef.current = pinRef.current.slice(0, -1)
        setPin(pinRef.current)
    }

    useEffect(() => {
        // Whatever had focus (a cell, the composer) must not also receive the digits.
        ;(document.activeElement as HTMLElement | null)?.blur?.()
        const onKey = (e: KeyboardEvent) => {
            e.stopPropagation()
            if (e.key >= "0" && e.key <= "9" && e.key.length === 1) {
                e.preventDefault()
                push(e.key)
            } else if (e.key === "Backspace") {
                e.preventDefault()
                back()
            } else if (e.key === "Escape") {
                e.preventDefault()
                if (!busyRef.current) onCancel()
            } else if (e.key !== "F5" && e.key !== "F12" && !(e.ctrlKey || e.metaKey)) {
                e.preventDefault()
            }
        }
        window.addEventListener("keydown", onKey, true)
        return () => window.removeEventListener("keydown", onKey, true)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return (
        <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-4"
            onClick={() => { if (!busyRef.current) onCancel() }}
        >
            <div
                role="dialog"
                aria-label="輸入 PIN"
                onClick={e => e.stopPropagation()}
                className="w-full max-w-[300px] rounded-2xl border border-border bg-card p-5 shadow-xl"
            >
                <p className="mb-4 text-center text-sm font-medium text-foreground">輸入 6 位數 PIN</p>
                <div className="mb-5 flex justify-center gap-3" aria-hidden="true" data-testid="pin-dots">
                    {Array.from({ length: PIN_LENGTH }).map((_, i) => (
                        <span
                            key={i}
                            className={`h-3.5 w-3.5 rounded-full border ${i < pin.length ? "border-foreground bg-foreground" : "border-muted-foreground/50"}`}
                        />
                    ))}
                </div>
                <div className="grid grid-cols-3 gap-2">
                    {KEYS.map(k => (
                        <button
                            key={k}
                            type="button"
                            disabled={busy}
                            onClick={() => push(k)}
                            className="h-14 rounded-xl bg-muted text-xl font-medium text-foreground active:bg-muted/60 disabled:opacity-60"
                        >
                            {k}
                        </button>
                    ))}
                    <button
                        type="button"
                        disabled={busy}
                        onClick={onCancel}
                        className="h-14 rounded-xl text-sm text-muted-foreground"
                    >
                        取消
                    </button>
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => push("0")}
                        className="h-14 rounded-xl bg-muted text-xl font-medium text-foreground active:bg-muted/60 disabled:opacity-60"
                    >
                        0
                    </button>
                    <button
                        type="button"
                        aria-label="刪除"
                        disabled={busy}
                        onClick={back}
                        className="flex h-14 items-center justify-center rounded-xl text-muted-foreground"
                    >
                        <Delete className="h-5 w-5" />
                    </button>
                </div>
            </div>
        </div>
    )
}
