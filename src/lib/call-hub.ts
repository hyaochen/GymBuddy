import { isCallType, type CallResult, type CallType } from '@/lib/call-format'

/**
 * Signalling hub for 1:1 calls. Single Node process, in-memory only:
 * with more than one app instance this has to move to Redis pub/sub (or sticky routing),
 * because the two people could land on different instances and never see each other.
 * Media never touches the server (WebRTC peer to peer); SDP and ICE are relayed and never logged.
 */

export const RING_TIMEOUT_MS = 30_000
export const CONNECT_TIMEOUT_MS = 45_000
export const STALE_MS = 60_000
export const EVENT_TTL_MS = 120_000
export const EVENT_CAP = 200
export const SDP_MAX_CHARS = 20_000
export const CANDIDATE_MAX_CHARS = 2_000

export type SignalType = 'offer' | 'answer' | 'ice' | 'ringing' | 'accept' | 'reject' | 'hangup' | 'cancel' | 'connected'
export const SIGNAL_TYPES: readonly SignalType[] = ['offer', 'answer', 'ice', 'ringing', 'accept', 'reject', 'hangup', 'cancel', 'connected']

export interface SdpPayload { type: 'offer' | 'answer'; sdp: string }

export interface Signal {
    type: SignalType
    callId?: string
    callType?: CallType
    sdp?: SdpPayload
    candidate?: unknown
}

export type ServerPhase = 'ringing' | 'connecting' | 'in-call'

export interface ActiveCall {
    id: string
    callerId: string
    calleeId: string
    type: CallType
    phase: ServerPhase
    createdAt: number
    acceptedAt: number | null
    connectedAt: number | null
    ringAcked: boolean
    /**
     * The callee is in disguise mode and locked: nothing is ever delivered to them (no ring, no push),
     * while the caller sees an ordinary unanswered call that ends as "missed" after the ring timeout.
     */
    silent: boolean
}

export interface HandleOptions {
    /** Only used for a new invite: the callee must not be told about it. */
    silentCallee?: boolean
}

export type CallEventType = 'offer' | 'answer' | 'ice' | 'ringing' | 'accept' | 'ended'

export interface CallEvent {
    seq: number
    callId: string
    type: CallEventType
    from: string
    to: string
    ts: number
    data?: Record<string, unknown>
}

export interface EndedInfo {
    call: ActiveCall
    result: CallResult
    durationSec: number
}

export interface BusyInfo { userId: string; peerId: string; callType: CallType }

export interface HubHooks {
    onInvite?: (call: ActiveCall) => void
    onEnded?: (info: EndedInfo) => void
    onBusy?: (info: BusyInfo) => void
}

export interface HubOptions extends HubHooks {
    ringTimeoutMs?: number
    connectTimeoutMs?: number
    staleMs?: number
    idGen?: () => string
}

export interface HandleResult {
    status: number
    body: Record<string, unknown>
}

type Listener = (ev: CallEvent) => void

const ok = (extra: Record<string, unknown> = {}): HandleResult => ({ status: 200, body: { ok: true, ...extra } })
const bad = (status: number, error: string, extra: Record<string, unknown> = {}): HandleResult => ({ status, body: { ok: false, error, ...extra } })

function defaultId(): string {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

export class CallHub {
    private active: ActiveCall | null = null
    private seq = 0
    private listeners = new Map<string, Set<Listener>>()
    private queues = new Map<string, CallEvent[]>()
    private lastSeen = new Map<string, number>()
    private ringTimer: ReturnType<typeof setTimeout> | null = null
    private connectTimer: ReturnType<typeof setTimeout> | null = null
    private readonly ringMs: number
    private readonly connectMs: number
    private readonly staleMs: number
    private readonly idGen: () => string

    constructor(private readonly opts: HubOptions = {}) {
        this.ringMs = opts.ringTimeoutMs ?? RING_TIMEOUT_MS
        this.connectMs = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS
        this.staleMs = opts.staleMs ?? STALE_MS
        this.idGen = opts.idGen ?? defaultId
    }

    getCall(): ActiveCall | null {
        return this.active
    }

    touch(userId: string): void {
        this.lastSeen.set(userId, Date.now())
    }

    subscribe(userId: string, fn: Listener): () => void {
        let set = this.listeners.get(userId)
        if (!set) {
            set = new Set()
            this.listeners.set(userId, set)
        }
        set.add(fn)
        this.touch(userId)
        return () => {
            set!.delete(fn)
            if (set!.size === 0) this.listeners.delete(userId)
            this.touch(userId)
        }
    }

    /** Is this person on the live call and allowed to see its signalling? A silent callee is not. */
    isParticipant(userId: string): boolean {
        const call = this.active
        if (!call) return false
        return call.callerId === userId || (call.calleeId === userId && !call.silent)
    }

    hasSubscriber(userId: string): boolean {
        return (this.listeners.get(userId)?.size ?? 0) > 0
    }

    /**
     * Events a (re)connecting client has not seen. With a last id: everything newer.
     * Fresh page: only what belongs to the call that is currently alive.
     */
    replay(userId: string, lastId: number | null): CallEvent[] {
        this.prune()
        const q = this.queues.get(userId) ?? []
        if (lastId !== null && Number.isFinite(lastId)) return q.filter(e => e.seq > lastId)
        const id = this.active?.id
        return id ? q.filter(e => e.callId === id) : []
    }

    handle(userId: string, peerId: string, sig: Signal, opts: HandleOptions = {}): HandleResult {
        this.touch(userId)
        this.sweepStale()
        if (sig.type === 'offer') return this.onOffer(userId, peerId, sig, opts)

        const call = this.active
        if (!call || !sig.callId || sig.callId !== call.id) return bad(409, 'no-call')
        const isCaller = call.callerId === userId
        const isCallee = call.calleeId === userId && !call.silent
        if (!isCaller && !isCallee) return bad(409, 'no-call')
        const other = isCaller ? call.calleeId : call.callerId

        switch (sig.type) {
            case 'ringing':
                if (!isCallee || call.phase !== 'ringing') return bad(409, 'bad-state')
                call.ringAcked = true
                this.emit(call, 'ringing', userId, other)
                return ok()
            case 'accept':
                if (!isCallee || call.phase !== 'ringing') return bad(409, 'bad-state')
                call.phase = 'connecting'
                call.acceptedAt = Date.now()
                this.clearRing()
                this.connectTimer = setTimeout(() => {
                    if (this.active?.id === call.id && call.phase === 'connecting') this.end(call, 'cancelled')
                }, this.connectMs)
                this.emit(call, 'accept', userId, call.callerId)
                // The callee's other open tabs learn the call was taken (from === self).
                this.emit(call, 'accept', userId, call.calleeId)
                return ok()
            case 'answer':
                if (!isCallee || call.phase === 'ringing' || !sig.sdp) return bad(409, 'bad-state')
                if (!this.sdpOk(sig.sdp, 'answer')) return bad(400, 'bad-sdp')
                this.emit(call, 'answer', userId, call.callerId, { sdp: sig.sdp })
                return ok()
            case 'ice':
                if (sig.candidate === undefined) return bad(400, 'bad-candidate')
                if (JSON.stringify(sig.candidate ?? null).length > CANDIDATE_MAX_CHARS) return bad(400, 'bad-candidate')
                this.emit(call, 'ice', userId, other, { candidate: sig.candidate })
                return ok()
            case 'connected':
                if (call.phase === 'connecting') {
                    call.phase = 'in-call'
                    call.connectedAt = Date.now()
                    this.clearConnect()
                }
                return ok()
            case 'reject':
                if (!isCallee || call.phase !== 'ringing') return bad(409, 'bad-state')
                this.end(call, 'rejected')
                return ok()
            case 'cancel':
                if (!isCaller || call.phase !== 'ringing') return bad(409, 'bad-state')
                this.end(call, 'cancelled')
                return ok()
            case 'hangup':
                if (call.phase === 'ringing') this.end(call, isCaller ? 'cancelled' : 'rejected')
                else this.end(call, call.connectedAt !== null ? 'completed' : 'cancelled')
                return ok()
            default:
                return bad(400, 'bad-type')
        }
    }

    /** End calls nobody is attached to any more, so one crashed client cannot make every later call "busy". */
    sweepStale(): void {
        const call = this.active
        if (!call) return
        const now = Date.now()
        const seen = Math.max(this.lastSeen.get(call.callerId) ?? 0, this.lastSeen.get(call.calleeId) ?? 0)
        if (now - seen > this.staleMs) {
            this.end(call, call.connectedAt !== null ? 'completed' : call.phase === 'ringing' ? 'missed' : 'cancelled')
        }
        this.prune()
    }

    private onOffer(userId: string, peerId: string, sig: Signal, opts: HandleOptions): HandleResult {
        if (!sig.sdp || !this.sdpOk(sig.sdp, 'offer')) return bad(400, 'bad-sdp')
        const call = this.active

        // ICE restart: the caller renegotiates inside the live call.
        if (call && sig.callId && sig.callId === call.id && call.callerId === userId && call.phase !== 'ringing') {
            this.emit(call, 'offer', userId, call.calleeId, { callType: call.type, sdp: sig.sdp, renegotiate: true })
            return ok({ callId: call.id })
        }

        if (!isCallType(sig.callType)) return bad(400, 'bad-type')

        if (call) {
            this.opts.onBusy?.({ userId, peerId, callType: sig.callType })
            return bad(409, 'busy', { busy: true })
        }

        const created: ActiveCall = {
            id: this.idGen(),
            callerId: userId,
            calleeId: peerId,
            type: sig.callType,
            phase: 'ringing',
            createdAt: Date.now(),
            acceptedAt: null,
            connectedAt: null,
            ringAcked: false,
            silent: opts.silentCallee === true,
        }
        this.active = created
        this.ringTimer = setTimeout(() => {
            if (this.active?.id === created.id && created.phase === 'ringing') this.end(created, 'missed')
        }, this.ringMs)
        this.emit(created, 'offer', userId, peerId, { callType: created.type, sdp: sig.sdp })
        if (!created.silent) this.opts.onInvite?.(created)
        return ok({ callId: created.id })
    }

    private sdpOk(sdp: SdpPayload, kind: 'offer' | 'answer'): boolean {
        return !!sdp && sdp.type === kind && typeof sdp.sdp === 'string' && sdp.sdp.length > 0 && sdp.sdp.length <= SDP_MAX_CHARS
    }

    private end(call: ActiveCall, result: CallResult): void {
        if (this.active?.id !== call.id) return
        this.clearRing()
        this.clearConnect()
        this.active = null
        const durationSec = result === 'completed' && call.connectedAt !== null ? Math.max(0, Math.round((Date.now() - call.connectedAt) / 1000)) : 0
        const data = { result, durationSec }
        this.emit(call, 'ended', call.callerId, call.calleeId, data)
        this.emit(call, 'ended', call.calleeId, call.callerId, data)
        try {
            this.opts.onEnded?.({ call, result, durationSec })
        } catch {
            // a failing record write must never break signalling
        }
    }

    private emit(call: ActiveCall, type: CallEventType, from: string, to: string, data?: Record<string, unknown>): void {
        // A silent callee never hears about the call, not even that it ended.
        if (call.silent && to === call.calleeId) return
        const ev: CallEvent = { seq: ++this.seq, callId: call.id, type, from, to, ts: Date.now(), data }
        let q = this.queues.get(to)
        if (!q) {
            q = []
            this.queues.set(to, q)
        }
        q.push(ev)
        if (q.length > EVENT_CAP) q.splice(0, q.length - EVENT_CAP)
        const set = this.listeners.get(to)
        if (set) for (const fn of Array.from(set)) {
            try {
                fn(ev)
            } catch {
                // one broken stream must not stop the others
            }
        }
    }

    private prune(): void {
        const cutoff = Date.now() - EVENT_TTL_MS
        for (const [uid, q] of this.queues) {
            const kept = q.filter(e => e.ts >= cutoff)
            if (kept.length === 0) this.queues.delete(uid)
            else if (kept.length !== q.length) this.queues.set(uid, kept)
        }
    }

    private clearRing(): void {
        if (this.ringTimer) clearTimeout(this.ringTimer)
        this.ringTimer = null
    }

    private clearConnect(): void {
        if (this.connectTimer) clearTimeout(this.connectTimer)
        this.connectTimer = null
    }

    /** Test helper: drop everything. */
    reset(): void {
        this.clearRing()
        this.clearConnect()
        this.active = null
        this.queues.clear()
        this.listeners.clear()
        this.lastSeen.clear()
    }
}
