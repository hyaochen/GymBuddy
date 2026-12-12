"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import {
    AlignCenter,
    AlignLeft,
    AlignRight,
    Bold,
    ChevronDown,
    Grid3x3,
    Italic,
    Percent,
    Plus,
    Printer,
    Redo2,
    Undo2,
    Underline,
} from "lucide-react"
import { SHEET_COLS, SHEET_ROWS, SHEET_SEED, SHEET_TITLE, cellKey, colLabel, displayValue } from "@/lib/disguise-sheet"

const MENUS = ["檔案", "編輯", "檢視", "插入", "格式", "資料", "工具", "說明"]
const COL_W = 96
const ROW_H = 24
const HEAD_W = 44

interface Sel {
    col: number
    row: number
}

function ToolButton({ children, label }: { children: React.ReactNode; label: string }) {
    return (
        <button type="button" aria-label={label} title={label} tabIndex={-1} className="flex h-7 w-7 items-center justify-center rounded text-slate-600 hover:bg-slate-200">
            {children}
        </button>
    )
}

function Sep() {
    return <span className="mx-1 h-5 w-px bg-slate-300" aria-hidden="true" />
}

/**
 * Desktop disguise: a generic spreadsheet. Cells are editable (local state only, gone on reload).
 * Every committed cell text goes to the probe; a match opens the PIN step and the cell reverts.
 * Deliberately plain slate/indigo: no logo, brand colours or product names.
 */
export default function DisguiseSheet({ onSubmitText }: { onSubmitText: (text: string) => Promise<boolean> }) {
    const [cells, setCells] = useState<Record<string, string>>(SHEET_SEED)
    const [sel, setSel] = useState<Sel>({ col: 0, row: 0 })
    const [draft, setDraft] = useState<string | null>(null)
    const [title, setTitle] = useState(SHEET_TITLE)
    const cellInput = useRef<HTMLInputElement>(null)
    const cellsRef = useRef(cells)
    useEffect(() => {
        cellsRef.current = cells
    }, [cells])

    const selKey = cellKey(sel.col, sel.row)
    const get = useCallback((key: string) => cells[key] ?? "", [cells])

    // Keep the focus on the selected cell's input so typing (including IME input) goes straight in.
    useEffect(() => {
        const el = cellInput.current
        if (el && el.offsetParent !== null) {
            el.focus({ preventScroll: true })
            el.select()
        }
    }, [sel])

    const commit = useCallback(
        (key: string, text: string) => {
            const prev = cellsRef.current[key]
            setCells(c => ({ ...c, [key]: text }))
            setDraft(null)
            if (text.trim()) {
                void onSubmitText(text).then(hit => {
                    if (hit) setCells(c => ({ ...c, [key]: prev ?? "" }))
                })
            }
        },
        [onSubmitText],
    )

    function move(dc: number, dr: number) {
        setSel(s => ({
            col: Math.max(0, Math.min(SHEET_COLS - 1, s.col + dc)),
            row: Math.max(0, Math.min(SHEET_ROWS - 1, s.row + dr)),
        }))
    }

    function commitDraft() {
        if (draft !== null) commit(selKey, draft)
    }

    function selectCell(col: number, row: number) {
        if (col === sel.col && row === sel.row) {
            cellInput.current?.focus()
            return
        }
        commitDraft()
        setSel({ col, row })
    }

    function onCellKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
        if (e.nativeEvent.isComposing) return
        switch (e.key) {
            case "Enter":
                e.preventDefault()
                commitDraft()
                move(0, e.shiftKey ? -1 : 1)
                break
            case "Tab":
                e.preventDefault()
                commitDraft()
                move(e.shiftKey ? -1 : 1, 0)
                break
            case "Escape":
                e.preventDefault()
                setDraft(null)
                break
            case "ArrowDown":
                e.preventDefault()
                commitDraft()
                move(0, 1)
                break
            case "ArrowUp":
                e.preventDefault()
                commitDraft()
                move(0, -1)
                break
            case "ArrowLeft":
                if (draft === null) {
                    e.preventDefault()
                    move(-1, 0)
                }
                break
            case "ArrowRight":
                if (draft === null) {
                    e.preventDefault()
                    move(1, 0)
                }
                break
        }
    }

    function onFormulaKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
        if (e.nativeEvent.isComposing) return
        if (e.key === "Enter") {
            e.preventDefault()
            commitDraft()
            move(0, 1)
        } else if (e.key === "Escape") {
            e.preventDefault()
            setDraft(null)
            cellInput.current?.focus()
        }
    }

    const barValue = draft ?? cells[selKey] ?? ""

    return (
        <div
            data-testid="disguise-sheet"
            className="fixed inset-0 z-[55] flex flex-col bg-white text-[13px] text-slate-800"
            style={{ colorScheme: "light" }}
        >
            {/* Title and menus */}
            <div className="flex flex-shrink-0 items-center gap-3 border-b border-slate-200 px-3 pb-1 pt-2">
                <svg viewBox="0 0 24 24" className="h-8 w-8 flex-shrink-0 text-indigo-600" aria-hidden="true">
                    <rect x="3" y="2" width="18" height="20" rx="2.5" fill="currentColor" />
                    <path d="M7 8h10M7 12h10M7 16h10M11 6v12" stroke="white" strokeWidth="1.4" fill="none" />
                </svg>
                <div className="min-w-0">
                    <input
                        aria-label="檔案名稱"
                        value={title}
                        onChange={e => setTitle(e.target.value)}
                        className="w-48 rounded border border-transparent bg-transparent px-1 text-[16px] leading-6 text-slate-900 hover:border-slate-300 focus:border-indigo-500 focus:outline-none"
                    />
                    <div className="flex gap-0.5">
                        {MENUS.map(m => (
                            <span key={m} className="cursor-default rounded px-2 py-0.5 text-slate-700 hover:bg-slate-100">
                                {m}
                            </span>
                        ))}
                    </div>
                </div>
            </div>

            {/* Toolbar */}
            <div className="flex flex-shrink-0 items-center gap-0.5 border-b border-slate-200 bg-slate-50 px-3 py-1">
                <ToolButton label="復原"><Undo2 className="h-4 w-4" /></ToolButton>
                <ToolButton label="重做"><Redo2 className="h-4 w-4" /></ToolButton>
                <ToolButton label="列印"><Printer className="h-4 w-4" /></ToolButton>
                <Sep />
                <span className="flex h-7 items-center gap-1 rounded px-2 text-slate-600 hover:bg-slate-200">
                    100% <ChevronDown className="h-3 w-3" />
                </span>
                <Sep />
                <ToolButton label="百分比"><Percent className="h-4 w-4" /></ToolButton>
                <Sep />
                <span className="flex h-7 items-center gap-1 rounded px-2 text-slate-600 hover:bg-slate-200">
                    預設字型 <ChevronDown className="h-3 w-3" />
                </span>
                <span className="flex h-7 items-center rounded px-2 text-slate-600 hover:bg-slate-200">10</span>
                <Sep />
                <ToolButton label="粗體"><Bold className="h-4 w-4" /></ToolButton>
                <ToolButton label="斜體"><Italic className="h-4 w-4" /></ToolButton>
                <ToolButton label="底線"><Underline className="h-4 w-4" /></ToolButton>
                <Sep />
                <ToolButton label="框線"><Grid3x3 className="h-4 w-4" /></ToolButton>
                <Sep />
                <ToolButton label="靠左"><AlignLeft className="h-4 w-4" /></ToolButton>
                <ToolButton label="置中"><AlignCenter className="h-4 w-4" /></ToolButton>
                <ToolButton label="靠右"><AlignRight className="h-4 w-4" /></ToolButton>
            </div>

            {/* Formula bar */}
            <div className="flex flex-shrink-0 items-center border-b border-slate-200 bg-white">
                <div className="flex h-7 w-24 items-center justify-center border-r border-slate-200 text-slate-600" data-testid="name-box">
                    {selKey}
                </div>
                <span className="px-3 font-serif italic text-slate-400" aria-hidden="true">fx</span>
                <input
                    aria-label="公式列"
                    data-testid="formula-bar"
                    value={barValue}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={onFormulaKeyDown}
                    autoComplete="off"
                    spellCheck={false}
                    className="h-7 min-w-0 flex-1 bg-transparent px-1 text-slate-900 focus:outline-none"
                />
            </div>

            {/* Grid */}
            <div className="min-h-0 flex-1 overflow-auto bg-white" data-testid="sheet-scroll">
                <div
                    className="relative grid w-max select-none"
                    style={{ gridTemplateColumns: `${HEAD_W}px repeat(${SHEET_COLS}, ${COL_W}px)` }}
                >
                    <div className="sticky left-0 top-0 z-20 border-b border-r border-slate-300 bg-slate-100" style={{ height: ROW_H }} />
                    {Array.from({ length: SHEET_COLS }).map((_, c) => (
                        <div
                            key={c}
                            className={`sticky top-0 z-10 flex items-center justify-center border-b border-r border-slate-300 text-slate-600 ${c === sel.col ? "bg-indigo-100 text-indigo-800" : "bg-slate-100"}`}
                            style={{ height: ROW_H }}
                        >
                            {colLabel(c)}
                        </div>
                    ))}
                    {Array.from({ length: SHEET_ROWS }).map((_, r) => (
                        <RowCells
                            key={r}
                            row={r}
                            sel={sel}
                            draft={draft}
                            cells={cells}
                            get={get}
                            cellInput={cellInput}
                            onSelect={selectCell}
                            onDraft={setDraft}
                            onKeyDown={onCellKeyDown}
                        />
                    ))}
                </div>
            </div>

            {/* Sheet tabs */}
            <div className="flex flex-shrink-0 items-center gap-2 border-t border-slate-200 bg-slate-50 px-3 py-1">
                <ToolButton label="新增工作表"><Plus className="h-4 w-4" /></ToolButton>
                <span className="rounded bg-white px-3 py-1 font-medium text-indigo-700 shadow-sm ring-1 ring-slate-200">工作表1</span>
            </div>
        </div>
    )
}

function RowCells({
    row,
    sel,
    draft,
    cells,
    get,
    cellInput,
    onSelect,
    onDraft,
    onKeyDown,
}: {
    row: number
    sel: Sel
    draft: string | null
    cells: Record<string, string>
    get: (key: string) => string
    cellInput: React.RefObject<HTMLInputElement | null>
    onSelect: (col: number, row: number) => void
    onDraft: (v: string) => void
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void
}) {
    return (
        <>
            <div
                className={`sticky left-0 z-10 flex items-center justify-center border-b border-r border-slate-300 text-slate-600 ${row === sel.row ? "bg-indigo-100 text-indigo-800" : "bg-slate-100"}`}
                style={{ height: ROW_H }}
            >
                {row + 1}
            </div>
            {Array.from({ length: SHEET_COLS }).map((_, c) => {
                const key = cellKey(c, row)
                const selected = c === sel.col && row === sel.row
                const raw = cells[key] ?? ""
                const shown = displayValue(raw, get)
                const numeric = shown.trim() !== "" && Number.isFinite(Number(shown.replace(/,/g, "")))
                return (
                    <div
                        key={key}
                        data-cell={key}
                        onMouseDown={() => onSelect(c, row)}
                        className={`relative overflow-hidden whitespace-nowrap border-b border-r border-slate-200 px-1 leading-6 ${numeric ? "text-right" : "text-left"} ${selected ? "z-[5] outline outline-2 -outline-offset-1 outline-indigo-600" : ""}`}
                        style={{ height: ROW_H }}
                    >
                        {selected ? (
                            <input
                                ref={cellInput}
                                data-testid="cell-input"
                                value={draft ?? raw}
                                onChange={e => onDraft(e.target.value)}
                                onKeyDown={onKeyDown}
                                autoComplete="off"
                                spellCheck={false}
                                aria-label={`儲存格 ${key}`}
                                className={`absolute inset-0 h-full w-full bg-white px-1 text-slate-900 focus:outline-none ${numeric && draft === null ? "text-right" : "text-left"}`}
                            />
                        ) : (
                            shown
                        )}
                    </div>
                )
            })}
        </>
    )
}
