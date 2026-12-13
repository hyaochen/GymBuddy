import { describe, it, expect } from 'vitest'
import { displayValue } from '../lib/disguise-sheet'
import { SHEET_TEMPLATE_COUNT, buildSheet, formatNumberText } from '../lib/sheet-templates'

function seeded(seed: number) {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = a
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

const now = new Date(2026, 11, 13, 10, 0)
const num = (v: string | undefined) => Number((v ?? '').replace(/,/g, '').replace(/%$/, ''))
const colOf = (key: string) => key.charCodeAt(0) - 65
const rowOf = (key: string) => Number(key.slice(1))

describe('螺絲業務假試算表', () => {
    it('共 10 版，標題與分頁各不相同', () => {
        expect(SHEET_TEMPLATE_COUNT).toBe(10)
        const titles = new Set<string>()
        const tabs = new Set<string>()
        for (let i = 0; i < SHEET_TEMPLATE_COUNT; i++) {
            const s = buildSheet(i, seeded(i + 5), now)
            titles.add(s.title)
            tabs.add(s.tabs.join('|'))
            expect(s.freezeRows).toBe(3)
            expect(s.colWidths.length).toBeGreaterThanOrEqual(8)
        }
        expect(titles.size).toBe(10)
        expect(tabs.size).toBe(10)
    })

    it('每版都是螺絲業務內容，沒有 emoji、暗號或私訊字樣', () => {
        const emoji = /[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/u
        for (let i = 0; i < SHEET_TEMPLATE_COUNT; i++) {
            for (let seed = 1; seed <= 20; seed++) {
                const s = buildSheet(i, seeded(seed * 13 + i), now)
                const all = JSON.stringify(s)
                expect(emoji.test(all)).toBe(false)
                for (const bad of ['私訊', '聊天', 'Google', 'Excel', 'Microsoft', '測試']) expect(all).not.toContain(bad)
                expect(/螺|栓|扣件|華司|牙|鍍|線材|貨運|報價|盤點|應收|業績|客訴/.test(all)).toBe(true)
            }
        }
    })

    it('日期都是 yyyy/mm/dd，且在今天前後 4 週內', () => {
        let dates = 0
        for (let i = 0; i < SHEET_TEMPLATE_COUNT; i++) {
            for (let seed = 1; seed <= 30; seed++) {
                const s = buildSheet(i, seeded(seed * 17 + i), now)
                for (const v of Object.values(s.cells)) {
                    for (const m of v.matchAll(/(\d{4})\/(\d{2})\/(\d{2})/g)) {
                        dates++
                        const dist = Math.abs(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() - new Date(2026, 11, 13).getTime()) / 86_400_000
                        expect(dist).toBeLessThanOrEqual(28)
                    }
                }
            }
        }
        expect(dates).toBeGreaterThan(300)
    })

    it('報價單與採購單：小計 = 數量 x 單價，合計 = 小計相加，含稅總額 = 合計 + 稅', () => {
        const spec = [
            { idx: 0, qty: 5, price: 7, sub: 8 },
            { idx: 7, qty: 4, price: 5, sub: 6 },
        ]
        for (const { idx, qty, price, sub } of spec) {
            for (let seed = 1; seed <= 25; seed++) {
                const { cells } = buildSheet(idx, seeded(seed), now)
                const get = (k: string) => cells[k] ?? ''
                let sum = 0
                let rows = 0
                for (let r = 4; cells[`A${r}`] && /^\d+$/.test(cells[`A${r}`]); r++) {
                    rows++
                    const q = num(cells[`${String.fromCharCode(65 + qty)}${r}`])
                    const p = num(cells[`${String.fromCharCode(65 + price)}${r}`])
                    const sv = num(cells[`${String.fromCharCode(65 + sub)}${r}`])
                    expect(sv).toBeCloseTo(Math.round(q * p * 100) / 100, 2)
                    expect(p).toBeGreaterThan(0)
                    expect(String(cells[`${String.fromCharCode(65 + price)}${r}`])).toMatch(/\.\d{2}$/)
                    sum += sv
                }
                expect(rows).toBeGreaterThanOrEqual(6)
                const totalRow = 4 + rows + 1
                const col = String.fromCharCode(65 + sub)
                expect(Number(displayValue(cells[`${col}${totalRow}`], get))).toBeCloseTo(sum, 1)
                const tax = num(cells[`${col}${totalRow + 1}`])
                expect(tax).toBeCloseTo(Math.round(sum * 5) / 100, 1)
                expect(Number(displayValue(cells[`${col}${totalRow + 2}`], get))).toBeCloseTo(num(displayValue(cells[`${col}${totalRow}`], get)) + tax, 1)
            }
        }
    })

    it('所有 SUM 公式等於上面數字的總和；其他公式只有相加', () => {
        for (let i = 0; i < SHEET_TEMPLATE_COUNT; i++) {
            for (let seed = 1; seed <= 25; seed++) {
                const { cells } = buildSheet(i, seeded(seed * 31 + i), now)
                const get = (k: string) => cells[k] ?? ''
                for (const [key, raw] of Object.entries(cells)) {
                    expect(key).toMatch(/^[A-L]\d+$/)
                    if (!raw.startsWith('=')) continue
                    const m = /^=SUM\(([A-L])(\d+):([A-L])(\d+)\)$/.exec(raw)
                    if (!m) {
                        expect(raw).toMatch(/^=[A-L]\d+(\+[A-L]\d+)+$/)
                        continue
                    }
                    let expected = 0
                    for (let r = Number(m[2]); r <= Number(m[4]); r++) {
                        const cell = cells[`${m[1]}${r}`]
                        if (cell?.startsWith('=')) continue
                        expected += num(cell)
                    }
                    expect(Number(displayValue(raw, get))).toBeCloseTo(expected, 1)
                }
            }
        }
    })

    it('訂單：未出 = 訂購 - 已出；盤點：差異 = 實盤 - 帳面；應收：未收 = 帳款 - 已收；數字有千分位', () => {
        for (let seed = 1; seed <= 25; seed++) {
            const o = buildSheet(1, seeded(seed), now).cells
            for (let r = 4; o[`A${r}`]?.startsWith('SO'); r++) expect(num(o[`D${r}`]) - num(o[`E${r}`])).toBe(num(o[`F${r}`] ?? '0'))
            const st = buildSheet(3, seeded(seed), now).cells
            for (let r = 4; st[`A${r}`]?.includes('-'); r++) expect(num(st[`G${r}`]) - num(st[`F${r}`])).toBe(num(st[`H${r}`] ?? '0'))
            const ar = buildSheet(4, seeded(seed), now).cells
            let big = 0
            for (let r = 4; ar[`B${r}`]; r++) {
                expect(Math.round((num(ar[`E${r}`]) - num(ar[`F${r}`] ?? '0')) * 100) / 100).toBeCloseTo(num(ar[`G${r}`] ?? '0'), 2)
                if (/^\d{1,3}(,\d{3})+\.\d{2}$/.test(ar[`E${r}`])) big++
            }
            expect(big).toBeGreaterThan(0)
        }
    })

    it('業績月報：達成率 = 實績 / 目標；總計是各區小計相加', () => {
        for (let seed = 1; seed <= 25; seed++) {
            const { cells } = buildSheet(6, seeded(seed), now)
            const get = (k: string) => cells[k] ?? ''
            let seen = 0
            for (let r = 4; r < 20; r++) {
                if (!/^S\d\d$/.test(cells[`A${r}`] ?? '')) continue
                seen++
                expect(num(cells[`F${r}`])).toBeCloseTo((num(cells[`E${r}`]) / num(cells[`D${r}`])) * 100, 0)
            }
            expect(seen).toBeGreaterThanOrEqual(6)
            const total = Object.entries(cells).find(([, v]) => v === '總計')!
            const tr = rowOf(total[0])
            const targetTotal = Number(displayValue(cells[`D${tr}`], get))
            let regionSum = 0
            for (const [k, v] of Object.entries(cells)) if (v.endsWith('小計') && colOf(k) === 0) regionSum += Number(displayValue(cells[`D${rowOf(k)}`], get))
            expect(targetTotal).toBe(regionSum)
        }
    })

    it('公式結果依欄位格式顯示千分位與小數', () => {
        expect(formatNumberText('1234567.5', 'money')).toBe('1,234,567.50')
        expect(formatNumberText('18000', 'int')).toBe('18,000')
        expect(formatNumberText('85.25', 'pct')).toBe('85.3%')
        expect(formatNumberText('#NAME?', 'money')).toBe('#NAME?')
        expect(formatNumberText('12', undefined)).toBe('12')
    })
})
