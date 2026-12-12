import { NextRequest, NextResponse } from 'next/server'
import { requireDmUser } from '@/lib/dm-access'
import { getCallHub } from '@/lib/call-service'
import type { CallEvent } from '@/lib/call-hub'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const HEARTBEAT_MS = 15_000

function wire(ev: CallEvent) {
    return { seq: ev.seq, callId: ev.callId, type: ev.type, from: ev.from, ts: ev.ts, ...(ev.data ?? {}) }
}

function parseLastId(req: NextRequest): number | null {
    const raw = req.headers.get('last-event-id') ?? req.nextUrl.searchParams.get('since')
    return raw && /^\d{1,15}$/.test(raw) ? Number(raw) : null
}

/**
 * GET: Server-Sent Events stream of call signalling for the logged-in whitelisted user.
 * GET ?poll=1&since=N: plain JSON fallback for clients that cannot hold an SSE connection.
 */
export async function GET(req: NextRequest) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    const { user } = guard
    const hub = getCallHub()
    const lastId = parseLastId(req)

    if (req.nextUrl.searchParams.get('poll') === '1') {
        hub.touch(user.id)
        const events = hub.replay(user.id, lastId).map(wire)
        return NextResponse.json(
            { events, lastSeq: events.length ? events[events.length - 1].seq : lastId ?? 0 },
            { headers: { 'Cache-Control': 'private, no-store' } },
        )
    }

    const encoder = new TextEncoder()
    let cleanup: () => void = () => undefined

    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            let closed = false
            const write = (chunk: string) => {
                if (closed) return
                try {
                    controller.enqueue(encoder.encode(chunk))
                } catch {
                    cleanup()
                }
            }
            const send = (ev: CallEvent) => write(`id: ${ev.seq}\nevent: call\ndata: ${JSON.stringify(wire(ev))}\n\n`)

            // Padding-free: the first bytes flush immediately so proxies see a live stream.
            write('retry: 2000\n: connected\n\n')
            const unsubscribe = hub.subscribe(user.id, send)
            for (const ev of hub.replay(user.id, lastId)) send(ev)

            const hb = setInterval(() => {
                hub.touch(user.id)
                write(': hb\n\n')
            }, HEARTBEAT_MS)

            cleanup = () => {
                if (closed) return
                closed = true
                clearInterval(hb)
                unsubscribe()
                try {
                    controller.close()
                } catch {
                    // already closed
                }
            }
            req.signal.addEventListener('abort', cleanup)
        },
        cancel() {
            cleanup()
        },
    })

    return new Response(stream, {
        headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'X-Accel-Buffering': 'no',
        },
    })
}
