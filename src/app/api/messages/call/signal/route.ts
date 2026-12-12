import { NextRequest, NextResponse } from 'next/server'
import { requireDmUser } from '@/lib/dm-access'
import { createRateLimiter } from '@/lib/rate-limiter'
import { getCallHub } from '@/lib/call-service'
import { SIGNAL_TYPES, type Signal, type SignalType } from '@/lib/call-hub'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// ICE trickles dozens of candidates per call, so the general limit is generous; starting calls is tight.
const signalLimiter = createRateLimiter({ namespace: 'call:signal', maxAttempts: 300, windowMs: 60 * 1000 })
const inviteLimiter = createRateLimiter({ namespace: 'call:invite', maxAttempts: 10, windowMs: 60 * 1000 })

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const MAX_BODY_BYTES = 64 * 1024

export async function POST(req: NextRequest) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    const { user, peerId } = guard

    const declared = Number(req.headers.get('content-length') ?? '0')
    if (declared > MAX_BODY_BYTES) return NextResponse.json({ ok: false, error: 'too-large' }, { status: 413, headers: NO_STORE })

    let raw: Record<string, unknown>
    try {
        const parsed = await req.json()
        if (!parsed || typeof parsed !== 'object') throw new Error('bad body')
        raw = parsed as Record<string, unknown>
    } catch {
        return NextResponse.json({ ok: false, error: 'bad-request' }, { status: 400, headers: NO_STORE })
    }

    const type = raw.type
    if (typeof type !== 'string' || !(SIGNAL_TYPES as readonly string[]).includes(type)) {
        return NextResponse.json({ ok: false, error: 'bad-type' }, { status: 400, headers: NO_STORE })
    }

    if (await signalLimiter.isBlocked(user.id)) {
        return NextResponse.json({ ok: false, error: 'rate-limited' }, { status: 429, headers: NO_STORE })
    }
    await signalLimiter.record(user.id)

    const isNewInvite = type === 'offer' && typeof raw.callId !== 'string'
    if (isNewInvite) {
        if (await inviteLimiter.isBlocked(user.id)) {
            return NextResponse.json({ ok: false, error: 'rate-limited' }, { status: 429, headers: NO_STORE })
        }
        await inviteLimiter.record(user.id)
    }

    const sig: Signal = {
        type: type as SignalType,
        callId: typeof raw.callId === 'string' ? raw.callId : undefined,
        callType: raw.callType === 'audio' || raw.callType === 'video' ? raw.callType : undefined,
        sdp:
            raw.sdp && typeof raw.sdp === 'object'
                ? (raw.sdp as Signal['sdp'])
                : undefined,
        candidate: raw.candidate,
    }

    const result = getCallHub().handle(user.id, peerId, sig)
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE })
}
