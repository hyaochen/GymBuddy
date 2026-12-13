"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { ArrowLeft, Loader2, Search, X } from "lucide-react"
import { splitHighlight } from "@/lib/dm-history"

interface SearchHit {
    id: string
    mine: boolean
    createdAt: string
    snippet: string
}

interface SearchResponse {
    results: SearchHit[]
    hasMore: boolean
    next: string | null
}

const DEBOUNCE_MS = 300

function formatStamp(iso: string): string {
    const d = new Date(iso)
    const date = d.toLocaleDateString("zh-TW", { year: "numeric", month: "numeric", day: "numeric" })
    const time = d.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false })
    return `${date} ${time}`
}

/** Full-pane search over the whole history (server side). Picking a result hands its id to `onPick`. */
export default function DmSearchPanel({
    peerName,
    onClose,
    onPick,
    onServerLocked,
}: {
    peerName: string
    onClose: () => void
    onPick: (id: string) => void
    onServerLocked: () => void
}) {
    const [input, setInput] = useState("")
    const [query, setQuery] = useState("")
    const [hits, setHits] = useState<SearchHit[]>([])
    const [next, setNext] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const [searched, setSearched] = useState(false)
    const [failed, setFailed] = useState(false)
    const seq = useRef(0)
    const inputRef = useRef<HTMLInputElement>(null)

    useEffect(() => {
        inputRef.current?.focus()
    }, [])

    useEffect(() => {
        const t = setTimeout(() => setQuery(input.trim()), DEBOUNCE_MS)
        return () => clearTimeout(t)
    }, [input])

    const run = useCallback(async (q: string, before: string | null) => {
        const mine = ++seq.current
        setBusy(true)
        setFailed(false)
        try {
            const qs = new URLSearchParams({ q })
            if (before) qs.set("before", before)
            const res = await fetch(`/api/messages/search?${qs.toString()}`, { cache: "no-store" })
            if (res.headers.get("X-DM-Locked") === "1") {
                onServerLocked()
                return
            }
            if (!res.ok) throw new Error("search failed")
            const data = (await res.json()) as SearchResponse
            if (mine !== seq.current) return
            setHits(prev => (before ? [...prev, ...data.results] : data.results))
            setNext(data.hasMore ? data.next : null)
            setSearched(true)
        } catch {
            if (mine === seq.current) setFailed(true)
        } finally {
            if (mine === seq.current) setBusy(false)
        }
    }, [onServerLocked])

    useEffect(() => {
        if (!query) {
            seq.current++
            setHits([])
            setNext(null)
            setSearched(false)
            setBusy(false)
            return
        }
        void run(query, null)
    }, [query, run])

    return (
        <div data-testid="dm-search-panel" className="absolute inset-0 z-[48] flex flex-col bg-background" onKeyDown={e => { if (e.key === "Escape") onClose() }}>
            <div className="flex-shrink-0 border-b border-border">
                <div className="mx-auto flex w-full items-center gap-2 px-3 py-2 md:max-w-3xl">
                    <button type="button" aria-label="關閉搜尋" onClick={onClose} className="p-2 -ml-1 rounded-lg text-muted-foreground hover:text-foreground">
                        <ArrowLeft className="h-5 w-5" />
                    </button>
                    <div className="relative flex-1 min-w-0">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                        <input
                            ref={inputRef}
                            value={input}
                            onChange={e => setInput(e.target.value)}
                            maxLength={100}
                            enterKeyHint="search"
                            placeholder={`搜尋與 ${peerName} 的訊息`}
                            aria-label="搜尋訊息"
                            data-testid="dm-search-input"
                            className="w-full rounded-lg border border-border bg-muted/40 py-2 pl-8 pr-8 text-sm outline-none focus:ring-2 focus:ring-ring"
                        />
                        {input && (
                            <button type="button" aria-label="清除" onClick={() => { setInput(""); inputRef.current?.focus() }} className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground">
                                <X className="h-4 w-4" />
                            </button>
                        )}
                    </div>
                </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                <div className="mx-auto w-full px-3 py-2 md:max-w-3xl">
                    {!query && <p className="py-10 text-center text-sm text-muted-foreground">輸入關鍵字搜尋全部歷史訊息</p>}
                    {query && busy && hits.length === 0 && (
                        <div className="flex justify-center py-8 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>
                    )}
                    {query && searched && !busy && hits.length === 0 && !failed && (
                        <p className="py-10 text-center text-sm text-muted-foreground">找不到相符的訊息</p>
                    )}
                    {failed && <p className="py-6 text-center text-sm text-destructive">搜尋失敗，請再試一次</p>}
                    <ul className="divide-y divide-border" data-testid="dm-search-results">
                        {hits.map(h => (
                            <li key={h.id}>
                                <button type="button" onClick={() => onPick(h.id)} data-testid="dm-search-hit" className="block w-full px-1 py-3 text-left hover:bg-muted/60">
                                    <div className="mb-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                                        <span className="font-medium">{h.mine ? "你" : peerName}</span>
                                        <span>{formatStamp(h.createdAt)}</span>
                                    </div>
                                    <p className="line-clamp-3 break-words text-sm">
                                        {splitHighlight(h.snippet, query).map((p, i) =>
                                            p.hit ? <mark key={i} className="rounded bg-yellow-200 px-0.5 text-foreground dark:bg-yellow-500/40">{p.text}</mark> : <span key={i}>{p.text}</span>
                                        )}
                                    </p>
                                </button>
                            </li>
                        ))}
                    </ul>
                    {next && (
                        <div className="flex justify-center py-3">
                            <button type="button" disabled={busy} onClick={() => void run(query, next)} className="rounded-lg border border-border px-4 py-2 text-sm hover:bg-muted disabled:opacity-50">
                                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "載入更多"}
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}
