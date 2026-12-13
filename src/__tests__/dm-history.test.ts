import { describe, it, expect } from 'vitest'
import {
    DM_WINDOW,
    nextPollCursor,
    pollSince,
    reconcileMessages,
    type DmMessageDto,
    type LiveState,
} from '@/lib/dm-messages'
import {
    clampLimit,
    encodeCursor,
    makeSnippet,
    normalizeQuery,
    parseCursor,
    showBackToLatest,
    splitHighlight,
    unreadAfter,
} from '@/lib/dm-history'

function msg(n: number, mine = false): DmMessageDto {
    const id = `m${String(n).padStart(5, '0')}`
    return {
        id, mine, body: `今天練腿 ${n}`, hasImage: false, ephemeral: false, readAt: null,
        createdAt: new Date(1_700_000_000_000 + n * 1000).toISOString(), replyTo: null, kind: 'text', call: null,
    } as unknown as DmMessageDto
}
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => msg(a + i))
const liveOf = (ms: DmMessageDto[]): LiveState[] => ms.map(m => ({ id: m.id, readAt: m.readAt, replyGone: false }))

describe('reconcileMessages 與無上限歷史', () => {
    it('分頁載入的舊訊息不會被輪詢擠掉（超過 DM_WINDOW 也保留）', () => {
        const all = range(1, 500)
        const newest = all.slice(-DM_WINDOW)
        const older = all.slice(100, 300) // user scrolled back and loaded 200 older rows
        const current = [...older, ...newest]
        const out = reconcileMessages(current, [], liveOf(newest))
        expect(out).toHaveLength(current.length)
        expect(out[0].id).toBe(older[0].id)
        expect(out[out.length - 1].id).toBe('m00500')
    })

    it('不再 slice：載入 250 筆全部留著', () => {
        const all = range(1, 250)
        expect(reconcileMessages(all, [], liveOf(all.slice(-DM_WINDOW)))).toHaveLength(250)
    })

    it('視窗內被伺服器移除（燒掉／過期）的訊息仍會被丟掉', () => {
        const all = range(1, 400)
        const newest = all.slice(-DM_WINDOW)
        const gone = newest[50]
        const live = liveOf(newest.filter(m => m.id !== gone.id))
        // the server then also reports one older row to fill the window
        live.unshift({ id: all[199].id, readAt: null, replyGone: false, createdAt: all[199].createdAt })
        const out = reconcileMessages(all, [], live)
        expect(out.find(m => m.id === gone.id)).toBeUndefined()
        expect(out.find(m => m.id === all[0].id)).toBeDefined()
    })

    it('視窗沒滿（live < DM_WINDOW）代表全部倖存者都列出了：缺的一律丟掉（焚燒後清空）', () => {
        const all = range(1, 80)
        expect(reconcileMessages(all, [], [])).toEqual([])
        expect(reconcileMessages(all, [], liveOf(all.slice(40)))).toHaveLength(40)
    })

    it('視窗內的已讀標記仍然更新，視窗外的舊訊息保持原樣', () => {
        const all = range(1, 300)
        const newest = all.slice(-DM_WINDOW)
        const live = liveOf(newest).map((l, i) => (i === 0 ? { ...l, readAt: '2026-12-13T00:00:00.000Z' } : l))
        const out = reconcileMessages(all, [], live)
        expect(out.find(m => m.id === newest[0].id)?.readAt).toBe('2026-12-13T00:00:00.000Z')
        expect(out.find(m => m.id === 'm00001')?.readAt).toBeNull()
    })

    it('輪詢游標：載入舊頁不影響 cursor，跳到歷史視窗後 cursor 只往前', () => {
        let cursor: number | null = null
        cursor = nextPollCursor(cursor, 5_000_000, [])
        const since = pollSince(cursor)
        expect(since).toBe(5_000_000 - 10_000)
        // an older page response never feeds nextPollCursor; a later poll with an older `now` cannot go back
        expect(nextPollCursor(cursor, 4_000_000, [])).toBe(5_000_000)
    })
})

describe('分頁游標', () => {
    it('encode/parse 來回一致', () => {
        const c = encodeCursor({ createdAt: '2026-12-12T10:00:00.000Z', id: 'cabc123' })
        expect(parseCursor(c)).toEqual({ ms: Date.parse('2026-12-12T10:00:00.000Z'), id: 'cabc123' })
    })
    it('壞格式一律回 null', () => {
        for (const bad of [null, '', 'abc', '123', '123_', '_abc', '12.5_x', "1_a'b", '1_' + 'x'.repeat(65), '-1_a']) {
            expect(parseCursor(bad)).toBeNull()
        }
    })
    it('clampLimit：預設 50、上限 100、亂值回預設', () => {
        expect(clampLimit(null)).toBe(50)
        expect(clampLimit('20')).toBe(20)
        expect(clampLimit('9999')).toBe(100)
        expect(clampLimit('0')).toBe(50)
        expect(clampLimit('-5')).toBe(50)
        expect(clampLimit('abc')).toBe(50)
    })
})

describe('搜尋輔助', () => {
    it('normalizeQuery：去空白、空字串與過長回 null', () => {
        expect(normalizeQuery('  腿  ')).toBe('腿')
        expect(normalizeQuery('   ')).toBeNull()
        expect(normalizeQuery(null)).toBeNull()
        expect(normalizeQuery('x'.repeat(101))).toBeNull()
    })
    it('splitHighlight：不分大小寫、多處命中、保留原字', () => {
        const parts = splitHighlight('Leg day 今天練腿 leg', 'LEG')
        expect(parts.filter(p => p.hit).map(p => p.text)).toEqual(['Leg', 'leg'])
        expect(parts.map(p => p.text).join('')).toBe('Leg day 今天練腿 leg')
    })
    it('splitHighlight：沒命中或空查詢回整段', () => {
        expect(splitHighlight('今天練腿', '胸')).toEqual([{ text: '今天練腿', hit: false }])
        expect(splitHighlight('今天練腿', '')).toEqual([{ text: '今天練腿', hit: false }])
    })
    it('makeSnippet：長文字截在命中附近並加省略號', () => {
        const text = '前'.repeat(80) + '練腿' + '後'.repeat(80)
        const s = makeSnippet(text, '練腿')
        expect(s).toContain('練腿')
        expect(s.startsWith('...')).toBe(true)
        expect(s.endsWith('...')).toBe(true)
        expect(s.length).toBeLessThan(80)
        expect(makeSnippet('今天練腿', '練腿')).toBe('今天練腿')
    })
})

describe('回到最新按鈕', () => {
    const base = { scrollHeight: 10_000, clientHeight: 600 }
    it('離底部超過 1.5 個螢幕高才顯示', () => {
        expect(showBackToLatest({ ...base, scrollTop: 10_000 - 600 - 800 }, false)).toBe(false)
        expect(showBackToLatest({ ...base, scrollTop: 10_000 - 600 - 1000 }, false)).toBe(true)
    })
    it('跳到歷史視窗（detached）時一律顯示', () => {
        expect(showBackToLatest({ ...base, scrollTop: 10_000 - 600 }, true)).toBe(true)
    })
    it('未讀數只算對方在「已看到的最新一則」之後送的', () => {
        const ms = [msg(1), msg(2, true), msg(3), msg(4), msg(5, true)]
        expect(unreadAfter(ms, 'm00002')).toBe(2)
        expect(unreadAfter(ms, 'm00005')).toBe(0)
        expect(unreadAfter([], null)).toBe(0)
    })
})
