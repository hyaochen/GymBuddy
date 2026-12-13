/**
 * Rotating fake spreadsheets for the desktop disguise (T-GB-027b, reworked in T-GB-027f). Every sheet looks like
 * a working file of a small fastener (screw / bolt) trading company's sales office: quotes, order tracking,
 * shipping, stock counts, receivables, visit notes, monthly results, purchase orders, a spec table and a
 * complaint log. Pure and deterministic given a random source, so tests can pin the numbers. Every locked
 * screen picks a different template from the last one.
 *
 * All company names, people and phone numbers are made up. Dates are generated relative to "today" and stay
 * within four weeks of it. Plain content only: no brand names, no marks, nothing that points at the chat.
 */

import { cellKey } from '@/lib/disguise-sheet'

export type SheetFormat = 'int' | 'money' | 'dec1' | 'pct'

export interface SheetData {
    /** index into SHEET_TEMPLATES */
    templateIndex: number
    /** file name, also the document title */
    title: string
    /** bottom sheet tabs; the first one is the active one */
    tabs: string[]
    cells: Record<string, string>
    /** pixel width per column (A, B, ...); columns past the list use the sheet default */
    colWidths: number[]
    /** how many top rows stay in view when scrolling (title, info line, header) */
    freezeRows: number
    /** number format per column index, applied to formula results (stored numbers are already formatted text) */
    colFormats: Record<number, SheetFormat>
}

type Rand = () => number
type Cell = string | number

interface Column {
    header: string
    width: number
    /** how a number in this column is written */
    fmt?: SheetFormat
}

interface Built {
    title: string
    tabs: string[]
    /** row 1 */
    heading: string
    /** row 2, optional small print (customer, date, contact ...) */
    info?: string
    columns: Column[]
    /** rows from the 4th row on; numbers are formatted by their column, strings are kept, '' leaves the cell empty */
    rows: Cell[][]
}

type TemplateDef = (rand: Rand, now: Date) => Built

const DAY = 86_400_000
const int = (rand: Rand, lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1))
const pick = <T,>(rand: Rand, list: readonly T[]): T => list[Math.floor(rand() * list.length) % list.length]
const roundTo = (n: number, step: number) => Math.round(n / step) * step
const cents = (n: number) => Math.round(n * 100) / 100
const pad2 = (n: number) => String(n).padStart(2, '0')

/** First data row (0-based): row 1 heading, row 2 info, row 3 header, data from row 4 (index 3). */
const FIRST = 3
const rowKey = (col: number, i: number) => cellKey(col, FIRST + i)
const sumOf = (col: number, from: number, to: number) => `=SUM(${rowKey(col, from)}:${rowKey(col, to)})`

/** yyyy/mm/dd, `offset` days from today (negative = past). */
function dateAt(now: Date, offset: number): string {
    const d = new Date(now.getTime() + offset * DAY)
    return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`
}
const dateBetween = (rand: Rand, now: Date, lo: number, hi: number) => dateAt(now, int(rand, lo, hi))

/** M/D, a day within `spread` days either side of today. Kept for callers that want a short date. */
export function nearDate(rand: Rand, now: Date, spread = 20): string {
    const d = new Date(now.getTime() + int(rand, -spread, spread) * DAY)
    return `${d.getMonth() + 1}/${d.getDate()}`
}

/** n distinct items from a list, in random order. */
function sample<T>(rand: Rand, list: readonly T[], n: number): T[] {
    const a = [...list]
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1))
        ;[a[i], a[j]] = [a[j], a[i]]
    }
    return a.slice(0, Math.min(n, a.length))
}

export function formatNumber(n: number, fmt: SheetFormat): string {
    switch (fmt) {
        case 'int':
            return Math.round(n).toLocaleString('en-US')
        case 'money':
            return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        case 'dec1':
            return n.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
        case 'pct':
            return `${n.toFixed(1)}%`
    }
}

/** Number text (possibly with commas) written in the given format; text that is not a number is returned as is. */
export function formatNumberText(text: string, fmt: SheetFormat | undefined): string {
    if (!fmt) return text
    const n = Number(text.replace(/,/g, ''))
    return text.trim() !== '' && Number.isFinite(n) ? formatNumber(n, fmt) : text
}

// ---------------------------------------------------------------------------
// Made-up people, companies and products
// ---------------------------------------------------------------------------

const OWN_COMPANIES = ['宏利扣件', '大成五金', '順發螺絲', '永盛扣件'] as const
const CUSTOMERS = ['振昌機械', '協盛工業', '立達五金', '信泰金屬', '鑫榮實業', '恆通機電', '建勝營造', '德隆家具', '正豐機車', '東昇鐵工廠', '宇鴻自行車', '明達電器'] as const
const SALES = ['小陳', '小林', '小張', '小黃', '小吳', '小周'] as const
const CONTACTS = ['王採購', '林課長', '陳副理', '張倉管', '黃小姐', '吳經理', '劉工程師', '李主任', '鄭採購', '許課長'] as const
const CARRIERS = ['順達貨運', '宏運物流', '快捷通運', '泰安貨運', '自送'] as const
const AREAS = ['高雄', '台南', '屏東', '嘉義', '台中', '桃園'] as const

const phone = (rand: Rand) => `07-${int(rand, 300, 799)}-${int(rand, 1000, 9999)}`

interface Product {
    code: string
    name: string
    spec: string
    material: string
    finish: string
    unit: string
    /** reference unit price in NT$ per piece (per kg for wire) */
    price: number
}

const PRODUCTS: readonly Product[] = [
    { code: 'HB-0830', name: '六角螺栓', spec: 'M8x30', material: 'SUS304', finish: '本色', unit: 'PCS', price: 3.2 },
    { code: 'HB-1040', name: '六角螺栓', spec: 'M10x40', material: '碳鋼 8.8級', finish: '鍍鋅', unit: 'PCS', price: 2.85 },
    { code: 'HB-1250', name: '六角螺栓', spec: 'M12x50', material: '碳鋼 10.9級', finish: '黑化', unit: 'PCS', price: 6.4 },
    { code: 'SK-0620', name: '內六角螺絲', spec: 'M6x20', material: '合金鋼 12.9級', finish: '黑化', unit: 'PCS', price: 1.15 },
    { code: 'SK-0816', name: '內六角螺絲', spec: 'M8x16', material: 'SUS304', finish: '本色', unit: 'PCS', price: 2.6 },
    { code: 'TP-0812', name: '自攻螺絲', spec: '#8x1/2"', material: '碳鋼', finish: '鍍鋅', unit: 'PCS', price: 0.38 },
    { code: 'TP-1034', name: '自攻螺絲', spec: '#10x3/4"', material: '碳鋼', finish: '鍍鎳', unit: 'PCS', price: 0.52 },
    { code: 'WS-0800', name: '平華司', spec: 'M8', material: '碳鋼', finish: '鍍鋅', unit: 'PCS', price: 0.22 },
    { code: 'WS-1000', name: '彈簧華司', spec: 'M10', material: 'SUS304', finish: '本色', unit: 'PCS', price: 0.48 },
    { code: 'NT-1000', name: '六角螺帽', spec: 'M10', material: '碳鋼 8級', finish: '鍍鋅', unit: 'PCS', price: 0.95 },
    { code: 'NT-0800', name: '尼龍鎖緊螺帽', spec: 'M8', material: 'SUS304', finish: '本色', unit: 'PCS', price: 1.9 },
    { code: 'ST-1210', name: '全牙螺桿', spec: 'M12x1000', material: '碳鋼 4.8級', finish: '鍍鋅', unit: '支', price: 24 },
    { code: 'AN-1010', name: '膨脹螺栓', spec: 'M10x100', material: '碳鋼', finish: '鍍鋅', unit: '組', price: 7.8 },
    { code: 'WD-0535', name: '木螺絲', spec: '#7x2"', material: '碳鋼', finish: '黑化', unit: 'PCS', price: 0.31 },
] as const

const productLabel = (p: Product) => `${p.name} ${p.spec}`

/** A price near the reference, to the cent, never below 2 cents. */
const priceOf = (rand: Rand, p: Product) => Math.max(0.02, cents(p.price * (0.88 + rand() * 0.28)))
const qtyOf = (rand: Rand, p: Product) => (p.price > 15 ? roundTo(int(rand, 20, 400), 10) : roundTo(int(rand, 8, 400) * 100, 100))

/** Totals tail for a priced list: blank, 合計 (SUM), 營業稅 5%, 含稅總額 (formula). `n` data rows, amount in `amountCol`. */
function priceTail(subtotals: number[], amountCol: number, labelCol: number, columnsCount: number): Cell[][] {
    const n = subtotals.length
    const subtotal = cents(subtotals.reduce((a, b) => a + b, 0))
    const tax = cents(subtotal * 0.05)
    const blank: Cell[] = []
    const row = (label: string, v: Cell) => {
        const r: Cell[] = Array.from({ length: columnsCount }, () => '')
        r[labelCol] = label
        r[amountCol] = v
        return r
    }
    const sumRow = FIRST + n + 1 // row index of 合計 (0-based, after the blank row)
    return [blank, row('合計', sumOf(amountCol, 0, n - 1)), row('營業稅 5%', tax), row('含稅總額', `=${cellKey(amountCol, sumRow)}+${cellKey(amountCol, sumRow + 1)}`)]
}

// ---------------------------------------------------------------------------
// The ten sheets
// ---------------------------------------------------------------------------

const quote: TemplateDef = (rand, now) => {
    const own = pick(rand, OWN_COMPANIES)
    const items = sample(rand, PRODUCTS, int(rand, 7, 9))
    const subs: number[] = []
    const rows: Cell[][] = items.map((p, i) => {
        const q = qtyOf(rand, p)
        const price = priceOf(rand, p)
        const sub = cents(q * price)
        subs.push(sub)
        return [i + 1, p.name, p.spec, p.material, p.finish, q, p.unit, price, sub, pick(rand, ['7 天', '10 天', '14 天', '21 天', '現貨'])]
    })
    return {
        title: `${now.getMonth() + 1}月客戶報價單`,
        tabs: ['報價單', '產品價目', '客戶資料'],
        heading: `${own}　報價單`,
        info: `客戶：${pick(rand, CUSTOMERS)}　聯絡人：${pick(rand, CONTACTS)}　電話：${phone(rand)}　報價日期：${dateBetween(rand, now, -9, 0)}　有效期限 30 天`,
        columns: [
            { header: '項次', width: 48 },
            { header: '品名', width: 120 },
            { header: '規格', width: 100 },
            { header: '材質', width: 110 },
            { header: '表面處理', width: 80 },
            { header: '數量', width: 80, fmt: 'int' },
            { header: '單位', width: 50 },
            { header: '單價', width: 80, fmt: 'money' },
            { header: '小計', width: 110, fmt: 'money' },
            { header: '交期', width: 70 },
        ],
        rows: [...rows, ...priceTail(subs, 8, 7, 10)],
    }
}

const orders: TemplateDef = (rand, now) => {
    const seq0 = int(rand, 10, 60)
    const ym = `${String(now.getFullYear()).slice(2)}${pad2(now.getMonth() + 1)}`
    const n = int(rand, 9, 12)
    const rows: Cell[][] = []
    for (let i = 0; i < n; i++) {
        const p = pick(rand, PRODUCTS)
        const qty = qtyOf(rand, p)
        const kind = pick(rand, ['pending', 'pending', 'partial', 'partial', 'done'] as const)
        const step = p.price > 15 ? 10 : 100
        const shipped = kind === 'done' ? qty : kind === 'partial' ? Math.min(qty - step, Math.max(step, roundTo(qty * (0.3 + rand() * 0.5), step))) : 0
        const status = shipped >= qty ? '已結案' : shipped > 0 ? '部分出貨' : pick(rand, ['待排程', '備貨中'])
        rows.push([`SO${ym}-${String(seq0 + i * 2).padStart(3, '0')}`, pick(rand, CUSTOMERS), `${productLabel(p)} ${p.finish}`, qty, shipped, qty - shipped, dateBetween(rand, now, status === '已結案' ? -10 : -2, 21), status])
    }
    return {
        title: `${now.getMonth() + 1}月訂單追蹤`,
        tabs: ['未結訂單', '已結案', '客戶'],
        heading: `${pick(rand, OWN_COMPANIES)}　客戶訂單追蹤`,
        info: `更新日期：${dateAt(now, 0)}　業務：${pick(rand, SALES)}`,
        columns: [
            { header: '訂單號', width: 110 },
            { header: '客戶', width: 100 },
            { header: '品項', width: 190 },
            { header: '訂購數量', width: 90, fmt: 'int' },
            { header: '已出', width: 80, fmt: 'int' },
            { header: '未出', width: 80, fmt: 'int' },
            { header: '預計出貨日', width: 100 },
            { header: '狀態', width: 80 },
        ],
        rows: [...rows, [], ['合計', '', '', sumOf(3, 0, n - 1), sumOf(4, 0, n - 1), sumOf(5, 0, n - 1)]],
    }
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'] as const
const shipping: TemplateDef = (rand, now) => {
    const n = int(rand, 9, 12)
    const offsets = Array.from({ length: n }, () => int(rand, -2, 12)).sort((a, b) => a - b)
    const rows: Cell[][] = offsets.map(off => {
        const d = new Date(now.getTime() + off * DAY)
        const boxes = int(rand, 2, 48)
        const carrier = pick(rand, CARRIERS)
        return [dateAt(now, off), `週${WEEKDAYS[d.getDay()]}`, pick(rand, CUSTOMERS), carrier, boxes, cents(boxes * (16 + rand() * 10)), pick(rand, AREAS), off < 0 ? '已出貨' : off === 0 ? '裝車中' : pick(rand, ['待出貨', '待出貨', '待確認'])]
    })
    return {
        title: `${now.getMonth() + 1}月出貨排程`,
        tabs: ['本週', '下週', '貨運聯絡'],
        heading: `${now.getMonth() + 1} 月出貨排程`,
        info: `倉管：${pick(rand, CONTACTS)}　棧板與箱數以實際裝車為準`,
        columns: [
            { header: '出貨日', width: 100 },
            { header: '星期', width: 50 },
            { header: '客戶', width: 100 },
            { header: '貨運公司', width: 90 },
            { header: '箱數', width: 60, fmt: 'int' },
            { header: '重量(kg)', width: 90, fmt: 'dec1' },
            { header: '收貨地區', width: 80 },
            { header: '狀態', width: 80 },
        ],
        rows: [...rows, [], ['合計', '', '', '', sumOf(4, 0, n - 1), sumOf(5, 0, n - 1)]],
    }
}

const stock: TemplateDef = (rand, now) => {
    const items = sample(rand, PRODUCTS, int(rand, 9, 12))
    const rows: Cell[][] = items.map(p => {
        const book = p.price > 15 ? int(rand, 40, 900) : roundTo(int(rand, 20, 900) * 100, 100)
        const off = rand() < 0.6 ? 0 : p.price > 15 ? int(rand, -6, 6) : roundTo(int(rand, -40, 40), 10)
        const actual = Math.max(0, book + off)
        const diff = actual - book
        return [`${p.code}-${p.finish === '鍍鋅' ? 'Z' : p.finish === '黑化' ? 'B' : p.finish === '鍍鎳' ? 'N' : 'S'}`, productLabel(p), p.material, `${pick(rand, ['A', 'B', 'C'])}-${pad2(int(rand, 1, 18))}-${int(rand, 1, 4)}`, p.unit, book, actual, diff, diff === 0 ? '' : diff > 0 ? '盤盈' : pick(rand, ['盤虧', '待複點', '盤虧'])]
    })
    const n = rows.length
    return {
        title: `${now.getMonth() + 1}月庫存盤點`,
        tabs: ['盤點表', '倉位', '差異說明'],
        heading: `${pick(rand, OWN_COMPANIES)}　庫存盤點表`,
        info: `盤點日期：${dateBetween(rand, now, -6, 0)}　盤點人：${pick(rand, SALES)}、${pick(rand, CONTACTS)}`,
        columns: [
            { header: '料號', width: 100 },
            { header: '品名規格', width: 170 },
            { header: '材質', width: 120 },
            { header: '倉位', width: 70 },
            { header: '單位', width: 50 },
            { header: '帳面數量', width: 90, fmt: 'int' },
            { header: '實盤數量', width: 90, fmt: 'int' },
            { header: '差異', width: 80, fmt: 'int' },
            { header: '備註', width: 90 },
        ],
        rows: [...rows, [], ['合計', '', '', '', '', sumOf(5, 0, n - 1), sumOf(6, 0, n - 1), sumOf(7, 0, n - 1)]],
    }
}

const receivables: TemplateDef = (rand, now) => {
    const n = int(rand, 8, 11)
    const rows: Cell[][] = []
    for (let i = 0; i < n; i++) {
        const issued = int(rand, -28, -1)
        const terms = pick(rand, [30, 30, 60, 60, 90])
        // expected collection date: a few days overdue up to four weeks ahead
        const amount = roundTo(int(rand, 8000, 420000), 10) + int(rand, 0, 99) / 100
        const received = rand() < 0.35 ? cents(amount) : rand() < 0.3 ? roundTo(cents(amount * 0.5), 10) : 0
        const dueClamped = int(rand, -14, 27)
        const open = cents(amount - received)
        rows.push([pick(rand, CUSTOMERS), `${pick(rand, ['KA', 'KB', 'LC', 'MD'])}${int(rand, 10000000, 99999999)}`, dateAt(now, issued), `月結 ${terms} 天`, amount, received, open, dateAt(now, dueClamped), open === 0 ? '已收訖' : dueClamped < 0 ? `逾期 ${-dueClamped} 天` : '未到期'])
    }
    return {
        title: `${now.getMonth() + 1}月應收帳款`,
        tabs: ['應收明細', '帳齡分析', '收款紀錄'],
        heading: `${pick(rand, OWN_COMPANIES)}　應收帳款明細`,
        info: `截止日期：${dateAt(now, 0)}　幣別：新台幣　製表：會計`,
        columns: [
            { header: '客戶', width: 100 },
            { header: '發票號碼', width: 110 },
            { header: '開立日', width: 100 },
            { header: '付款條件', width: 90 },
            { header: '帳款金額', width: 110, fmt: 'money' },
            { header: '已收金額', width: 110, fmt: 'money' },
            { header: '未收餘額', width: 110, fmt: 'money' },
            { header: '預計收款日', width: 100 },
            { header: '狀態', width: 90 },
        ],
        rows: [...rows, [], ['合計', '', '', '', sumOf(4, 0, n - 1), sumOf(5, 0, n - 1), sumOf(6, 0, n - 1)]],
    }
}

const NEEDS = ['不鏽鋼六角螺栓 M8 詢價', '內六角螺絲 12.9級 樣品確認', '自攻螺絲 改鍍鎳報價', '客製牙條 M12 長度 1m', '華司與螺帽整批叫貨', '膨脹螺栓 M10 工地急單', '黑化處理交期確認', '年度價格調整說明', '客訴後品質追蹤', '新品牙規 通止規核對']
const RESULTS = ['下週報價', '寄樣品', '已下單', '待客戶回覆', '價格再談', '送圖面確認', '約下次拜訪']
const visits: TemplateDef = (rand, now) => {
    const n = int(rand, 9, 12)
    const days = Array.from({ length: n }, () => int(rand, -27, -1)).sort((a, b) => b - a)
    const rows: Cell[][] = days.map(d => [dateAt(now, d), pick(rand, CUSTOMERS), pick(rand, CONTACTS), pick(rand, ['現場拜訪', '現場拜訪', '電話', '視訊']), pick(rand, NEEDS), pick(rand, RESULTS), dateAt(now, int(rand, 1, 21)), pick(rand, SALES)])
    return {
        title: '業務拜訪紀錄',
        tabs: ['拜訪紀錄', '潛在客戶', '待跟進'],
        heading: `${now.getMonth() + 1} 月業務拜訪紀錄`,
        info: `區域：${pick(rand, AREAS)}　本月拜訪 ${n} 次`,
        columns: [
            { header: '日期', width: 100 },
            { header: '客戶', width: 100 },
            { header: '聯絡人', width: 90 },
            { header: '方式', width: 80 },
            { header: '需求內容', width: 200 },
            { header: '結果', width: 110 },
            { header: '下次跟進', width: 100 },
            { header: '業務', width: 60 },
        ],
        rows,
    }
}

const REGIONS = ['高雄區', '台南區', '屏東區', '嘉義區'] as const
const results: TemplateDef = (rand, now) => {
    const regions = sample(rand, REGIONS, 3)
    const rows: Cell[][] = []
    const subtotalRows: number[] = []
    let targetAll = 0
    let actualAll = 0
    let code = 1
    for (const region of regions) {
        const perRegion = int(rand, 2, 3)
        const start = rows.length
        let tSum = 0
        let aSum = 0
        for (let k = 0; k < perRegion; k++) {
            const target = roundTo(int(rand, 600_000, 2_400_000), 10_000)
            const actual = Math.round(target * (0.55 + rand() * 0.7))
            tSum += target
            aSum += actual
            rows.push([`S${pad2(code++)}`, SALES[(code - 2) % SALES.length], region, target, actual, (actual / target) * 100, int(rand, 6, 28), ''])
        }
        const sr = rows.length
        subtotalRows.push(sr)
        rows.push([`${region}小計`, '', '', sumOf(3, start, sr - 1), sumOf(4, start, sr - 1), (aSum / tSum) * 100, '', ''])
        targetAll += tSum
        actualAll += aSum
    }
    const ref = (col: number) => `=${subtotalRows.map(r => rowKey(col, r)).join('+')}`
    rows.push([])
    rows.push(['總計', '', '', ref(3), ref(4), (actualAll / targetAll) * 100, '', ''])
    return {
        title: `${now.getMonth() + 1}月業績報表`,
        tabs: ['月報', '累計', '各區比較'],
        heading: `${now.getMonth() + 1} 月業務業績月報`,
        info: `金額單位：新台幣元　統計至 ${dateAt(now, 0)}`,
        columns: [
            { header: '業務代號', width: 90 },
            { header: '姓名', width: 70 },
            { header: '區域', width: 80 },
            { header: '月目標', width: 110, fmt: 'int' },
            { header: '實績', width: 110, fmt: 'int' },
            { header: '達成率', width: 80, fmt: 'pct' },
            { header: '成交客戶數', width: 90, fmt: 'int' },
            { header: '備註', width: 100 },
        ],
        rows,
    }
}

interface Purchase {
    name: string
    spec: string
    unit: string
    price: number
    qty: [number, number]
}
const PURCHASES: readonly Purchase[] = [
    { name: 'SWCH10A 冷鍛線材', spec: 'Φ8.0mm', unit: 'kg', price: 36.5, qty: [800, 6000] },
    { name: 'SWCH22A 冷鍛線材', spec: 'Φ10.0mm', unit: 'kg', price: 38.2, qty: [800, 5000] },
    { name: 'SUS304 線材', spec: 'Φ6.0mm', unit: 'kg', price: 96, qty: [200, 1500] },
    { name: '熱處理 調質', spec: '8.8級', unit: 'kg', price: 8.5, qty: [800, 5000] },
    { name: '熱處理 調質', spec: '10.9級', unit: 'kg', price: 11.2, qty: [500, 3000] },
    { name: '電鍍委外 鍍鋅', spec: '藍白鋅', unit: 'kg', price: 13.5, qty: [500, 4000] },
    { name: '電鍍委外 黑化', spec: '含封蠟', unit: 'kg', price: 16, qty: [300, 2500] },
    { name: '滾牙板', spec: 'M8 規格', unit: '組', price: 1850, qty: [2, 12] },
    { name: '包裝紙箱', spec: '20kg 裝', unit: '個', price: 6.8, qty: [200, 1500] },
    { name: '棧板', spec: '1100x1100', unit: '個', price: 165, qty: [10, 60] },
]
const purchaseOrder: TemplateDef = (rand, now) => {
    const items = sample(rand, PURCHASES, int(rand, 6, 8))
    const subs: number[] = []
    const rows: Cell[][] = items.map((p, i) => {
        const q = roundTo(int(rand, p.qty[0], p.qty[1]), p.unit === 'kg' ? 50 : 1) || p.qty[0]
        const price = cents(p.price * (0.94 + rand() * 0.12))
        const sub = cents(q * price)
        subs.push(sub)
        return [i + 1, p.name, p.spec, p.unit, q, price, sub, dateBetween(rand, now, 3, 25), pick(rand, ['', '', '含運', '分批交貨', '需附材質證明'])]
    })
    return {
        title: `PO-${String(now.getFullYear()).slice(2)}${pad2(now.getMonth() + 1)}${pad2(int(rand, 1, 28))} 採購單`,
        tabs: ['採購單', '供應商', '驗收'],
        heading: `${pick(rand, OWN_COMPANIES)}　採購單`,
        info: `供應商：${pick(rand, ['宏德線材行', '泰成熱處理', '永順電鍍廠', '大華鋼線', '新益工業'])}　聯絡電話：${phone(rand)}　開單日：${dateBetween(rand, now, -7, 0)}　付款：月結 60 天`,
        columns: [
            { header: '項次', width: 48 },
            { header: '品名', width: 150 },
            { header: '規格', width: 100 },
            { header: '單位', width: 50 },
            { header: '數量', width: 80, fmt: 'int' },
            { header: '單價', width: 90, fmt: 'money' },
            { header: '金額', width: 110, fmt: 'money' },
            { header: '交期', width: 100 },
            { header: '備註', width: 110 },
        ],
        rows: [...rows, ...priceTail(subs, 6, 5, 9)],
    }
}

const SPEC_ROWS: ReadonlyArray<{ d: string; coarse: number; fine: number; af: number; head: number; inch: string; area: number }> = [
    { d: 'M4', coarse: 0.7, fine: 0.5, af: 7, head: 2.8, inch: '5/32"', area: 8.78 },
    { d: 'M5', coarse: 0.8, fine: 0.5, af: 8, head: 3.5, inch: '3/16"', area: 14.2 },
    { d: 'M6', coarse: 1.0, fine: 0.75, af: 10, head: 4.0, inch: '1/4"', area: 20.1 },
    { d: 'M8', coarse: 1.25, fine: 1.0, af: 13, head: 5.3, inch: '5/16"', area: 36.6 },
    { d: 'M10', coarse: 1.5, fine: 1.25, af: 16, head: 6.4, inch: '3/8"', area: 58.0 },
    { d: 'M12', coarse: 1.75, fine: 1.5, af: 18, head: 7.5, inch: '1/2"', area: 84.3 },
    { d: 'M14', coarse: 2.0, fine: 1.5, af: 21, head: 8.8, inch: '9/16"', area: 115 },
    { d: 'M16', coarse: 2.0, fine: 1.5, af: 24, head: 10, inch: '5/8"', area: 157 },
    { d: 'M20', coarse: 2.5, fine: 1.5, af: 30, head: 12.5, inch: '3/4"', area: 245 },
    { d: 'M24', coarse: 3.0, fine: 2.0, af: 36, head: 15, inch: '1"', area: 353 },
]
const specTable: TemplateDef = (rand, now) => {
    const rows: Cell[][] = SPEC_ROWS.map(s => [
        s.d,
        s.coarse.toFixed(2),
        s.fine.toFixed(2),
        s.af,
        s.head.toFixed(1),
        `約 ${s.inch}`,
        s.area.toFixed(1),
        (s.area * 0.4).toFixed(1),
        (s.area * 0.8).toFixed(1),
        (s.area * 1.04).toFixed(1),
    ])
    return {
        title: '螺絲規格對照表',
        tabs: ['公制', '英制', '強度等級'],
        heading: '六角螺栓規格與強度對照（公制）',
        info: `更新：${dateBetween(rand, now, -20, -2)}　強度單位 kN = 應力面積 x 最小抗拉強度；4.8級 400、8.8級 800、10.9級 1040 MPa`,
        columns: [
            { header: '公稱直徑', width: 80 },
            { header: '粗牙牙距', width: 80 },
            { header: '細牙牙距', width: 80 },
            { header: '對邊 mm', width: 80 },
            { header: '頭高 mm', width: 80 },
            { header: '英制近似', width: 90 },
            { header: '應力面積 mm2', width: 110 },
            { header: '4.8級 kN', width: 80 },
            { header: '8.8級 kN', width: 80 },
            { header: '10.9級 kN', width: 90 },
        ],
        rows,
    }
}

const ISSUES = [
    { kind: '客訴', issue: '牙規通止不良，部分螺牙過緊', fix: '退回重工，重新全檢' },
    { kind: '客訴', issue: '鍍層附著力不足，局部脫落', fix: '換貨補寄，供應商電鍍改善' },
    { kind: '客訴', issue: '長度偏差 +0.4mm', fix: '折讓 3%，下批加強量測' },
    { kind: '客訴', issue: '出貨料號與訂單不符', fix: '補寄正確品項，錯品退回' },
    { kind: '客訴', issue: '外箱破損，數量短少', fix: '補寄短少數量，向貨運求償' },
    { kind: '樣品', issue: '打樣 3 組，待客戶試裝', fix: '快遞寄出，追蹤回覆' },
    { kind: '樣品', issue: '客製牙距樣品，需附尺寸報告', fix: '附報告寄出，等待確認' },
    { kind: '樣品', issue: '表面處理色差比對', fix: '寄出黑化與本色各 10 支' },
] as const
const complaints: TemplateDef = (rand, now) => {
    const n = int(rand, 8, 11)
    const seq0 = int(rand, 1, 20)
    const days = Array.from({ length: n }, () => int(rand, -27, 0)).sort((a, b) => a - b)
    const rows: Cell[][] = days.map((d, i) => {
        const x = pick(rand, ISSUES)
        const p = pick(rand, PRODUCTS)
        const lot = new Date(now.getTime() + (d - int(rand, 5, 25)) * DAY)
        return [`CS-${pad2(now.getMonth() + 1)}${pad2(seq0 + i)}`, dateAt(now, d), pick(rand, CUSTOMERS), x.kind, productLabel(p), `L${String(lot.getFullYear()).slice(2)}${pad2(lot.getMonth() + 1)}${pad2(lot.getDate())}${pick(rand, ['A', 'B', 'C'])}`, x.kind === '樣品' ? int(rand, 1, 5) * 10 : roundTo(int(rand, 5, 80) * 100, 100), x.issue, x.fix, d < -12 ? '已結案' : pick(rand, ['處理中', '待回覆', '已結案'])]
    })
    return {
        title: '樣品與客訴處理紀錄',
        tabs: ['處理紀錄', '樣品寄送', '改善追蹤'],
        heading: `${now.getMonth() + 1} 月樣品寄送及客訴處理紀錄`,
        info: `承辦：${pick(rand, SALES)}　品保連絡分機 ${int(rand, 201, 289)}`,
        columns: [
            { header: '單號', width: 90 },
            { header: '日期', width: 100 },
            { header: '客戶', width: 100 },
            { header: '類別', width: 56 },
            { header: '品名規格', width: 150 },
            { header: '批號', width: 100 },
            { header: '數量', width: 70, fmt: 'int' },
            { header: '問題說明', width: 210 },
            { header: '處理方式', width: 190 },
            { header: '狀態', width: 80 },
        ],
        rows,
    }
}

const TEMPLATES: TemplateDef[] = [quote, orders, shipping, stock, receivables, visits, results, purchaseOrder, specTable, complaints]

export const SHEET_TEMPLATE_COUNT = TEMPLATES.length

/** A template index that differs from the previous one. */
export function pickTemplateIndex(prev: number | null, rand: Rand = Math.random): number {
    if (prev === null || prev < 0 || prev >= TEMPLATES.length) return Math.floor(rand() * TEMPLATES.length) % TEMPLATES.length
    const next = Math.floor(rand() * (TEMPLATES.length - 1)) % (TEMPLATES.length - 1)
    return next >= prev ? next + 1 : next
}

export function buildSheet(templateIndex: number, rand: Rand = Math.random, now: Date = new Date()): SheetData {
    const built = TEMPLATES[templateIndex](rand, now)
    const cells: Record<string, string> = {}
    cells[cellKey(0, 0)] = built.heading
    if (built.info) cells[cellKey(0, 1)] = built.info
    built.columns.forEach((c, i) => {
        cells[cellKey(i, 2)] = c.header
    })
    built.rows.forEach((row, r) => {
        row.forEach((v, c) => {
            if (v === '') return
            const fmt = built.columns[c]?.fmt
            cells[cellKey(c, FIRST + r)] = typeof v === 'number' ? (fmt ? formatNumber(v, fmt) : String(v)) : v
        })
    })
    const colFormats: Record<number, SheetFormat> = {}
    built.columns.forEach((c, i) => {
        if (c.fmt) colFormats[i] = c.fmt
    })
    return {
        templateIndex,
        title: built.title,
        tabs: built.tabs,
        cells,
        colWidths: built.columns.map(c => c.width),
        freezeRows: 3,
        colFormats,
    }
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
