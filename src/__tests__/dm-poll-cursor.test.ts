import { describe, it, expect } from 'vitest'
import {
    DM_WINDOW,
    POLL_OVERLAP_MS,
    nextPollCursor,
    pollSince,
    reconcileMessages,
    type DmMessageDto,
    type LiveState,
} from '@/lib/dm-messages'

function msg(id: string, sender: string, at: number): DmMessageDto {
    return {
        id, senderId: sender, body: id, hasImage: false, ephemeral: false, readAt: null,
        createdAt: new Date(at).toISOString(), replyTo: null, kind: 'text', call: null,
    } as unknown as DmMessageDto
}

// Minimal in-memory server mirroring GET /api/messages (since filter + live set), with its own clock.
class FakeServer {
    rows: DmMessageDto[] = []
    now = 1_000_000
    add(m: DmMessageDto) { this.rows.push(m) }
    remove(id: string) { this.rows = this.rows.filter(r => r.id !== id) }
    get(since: number | null) {
        const sorted = [...this.rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        const messages = since === null ? sorted.slice(-DM_WINDOW) : sorted.filter(r => new Date(r.createdAt).getTime() >= since).slice(0, DM_WINDOW)
        const live: LiveState[] = sorted.slice(-DM_WINDOW).map(r => ({ id: r.id, readAt: r.readAt, replyGone: false }))
        return { messages, live, now: this.now }
    }
}

class Client {
    messages: DmMessageDto[] = []
    cursor: number | null = null
    constructor(private server: FakeServer) {}
    poll() {
        const since = pollSince(this.cursor)
        const data = this.server.get(since)
        this.cursor = nextPollCursor(this.cursor, data.now, data.messages, since !== null && data.messages.length >= DM_WINDOW)
        this.messages = reconcileMessages(this.messages, data.messages, data.live)
    }
    // Sending merges the server's reply but must not move the poll cursor.
    send(m: DmMessageDto) {
        this.server.add(m)
        this.messages = reconcileMessages(this.messages, [m], [...this.messages.map(x => ({ id: x.id, readAt: x.readAt, replyGone: false })), { id: m.id, readAt: null, replyGone: false }])
    }
}

describe('dm poll cursor', () => {
    it('picks up a peer message written 2s before my own send, before I polled', () => {
        const s = new FakeServer()
        const a = new Client(s)
        a.poll() // empty first load
        s.now += 5000
        s.add(msg('b1', 'B', s.now - 2000)) // B writes
        a.send(msg('a1', 'A', s.now)) // A sends without having polled yet
        s.now += 3000
        a.poll()
        expect(a.messages.map(m => m.id)).toEqual(['b1', 'a1'])
    })

    it('does not skip when the old (broken) since would have been used', () => {
        const s = new FakeServer()
        const a = new Client(s)
        a.poll()
        s.now += 10_000
        s.add(msg('b1', 'B', s.now - 2000))
        a.send(msg('a1', 'A', s.now))
        const brokenSince = Math.max(...a.messages.map(m => new Date(m.createdAt).getTime()))
        expect(s.get(brokenSince).messages.map(m => m.id)).not.toContain('b1') // documents the old bug
        expect(s.get(pollSince(a.cursor)).messages.map(m => m.id)).toContain('b1')
    })

    it('overlapping fetches never duplicate messages', () => {
        const s = new FakeServer()
        const a = new Client(s)
        s.add(msg('b1', 'B', 999_000))
        for (let i = 0; i < 5; i++) { s.now += 3000; a.poll() }
        s.add(msg('b2', 'B', s.now - 1000))
        for (let i = 0; i < 4; i++) { s.now += 3000; a.poll() }
        const ids = a.messages.map(m => m.id)
        expect(ids).toEqual(['b1', 'b2'])
        expect(new Set(ids).size).toBe(ids.length)
    })

    it('a message deleted on the server is not re-added by the overlap window', () => {
        const s = new FakeServer()
        const a = new Client(s)
        s.add(msg('b1', 'B', 999_900))
        s.now += 1000
        a.poll()
        expect(a.messages).toHaveLength(1)
        s.remove('b1') // burn / expiry on the server
        s.now += 1000
        a.poll() // still inside the overlap window
        expect(a.messages).toHaveLength(0)
        s.now += 1000
        a.poll()
        expect(a.messages).toHaveLength(0)
    })

    it('stale incoming rows missing from live are dropped (server deleted them mid-flight)', () => {
        const stale = [msg('x', 'B', 1)]
        expect(reconcileMessages([], stale, [])).toEqual([])
    })

    it('cursor uses server time and never moves backwards', () => {
        expect(nextPollCursor(null, 5000, [])).toBe(5000)
        expect(nextPollCursor(9000, 5000, [])).toBe(9000)
        expect(pollSince(null)).toBeNull()
        expect(pollSince(50_000)).toBe(50_000 - POLL_OVERLAP_MS)
        expect(pollSince(3000)).toBe(0)
    })

    it('a truncated batch resumes from its last row instead of jumping to now', () => {
        const rows = [msg('m1', 'B', 100), msg('m2', 'B', 200)]
        expect(nextPollCursor(50, 10_000, rows, true)).toBe(200)
        expect(nextPollCursor(50, 10_000, rows, false)).toBe(10_000)
    })
})
