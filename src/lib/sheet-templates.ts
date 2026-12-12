/**
 * Rotating fake spreadsheets for the desktop disguise (T-GB-027b). Pure and deterministic given a random
 * source, so tests can pin the numbers. Every locked screen picks a different template from the last one.
 * Plain content only: no brand names, no marks, nothing that points at the chat.
 */

import { cellKey } from '@/lib/disguise-sheet'

export interface SheetData {
    /** index into SHEET_TEMPLATES */
    templateIndex: number
    /** file name, also the document title */
    title: string
    /** bottom sheet tabs; the first one is the active one */
    tabs: string[]
    cells: Record<string, string>
}

type Rand = () => number
type Cell = string | number

interface Column {
    header: string
    /** summed in the total row with =SUM(...) */
    sum?: boolean
}

interface TemplateDef {
    title: (now: Date) => string
    tabs: string[]
    heading: (now: Date) => string
    columns: Column[]
    rowCount: [number, number]
    row: (rand: Rand, now: Date, i: number) => Cell[]
}

const int = (rand: Rand, lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1))
const pick = <T,>(rand: Rand, list: readonly T[]): T => list[Math.floor(rand() * list.length) % list.length]
const round = (n: number, step: number) => Math.round(n / step) * step

/** M/D, a day within `spread` days either side of today. */
export function nearDate(rand: Rand, now: Date, spread = 20): string {
    const d = new Date(now.getTime() + int(rand, -spread, spread) * 86_400_000)
    return `${d.getMonth() + 1}/${d.getDate()}`
}

const NAMES = ['小王', '小李', '小陳', '小林', '小張', '小黃', '小吳', '小周', '小許', '小鄭'] as const

// Rows that must not repeat inside one sheet are drawn once per build (see build()), so `row` only sees its index.
const BUDGET_ITEMS = ['房租', '水電', '伙食', '交通', '手機費', '雜支', '訂閱服務', '保險', '日用品'] as const
const TRIP_ITEMS = ['機票', '住宿', '早餐', '午餐', '晚餐', '車票', '門票', '伴手禮', '咖啡'] as const
const STOCK_ITEMS = ['A4 影印紙', '原子筆', '資料夾', '便利貼', '訂書針', '膠帶', '白板筆', '標籤紙', '迴紋針'] as const
const TASKS = ['需求訪談', '畫面草稿', '資料表設計', '前端切版', '功能測試', '文件整理', '上線檢查', '使用者回饋'] as const
const SUBJECTS = ['英文閱讀', '統計學', '資料結構', '日文文法', '會計學', '寫作練習', '作業系統', '經濟學'] as const
const MOVES = ['深蹲', '臥推', '硬舉', '肩推', '划船', '引體向上', '弓步蹲', '棒式'] as const
const DEPTS = ['業務', '行銷', '人資', '財務', '研發', '客服'] as const
const BILLS = ['電費', '水費', '網路費', '手機費', '瓦斯費', '管理費', '信用卡', '健保費'] as const

let itemCursor = 0
function cycle<T>(list: readonly T[], i: number): T {
    return list[(i + itemCursor) % list.length]
}

const TEMPLATES: TemplateDef[] = [
    {
        title: now => `${now.getMonth() + 1}月預算`,
        tabs: ['支出', '收入', '年度總覽'],
        heading: now => `${now.getMonth() + 1} 月支出`,
        columns: [{ header: '項目' }, { header: '金額', sum: true }, { header: '備註' }],
        rowCount: [6, 8],
        row: (rand, _now, i) => [cycle(BUDGET_ITEMS, i), round(int(rand, 300, 14000), 50), pick(rand, ['', '', '固定', '含稅', '月底前'])],
    },
    {
        title: () => '旅遊分帳',
        tabs: ['費用', '成員', '結算'],
        heading: () => '旅遊費用分攤',
        columns: [{ header: '項目' }, { header: '金額', sum: true }, { header: '付款人' }, { header: '日期' }],
        rowCount: [6, 8],
        row: (rand, now, i) => [cycle(TRIP_ITEMS, i), round(int(rand, 120, 9000), 10), pick(rand, NAMES), nearDate(rand, now, 6)],
    },
    {
        title: () => '庫存盤點',
        tabs: ['盤點', '進貨', '耗材'],
        heading: () => '辦公用品盤點',
        columns: [{ header: '品名' }, { header: '數量' }, { header: '單價' }, { header: '小計', sum: true }],
        rowCount: [6, 8],
        row: (rand, _now, i) => {
            const qty = int(rand, 2, 60)
            const price = int(rand, 5, 120)
            return [cycle(STOCK_ITEMS, i), qty, price, qty * price]
        },
    },
    {
        title: () => '專案進度',
        tabs: ['進度', '待辦', '里程碑'],
        heading: () => '專案進度追蹤',
        columns: [{ header: '任務' }, { header: '負責人' }, { header: '預估工時', sum: true }, { header: '完成度%' }, { header: '預計日期' }],
        rowCount: [6, 8],
        row: (rand, now, i) => [cycle(TASKS, i), pick(rand, NAMES), int(rand, 2, 24), round(int(rand, 0, 100), 5), nearDate(rand, now, 25)],
    },
    {
        title: () => '讀書計畫',
        tabs: ['本週', '下週', '考試日程'],
        heading: () => '每週讀書計畫',
        columns: [{ header: '科目' }, { header: '預計時數', sum: true }, { header: '已完成時數', sum: true }, { header: '日期' }],
        rowCount: [5, 7],
        row: (rand, now, i) => {
            const planned = int(rand, 2, 8)
            return [cycle(SUBJECTS, i), planned, int(rand, 0, planned), nearDate(rand, now, 6)]
        },
    },
    {
        title: () => '健身課表',
        tabs: ['課表', '紀錄', '體重'],
        heading: () => '本週訓練課表',
        columns: [{ header: '動作' }, { header: '組數', sum: true }, { header: '次數' }, { header: '重量(kg)' }],
        rowCount: [5, 7],
        row: (rand, _now, i) => [cycle(MOVES, i), int(rand, 3, 5), pick(rand, [6, 8, 10, 12, 15]), round(int(rand, 10, 100), 2.5)],
    },
    {
        title: () => '會議出席',
        tabs: ['出席', '議程', '決議事項'],
        heading: () => '例會出席紀錄',
        columns: [{ header: '姓名' }, { header: '部門' }, { header: '出席(1=是)', sum: true }, { header: '日期' }],
        rowCount: [7, 9],
        row: (rand, now, i) => [cycle(NAMES, i), pick(rand, DEPTS), rand() < 0.8 ? 1 : 0, nearDate(rand, now, 14)],
    },
    {
        title: now => `${now.getMonth() + 1}月帳單`,
        tabs: ['帳單', '已繳', '提醒'],
        heading: () => '帳單繳費追蹤',
        columns: [{ header: '項目' }, { header: '金額', sum: true }, { header: '到期日' }, { header: '狀態' }],
        rowCount: [6, 8],
        row: (rand, now, i) => [cycle(BILLS, i), round(int(rand, 150, 4800), 10), nearDate(rand, now, 15), pick(rand, ['已繳', '已繳', '待繳'])],
    },
]

export const SHEET_TEMPLATE_COUNT = TEMPLATES.length

/** A template index that differs from the previous one. */
export function pickTemplateIndex(prev: number | null, rand: Rand = Math.random): number {
    if (prev === null || prev < 0 || prev >= TEMPLATES.length) return Math.floor(rand() * TEMPLATES.length) % TEMPLATES.length
    const next = Math.floor(rand() * (TEMPLATES.length - 1)) % (TEMPLATES.length - 1)
    return next >= prev ? next + 1 : next
}

export function buildSheet(templateIndex: number, rand: Rand = Math.random, now: Date = new Date()): SheetData {
    const def = TEMPLATES[templateIndex]
    itemCursor = int(rand, 0, 50)
    const cells: Record<string, string> = {}
    cells[cellKey(0, 0)] = def.heading(now)
    def.columns.forEach((c, i) => {
        cells[cellKey(i, 2)] = c.header
    })
    const n = int(rand, def.rowCount[0], def.rowCount[1])
    for (let r = 0; r < n; r++) {
        def.row(rand, now, r).forEach((v, c) => {
            if (v !== '') cells[cellKey(c, 3 + r)] = String(v)
        })
    }
    const totalRow = 3 + n + 1
    cells[cellKey(0, totalRow)] = '合計'
    def.columns.forEach((c, i) => {
        if (c.sum) cells[cellKey(i, totalRow)] = `=SUM(${cellKey(i, 3)}:${cellKey(i, 3 + n - 1)})`
    })
    return { templateIndex, title: def.title(now), tabs: def.tabs, cells }
}

const LAST_KEY = 'gbl-sheet-last'
let lastInPage: number | null = null

/** Next fake sheet for a lock; remembers the last one (also across reloads of the tab) so it never repeats. */
export function nextSheet(rand: Rand = Math.random, now: Date = new Date()): SheetData {
    let prev = lastInPage
    if (prev === null) {
        try {
            const saved = sessionStorage.getItem(LAST_KEY)
            prev = saved === null ? null : Number(saved)
        } catch {
            prev = null
        }
    }
    const idx = pickTemplateIndex(prev, rand)
    lastInPage = idx
    try {
        sessionStorage.setItem(LAST_KEY, String(idx))
    } catch {
        // storage unavailable: the in-page memory still prevents repeats
    }
    return buildSheet(idx, rand, now)
}
