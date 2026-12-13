"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { SHEET_COLS, SHEET_ROWS, cellKey, colLabel, displayValue, isNumericLike } from "@/lib/disguise-sheet"
import { formatNumberText, nextSheet, type SheetData } from "@/lib/sheet-templates"
import { ColResizeHandle } from "./sheet-resize"
import { MENU_LABELS, MenuBar, SheetLogo, SheetTabs, SheetToolbar } from "./sheet-chrome"

const COL_W = 96
const ROW_H = 24
const HEAD_W = 44

interface Sel {
    col: number
    row: number
}

/**
 * Desktop disguise: a generic spreadsheet, a different one on every lock (see sheet-templates). Cells are
 * editable (local state only, gone on reload). Every committed cell text goes to the probe; a match unlocks
 * straight away and the cell reverts. Deliberately plain slate/indigo: no logo, brand colours or product names.
 */
export default function DisguiseSheet({
    onSubmitText,
    onTitle,
}: {
    onSubmitText: (text: string) => Promise<boolean>
    onTitle?: (title: string) => void
}) {
    // Picked after mount: a random template must not differ between the server render and hydration.
    const [data, setData] = useState<SheetData | null>(null)
    useEffect(() => {
        setData(nextSheet())
    }, [])
    useEffect(() => {
        if (data) onTitle?.(data.title)
    }, [data, onTitle])
    if (!data) return <div data-testid="disguise-sheet" className="fixed inset-0 z-[55] bg-white" />
    return <SheetBody key={data.templateIndex + data.title} data={data} onSubmitText={onSubmitText} />
}

function SheetBody({ data, onSubmitText }: { data: SheetData; onSubmitText: (text: string) => Promise<boolean> }) {
    const [cells, setCells] = useState<Record<string, string>>(data.cells)
    const [sel, setSel] = useState<Sel>({ col: 0, row: 0 })
    const [draft, setDraft] = useState<string | null>(null)
    const [title, setTitle] = useState(data.title)
    const [colW, setColW] = useState<number[]>(() => Array.from({ length: SHEET_COLS }, (_, i) => data.colWidths[i] ?? COL_W))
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
                <SheetLogo />
                <div className="min-w-0">
                    <input
                        aria-label="檔案名稱"
                        value={title}
                        onChange={e => setTitle(e.target.value)}
                        className="w-48 rounded border border-transparent bg-transparent px-1 text-[16px] leading-6 text-slate-900 hover:border-slate-300 focus:border-indigo-500 focus:outline-none"
                    />
                    <MenuBar menus={MENU_LABELS.map(label => ({ label }))} />
                </div>
            </div>

            <SheetToolbar />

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
                    style={{ gridTemplateColumns: `${HEAD_W}px ${colW.map(w => `${w}px`).join(" ")}` }}
                >
                    <div className="sticky left-0 top-0 z-20 border-b border-r border-slate-300 bg-slate-100" style={{ height: ROW_H }} />
                    {Array.from({ length: SHEET_COLS }).map((_, c) => (
                        <div
                            key={c}
                            className={`sticky top-0 z-10 flex items-center justify-center border-b border-r border-slate-300 text-slate-600 ${c === sel.col ? "bg-indigo-100 text-indigo-800" : "bg-slate-100"}`}
                            style={{ height: ROW_H }}
                        >
                            {colLabel(c)}
                            <ColResizeHandle
                                width={colW[c]}
                                label={colLabel(c)}
                                onResize={w => setColW(ws => ws.map((x, j) => (j === c ? w : x)))}
                            />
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
                            colW={colW}
                            freezeRows={data.freezeRows}
                            colFormats={data.colFormats}
                            cellInput={cellInput}
                            onSelect={selectCell}
                            onDraft={setDraft}
                            onKeyDown={onCellKeyDown}
                        />
                    ))}
                </div>
            </div>

            <SheetTabs tabs={data.tabs} />
        </div>
    )
}

function RowCells({
    row,
    sel,
    draft,
    cells,
    get,
    colW,
    freezeRows,
    colFormats,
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
    colW: number[]
    freezeRows: number
    colFormats: SheetData["colFormats"]
    cellInput: React.RefObject<HTMLInputElement | null>
    onSelect: (col: number, row: number) => void
    onDraft: (v: string) => void
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void
}) {
    // Frozen rows stay under the column header while the rest scrolls (like View > Freeze in a spreadsheet).
    const frozen = row < freezeRows
    const stickyTop = frozen ? ROW_H * (row + 1) : undefined
    // Text wider than its column runs on across the empty cells to its right, like a spreadsheet does:
    // those cells are merged into one grid item (never while the selection sits inside the run).
    const cols: { c: number; span: number }[] = []
    for (let c = 0; c < SHEET_COLS; c++) {
        const raw = cells[cellKey(c, row)] ?? ""
        let span = 1
        if (raw !== "" && !raw.trim().startsWith("=") && !isNumericLike(raw)) {
            const need = Array.from(raw).reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 13 : 7), 10)
            let have = colW[c]
            while (c + span < SHEET_COLS && have < need && (cells[cellKey(c + span, row)] ?? "") === "" && !(sel.row === row && sel.col === c + span)) {
                have += colW[c + span]
                span++
            }
        }
        cols.push({ c, span })
        c += span - 1
    }
    return (
        <>
            <div
                className={`sticky left-0 ${frozen ? "z-[12]" : "z-10"} flex items-center justify-center border-b border-r border-slate-300 text-slate-600 ${row === sel.row ? "bg-indigo-100 text-indigo-800" : "bg-slate-100"}`}
                style={{ height: ROW_H, top: stickyTop }}
            >
                {row + 1}
            </div>
            {cols.map(({ c, span }) => {
                const key = cellKey(c, row)
                const selected = c === sel.col && row === sel.row
                const raw = cells[key] ?? ""
                const evaluated = displayValue(raw, get)
                const shown = raw.trim().startsWith("=") ? formatNumberText(evaluated, colFormats[c]) : evaluated
                const numeric = isNumericLike(shown)
                return (
                    <div
                        key={key}
                        data-cell={key}
                        onMouseDown={() => onSelect(c, row)}
                        className={`relative overflow-hidden whitespace-nowrap border-b border-r border-slate-200 px-1 leading-6 ${numeric ? "text-right" : "text-left"} ${selected ? "z-[5] outline outline-2 -outline-offset-1 outline-indigo-600" : ""} ${frozen ? "sticky z-[6] bg-white" : ""}`}
                        style={{ height: ROW_H, top: stickyTop, gridColumn: span > 1 ? `span ${span}` : undefined }}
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
