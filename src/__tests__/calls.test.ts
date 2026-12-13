import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mocks = vi.hoisted(() => ({
    getCurrentUser: vi.fn(),
    sendPushToMany: vi.fn(),
    canNotify: vi.fn(),
    prisma: {
        directMessage: { create: vi.fn(), deleteMany: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
        dmClear: { findUnique: vi.fn(), upsert: vi.fn() },
        dmDisguise: { findUnique: vi.fn() },
        dmDisguiseToken: { findFirst: vi.fn() },
        user: { findUnique: vi.fn() },
        userProfile: { findUnique: vi.fn() },
        $transaction: vi.fn(),
    },
}))

vi.mock('@/lib/prisma', () => ({ default: mocks.prisma }))
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }))
vi.mock('@/lib/push-scheduler', () => ({ sendPushToMany: mocks.sendPushToMany }))
vi.mock('@/lib/social-privacy', () => ({ canNotify: mocks.canNotify }))
vi.mock('@/lib/rate-limiter', () => ({
    createRateLimiter: () => ({ isBlocked: vi.fn().mockResolvedValue(false), record: vi.fn(), reset: vi.fn(), remainingSeconds: vi.fn() }),
}))

import { NextRequest } from 'next/server'
import { CallHub, RING_TIMEOUT_MS, type EndedInfo, type Signal } from '../lib/call-hub'
import { formatCallDuration, formatCallRecord } from '../lib/call-format'
import { INITIAL_CALL_STATE, describeMediaError, endedNotice, reduceCall, type CallUiState } from '../lib/call-state'
import { CF_TURN_ENDPOINT, DEFAULT_STUN_URL, createIceProvider } from '../lib/call-ice'
import { burnConversation, toMessageDto, type DmRow } from '../lib/dm-messages'

const A = 'user-a'
const B = 'user-b'
const C = 'user-c'
const OFFER: Signal = { type: 'offer', callType: 'audio', sdp: { type: 'offer', sdp: 'v=0 fake' } }

function setup(opts: ConstructorParameters<typeof CallHub>[0] = {}) {
    const ended: EndedInfo[] = []
    const busy: unknown[] = []
    const invites: unknown[] = []
    const hub = new CallHub({ ...opts, onEnded: i => ended.push(i), onBusy: i => busy.push(i), onInvite: i => invites.push(i) })
    return { hub, ended, busy, invites }
}

function resetGlobalHub() {
    const g = globalThis as { __gymCallHub?: CallHub; __gymCallSweep?: ReturnType<typeof setInterval> }
    g.__gymCallHub?.reset()
    if (g.__gymCallSweep) clearInterval(g.__gymCallSweep)
    delete g.__gymCallHub
    delete g.__gymCallSweep
}

beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T10:00:00Z'))
    vi.clearAllMocks()
    process.env.DM_ALLOWED_USER_IDS = `${A},${B}`
    delete process.env.CALL_RING_TIMEOUT_MS
    resetGlobalHub()
})

afterEach(() => {
    resetGlobalHub()
    vi.useRealTimers()
})

describe('call record formatting', () => {
    it('formats durations', () => {
        expect(formatCallDuration(0)).toBe('0:00')
        expect(formatCallDuration(45)).toBe('0:45')
        expect(formatCallDuration(192)).toBe('3:12')
        expect(formatCallDuration(3725)).toBe('1:02:05')
        expect(formatCallDuration(-5)).toBe('0:00')
        expect(formatCallDuration(Number.NaN)).toBe('0:00')
    })

    it('formats each result', () => {
        expect(formatCallRecord({ type: 'audio', result: 'completed', durationSec: 192 })).toBe('語音通話 3:12')
        expect(formatCallRecord({ type: 'video', result: 'completed', durationSec: 45 })).toBe('視訊通話 0:45')
        expect(formatCallRecord({ type: 'audio', result: 'missed', durationSec: 0 })).toBe('未接來電')
        expect(formatCallRecord({ type: 'video', result: 'rejected', durationSec: 0 })).toBe('已拒接')
        expect(formatCallRecord({ type: 'audio', result: 'cancelled', durationSec: 0 })).toBe('已取消')
        expect(formatCallRecord({ type: 'audio', result: 'busy', durationSec: 0 })).toBe('對方忙線')
    })

    it('has no emoji in any record text', () => {
        const emoji = /\p{Extended_Pictographic}/u
        for (const result of ['completed', 'missed', 'rejected', 'cancelled', 'busy'] as const) {
            expect(emoji.test(formatCallRecord({ type: 'video', result, durationSec: 5 }))).toBe(false)
        }
    })
})

describe('client call state machine', () => {
    const run = (state: CallUiState, ...actions: Parameters<typeof reduceCall>[1][]) => actions.reduce(reduceCall, state)

    it('caller: idle -> calling -> connecting -> in-call -> ended -> idle', () => {
        let s = reduceCall(INITIAL_CALL_STATE, { type: 'START', callType: 'video' })
        expect(s).toMatchObject({ phase: 'calling', role: 'caller', type: 'video' })
        s = run(s, { type: 'CALL_ID', callId: 'c1' }, { type: 'PEER_RINGING' })
        expect(s.peerRinging).toBe(true)
        s = reduceCall(s, { type: 'ACCEPTED' })
        expect(s.phase).toBe('connecting')
        s = reduceCall(s, { type: 'CONNECTED', at: 1000 })
        expect(s).toMatchObject({ phase: 'in-call', connectedAt: 1000 })
        s = reduceCall(s, { type: 'ENDED', notice: '通話結束' })
        expect(s.phase).toBe('ended')
        expect(reduceCall(s, { type: 'RESET' })).toEqual(INITIAL_CALL_STATE)
    })

    it('callee: idle -> ringing -> connecting', () => {
        const s = run(INITIAL_CALL_STATE, { type: 'INCOMING', callId: 'c1', callType: 'audio' }, { type: 'ACCEPTED' })
        expect(s).toMatchObject({ phase: 'connecting', role: 'callee', callId: 'c1' })
    })

    it('rejects illegal transitions', () => {
        const calling = reduceCall(INITIAL_CALL_STATE, { type: 'START', callType: 'audio' })
        expect(reduceCall(calling, { type: 'START', callType: 'video' })).toBe(calling)
        expect(reduceCall(calling, { type: 'INCOMING', callId: 'x', callType: 'audio' })).toBe(calling)
        expect(reduceCall(calling, { type: 'CONNECTED', at: 1 })).toBe(calling)
        expect(reduceCall(INITIAL_CALL_STATE, { type: 'ENDED', notice: null })).toBe(INITIAL_CALL_STATE)
        expect(reduceCall(INITIAL_CALL_STATE, { type: 'ACCEPTED' })).toBe(INITIAL_CALL_STATE)
        expect(reduceCall(calling, { type: 'RESET' })).toBe(calling)
    })

    it('words the ended notice per role', () => {
        expect(endedNotice('rejected', 'caller')).toBe('對方已拒接')
        expect(endedNotice('rejected', 'callee')).toBe('已拒接')
        expect(endedNotice('missed', 'callee')).toBe('未接來電')
        expect(endedNotice('busy', 'caller')).toBe('對方忙線中')
    })

    it('explains media errors in Chinese', () => {
        expect(describeMediaError(Object.assign(new Error('x'), { name: 'NotAllowedError' }))).toContain('權限')
        expect(describeMediaError(Object.assign(new Error('x'), { name: 'NotFoundError' }))).toContain('找不到')
        expect(describeMediaError(new Error('?'))).toContain('無法取得')
    })
})

describe('CallHub signalling', () => {
    it('runs a full call and records its duration', () => {
        const { hub, ended, invites } = setup()
        const r = hub.handle(A, B, OFFER)
        expect(r.status).toBe(200)
        const callId = r.body.callId as string
        expect(invites).toHaveLength(1)
        expect(hub.getCall()?.phase).toBe('ringing')

        expect(hub.handle(B, A, { type: 'ringing', callId }).status).toBe(200)
        expect(hub.getCall()?.ringAcked).toBe(true)
        expect(hub.handle(B, A, { type: 'accept', callId }).status).toBe(200)
        expect(hub.getCall()?.phase).toBe('connecting')
        expect(hub.handle(B, A, { type: 'answer', callId, sdp: { type: 'answer', sdp: 'v=0 ans' } }).status).toBe(200)
        expect(hub.handle(A, B, { type: 'ice', callId, candidate: { candidate: 'x' } }).status).toBe(200)
        hub.handle(A, B, { type: 'connected', callId })
        expect(hub.getCall()?.phase).toBe('in-call')

        vi.advanceTimersByTime(192_000)
        // Both clients keep their stream open (heartbeat), as they do in real life.
        hub.touch(A)
        hub.touch(B)
        expect(hub.handle(B, A, { type: 'hangup', callId }).status).toBe(200)
        expect(hub.getCall()).toBeNull()
        expect(ended).toHaveLength(1)
        expect(ended[0]).toMatchObject({ result: 'completed', durationSec: 192 })
        expect(ended[0].call).toMatchObject({ callerId: A, calleeId: B, type: 'audio' })
    })

    it('delivers events only to the other person, in order', () => {
        const { hub } = setup()
        const seenB: string[] = []
        const seenA: string[] = []
        hub.subscribe(B, e => seenB.push(e.type))
        hub.subscribe(A, e => seenA.push(e.type))
        const callId = hub.handle(A, B, OFFER).body.callId as string
        hub.handle(B, A, { type: 'accept', callId })
        hub.handle(B, A, { type: 'answer', callId, sdp: { type: 'answer', sdp: 'ans' } })
        expect(seenB).toEqual(['offer', 'accept'])
        expect(seenA).toEqual(['accept', 'answer'])
    })

    it('times out an unanswered call after exactly 30 seconds as missed', () => {
        expect(RING_TIMEOUT_MS).toBe(30_000)
        const { hub, ended } = setup()
        const events: string[] = []
        hub.subscribe(A, e => events.push(`A:${e.type}:${e.data?.result}`))
        hub.subscribe(B, e => events.push(`B:${e.type}:${e.data?.result}`))
        hub.handle(A, B, OFFER)
        vi.advanceTimersByTime(29_999)
        expect(hub.getCall()).not.toBeNull()
        vi.advanceTimersByTime(1)
        expect(hub.getCall()).toBeNull()
        expect(ended).toHaveLength(1)
        expect(ended[0]).toMatchObject({ result: 'missed', durationSec: 0 })
        expect(events).toContain('A:ended:missed')
        expect(events).toContain('B:ended:missed')
    })

    it('does not time out once the call is accepted', () => {
        const { hub, ended } = setup()
        const callId = hub.handle(A, B, OFFER).body.callId as string
        vi.advanceTimersByTime(20_000)
        hub.handle(B, A, { type: 'accept', callId })
        vi.advanceTimersByTime(25_000)
        expect(hub.getCall()).not.toBeNull()
        expect(ended).toHaveLength(0)
    })

    it('ends a call that never connects after the connect timeout', () => {
        const { hub, ended } = setup()
        const callId = hub.handle(A, B, OFFER).body.callId as string
        hub.handle(B, A, { type: 'accept', callId })
        vi.advanceTimersByTime(45_000)
        expect(ended[0]).toMatchObject({ result: 'cancelled' })
    })

    it('answers busy when a call is already running', () => {
        const { hub, busy, ended } = setup()
        hub.handle(A, B, OFFER)
        const r = hub.handle(B, A, { ...OFFER, callType: 'video' })
        expect(r.status).toBe(409)
        expect(r.body).toMatchObject({ ok: false, busy: true })
        expect(busy).toEqual([{ userId: B, peerId: A, callType: 'video' }])
        expect(hub.getCall()?.callerId).toBe(A)
        expect(ended).toHaveLength(0)
        expect(hub.handle(A, B, OFFER).body.busy).toBe(true)
    })

    it('reject, cancel and early hangup give the right results', () => {
        const a = setup()
        let id = a.hub.handle(A, B, OFFER).body.callId as string
        a.hub.handle(B, A, { type: 'reject', callId: id })
        expect(a.ended[0].result).toBe('rejected')

        const b = setup()
        id = b.hub.handle(A, B, OFFER).body.callId as string
        b.hub.handle(A, B, { type: 'cancel', callId: id })
        expect(b.ended[0].result).toBe('cancelled')

        const c = setup()
        id = c.hub.handle(A, B, OFFER).body.callId as string
        c.hub.handle(B, A, { type: 'hangup', callId: id })
        expect(c.ended[0].result).toBe('rejected')
    })

    it('refuses signals from the wrong role or for a stale call', () => {
        const { hub } = setup()
        const callId = hub.handle(A, B, OFFER).body.callId as string
        expect(hub.handle(A, B, { type: 'accept', callId }).status).toBe(409)
        expect(hub.handle(B, A, { type: 'cancel', callId }).status).toBe(409)
        expect(hub.handle(B, A, { type: 'accept', callId: 'nope' }).status).toBe(409)
        expect(hub.handle(C, A, { type: 'hangup', callId }).status).toBe(409)
        expect(hub.getCall()).not.toBeNull()
    })

    it('validates SDP and candidate size', () => {
        const { hub } = setup()
        expect(hub.handle(A, B, { type: 'offer', callType: 'audio' }).status).toBe(400)
        expect(hub.handle(A, B, { type: 'offer', callType: 'audio', sdp: { type: 'offer', sdp: 'x'.repeat(20_001) } }).status).toBe(400)
        expect(hub.handle(A, B, { type: 'offer', callType: 'bogus' as never, sdp: OFFER.sdp }).status).toBe(400)
        const callId = hub.handle(A, B, OFFER).body.callId as string
        expect(hub.handle(A, B, { type: 'ice', callId, candidate: { c: 'y'.repeat(3000) } }).status).toBe(400)
    })

    it('replays what a reconnecting client missed', () => {
        const { hub } = setup()
        const callId = hub.handle(A, B, OFFER).body.callId as string
        const fresh = hub.replay(B, null)
        expect(fresh.map(e => e.type)).toEqual(['offer'])
        hub.handle(A, B, { type: 'ice', callId, candidate: { n: 1 } })
        expect(hub.replay(B, fresh[0].seq).map(e => e.type)).toEqual(['ice'])
        expect(hub.replay(A, null)).toEqual([])
    })

    it('allows an ICE restart offer inside a live call without calling it busy', () => {
        const { hub, busy } = setup()
        const seen: unknown[] = []
        hub.subscribe(B, e => seen.push(e.data?.renegotiate))
        const callId = hub.handle(A, B, OFFER).body.callId as string
        hub.handle(B, A, { type: 'accept', callId })
        const r = hub.handle(A, B, { ...OFFER, callId })
        expect(r.status).toBe(200)
        expect(busy).toHaveLength(0)
        expect(seen).toContain(true)
    })

    it('frees a call nobody is attached to any more', () => {
        const { hub, ended } = setup({ connectTimeoutMs: 10 * 60_000 })
        const callId = hub.handle(A, B, OFFER).body.callId as string
        hub.handle(B, A, { type: 'accept', callId })
        vi.advanceTimersByTime(50_000)
        hub.sweepStale()
        expect(hub.getCall()).not.toBeNull()
        vi.advanceTimersByTime(20_000)
        hub.sweepStale()
        expect(hub.getCall()).toBeNull()
        expect(ended).toHaveLength(1)
    })
})

describe('call service wiring', () => {
    const loadService = () => import('../lib/call-service')

    it('writes a read call record and never sends a message push', async () => {
        mocks.prisma.directMessage.create.mockResolvedValue({})
        const { getCallHub } = await loadService()
        const hub = getCallHub()
        hub.handle(A, B, OFFER)
        vi.advanceTimersByTime(30_000)
        expect(mocks.prisma.directMessage.create).toHaveBeenCalledTimes(1)
        const data = mocks.prisma.directMessage.create.mock.calls[0][0].data
        expect(data).toMatchObject({ senderId: A, receiverId: B, kind: 'call', callType: 'audio', callResult: 'missed', callDurationSec: 0, body: '' })
        expect(data.readAt).toBeInstanceOf(Date)
        expect(mocks.sendPushToMany).not.toHaveBeenCalledWith(expect.anything(), '新訊息', expect.anything(), 'dm')
    })

    it('records a busy attempt for the person who tried', async () => {
        mocks.prisma.directMessage.create.mockResolvedValue({})
        const { getCallHub } = await loadService()
        const hub = getCallHub()
        hub.handle(A, B, OFFER)
        hub.handle(B, A, { ...OFFER, callType: 'video' })
        expect(mocks.prisma.directMessage.create.mock.calls[0][0].data).toMatchObject({ senderId: B, receiverId: A, callResult: 'busy', callType: 'video' })
    })

    it('honours the test-only ring timeout override', async () => {
        process.env.CALL_RING_TIMEOUT_MS = '2000'
        mocks.prisma.directMessage.create.mockResolvedValue({})
        const { getCallHub } = await loadService()
        const hub = getCallHub()
        hub.handle(A, B, OFFER)
        vi.advanceTimersByTime(2000)
        expect(hub.getCall()).toBeNull()
    })

    it('pushes "name calls" with an empty body when the app did not ack ringing', async () => {
        mocks.canNotify.mockResolvedValue(true)
        // The callee's own alias for the caller is what the notice shows; with an alias the caller's real name is never read.
        mocks.prisma.user.findUnique.mockResolvedValue({ name: '王小明', profile: { displayName: '王小明' } })
        mocks.prisma.userProfile.findUnique.mockResolvedValue({ dmPeerAlias: '阿宏' })
        mocks.prisma.directMessage.create.mockResolvedValue({})
        const { getCallHub, PUSH_DELAY_MS } = await loadService()
        getCallHub().handle(A, B, OFFER)
        await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS + 10)
        expect(mocks.sendPushToMany).toHaveBeenCalledWith([B], '阿宏 來電', '', 'call')
        expect(JSON.stringify(mocks.sendPushToMany.mock.calls)).not.toContain('王小明')
    })

    it('callee without an alias sees the caller\'s normal name in the call push', async () => {
        mocks.canNotify.mockResolvedValue(true)
        mocks.prisma.user.findUnique.mockResolvedValue({ name: '帳號甲', profile: { displayName: ' 王小明 ' } })
        mocks.prisma.userProfile.findUnique.mockResolvedValue({ dmPeerAlias: null })
        mocks.prisma.directMessage.create.mockResolvedValue({})
        const { getCallHub, PUSH_DELAY_MS } = await loadService()
        getCallHub().handle(A, B, OFFER)
        await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS + 10)
        expect(mocks.sendPushToMany).toHaveBeenCalledWith([B], '王小明 來電', '', 'call')
        expect(mocks.prisma.user.findUnique.mock.calls[0][0].where).toEqual({ id: A })
    })

    it('uses the video title for video calls', async () => {
        mocks.canNotify.mockResolvedValue(true)
        mocks.prisma.user.findUnique.mockResolvedValue({ name: '帳號甲', profile: null })
        mocks.prisma.userProfile.findUnique.mockResolvedValue(null)
        const { getCallHub, PUSH_DELAY_MS } = await loadService()
        getCallHub().handle(A, B, { ...OFFER, callType: 'video' })
        await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS + 10)
        expect(mocks.sendPushToMany).toHaveBeenCalledWith([B], '帳號甲 視訊來電', '', 'call')
    })

    it('does not push when a visible app already acked ringing', async () => {
        mocks.canNotify.mockResolvedValue(true)
        const { getCallHub, PUSH_DELAY_MS } = await loadService()
        const hub = getCallHub()
        const callId = hub.handle(A, B, OFFER).body.callId as string
        hub.handle(B, A, { type: 'ringing', callId })
        await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS + 10)
        expect(mocks.sendPushToMany).not.toHaveBeenCalled()
    })

    it('does not push when social notifications are off', async () => {
        mocks.canNotify.mockResolvedValue(false)
        const { getCallHub, PUSH_DELAY_MS } = await loadService()
        getCallHub().handle(A, B, OFFER)
        await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS + 10)
        expect(mocks.sendPushToMany).not.toHaveBeenCalled()
    })

    it('ignores dmNotify: the profile switch is never read for calls', async () => {
        mocks.canNotify.mockResolvedValue(true)
        mocks.prisma.userProfile.findUnique.mockResolvedValue({ dmNotify: false })
        mocks.prisma.user.findUnique.mockResolvedValue({ name: 'x', profile: null })
        const { getCallHub, PUSH_DELAY_MS } = await loadService()
        getCallHub().handle(A, B, OFFER)
        await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS + 10)
        expect(mocks.sendPushToMany).toHaveBeenCalledTimes(1)
        // Only the alias column is read; the dmNotify switch never is.
        for (const call of mocks.prisma.userProfile.findUnique.mock.calls) expect(call[0].select).toEqual({ dmPeerAlias: true })
        expect(JSON.stringify(mocks.prisma.user.findUnique.mock.calls)).not.toContain('avatar')
    })
})

describe('call APIs hide from everyone outside the whitelist', () => {
    const req = (path: string, init?: RequestInit) => new NextRequest(`http://localhost${path}`, init as never)
    const json = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })

    it.each([
        ['anonymous', null],
        ['third user', { id: C, name: '丙' }],
    ])('%s gets 404 from signal, events and ice', async (_label, user) => {
        mocks.getCurrentUser.mockResolvedValue(user)
        const signal = await import('../app/api/messages/call/signal/route')
        const events = await import('../app/api/messages/call/events/route')
        const ice = await import('../app/api/messages/call/ice/route')
        expect((await signal.POST(req('/api/messages/call/signal', json(OFFER)))).status).toBe(404)
        expect((await events.GET(req('/api/messages/call/events'))).status).toBe(404)
        expect((await events.GET(req('/api/messages/call/events?poll=1'))).status).toBe(404)
        expect((await ice.GET()).status).toBe(404)
    })

    it('whitelisted user can signal; the other whitelisted user receives it by polling', async () => {
        const signal = await import('../app/api/messages/call/signal/route')
        const events = await import('../app/api/messages/call/events/route')
        mocks.getCurrentUser.mockResolvedValue({ id: A, name: '甲' })
        const res = await signal.POST(req('/api/messages/call/signal', json(OFFER)))
        expect(res.status).toBe(200)
        mocks.getCurrentUser.mockResolvedValue({ id: B, name: '乙' })
        const polled = await (await events.GET(req('/api/messages/call/events?poll=1'))).json()
        expect(polled.events).toHaveLength(1)
        expect(polled.events[0]).toMatchObject({ type: 'offer', callType: 'audio', from: A })
    })

    it('rejects an unknown signal type and a body that is not JSON', async () => {
        const signal = await import('../app/api/messages/call/signal/route')
        mocks.getCurrentUser.mockResolvedValue({ id: A, name: '甲' })
        expect((await signal.POST(req('/api/messages/call/signal', json({ type: 'explode' })))).status).toBe(400)
        expect((await signal.POST(req('/api/messages/call/signal', { method: 'POST', body: 'not json' }))).status).toBe(400)
    })

    it('SSE is a live stream with the headers Cloudflare needs, heartbeats, and relays signals', async () => {
        const events = await import('../app/api/messages/call/events/route')
        mocks.getCurrentUser.mockResolvedValue({ id: B, name: '乙' })
        const ac = new AbortController()
        const res = await events.GET(new NextRequest('http://localhost/api/messages/call/events', { signal: ac.signal }))
        expect(res.status).toBe(200)
        expect(res.headers.get('content-type')).toContain('text/event-stream')
        expect(res.headers.get('cache-control')).toBe('no-cache, no-transform')
        expect(res.headers.get('x-accel-buffering')).toBe('no')
        const reader = res.body!.getReader()
        const dec = new TextDecoder()
        expect(dec.decode((await reader.read()).value)).toContain(': connected')
        await vi.advanceTimersByTimeAsync(15_000)
        expect(dec.decode((await reader.read()).value)).toContain(': hb')
        const hub = (await import('../lib/call-service')).getCallHub()
        hub.handle(A, B, OFFER)
        expect(dec.decode((await reader.read()).value)).toMatch(/^id: \d+\nevent: call\ndata: \{/)
        ac.abort()
    })
})

describe('ICE server endpoint logic', () => {
    const okResponse = (body: unknown) => ({ ok: true, status: 201, json: async () => body }) as Response

    it('returns STUN only when no Cloudflare TURN env is set, without calling out', async () => {
        const fetchFn = vi.fn()
        const get = createIceProvider({ env: {}, fetchFn })
        expect(await get()).toEqual({ iceServers: [{ urls: DEFAULT_STUN_URL }], ttl: 0, turn: false })
        expect(fetchFn).not.toHaveBeenCalled()
    })

    it('returns STUN only when just one of the two vars is set', async () => {
        const fetchFn = vi.fn()
        expect((await createIceProvider({ env: { CF_TURN_KEY_ID: 'abc' }, fetchFn })()).turn).toBe(false)
        expect((await createIceProvider({ env: { CF_TURN_API_TOKEN: 'tok' }, fetchFn })()).turn).toBe(false)
        expect(fetchFn).not.toHaveBeenCalled()
    })

    it('asks Cloudflare for a 1 hour credential and passes the servers through', async () => {
        const fetchFn = vi.fn().mockResolvedValue(
            okResponse({
                iceServers: [
                    { urls: ['stun:stun.cloudflare.com:3478'] },
                    { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:5349?transport=tcp'], username: 'u1', credential: 'c1' },
                ],
            }),
        )
        const get = createIceProvider({ env: { CF_TURN_KEY_ID: 'key_123', CF_TURN_API_TOKEN: 'SECRET-TOKEN' }, fetchFn })
        const result = await get()
        expect(result.turn).toBe(true)
        expect(result.ttl).toBe(3600)
        expect(result.iceServers).toHaveLength(2)
        const [url, init] = fetchFn.mock.calls[0]
        expect(url).toBe(`${CF_TURN_ENDPOINT}/key_123/credentials/generate-ice-servers`)
        expect(init.method).toBe('POST')
        expect(init.headers.Authorization).toBe('Bearer SECRET-TOKEN')
        expect(JSON.parse(init.body)).toEqual({ ttl: 3600 })
        expect(JSON.stringify(result)).not.toContain('SECRET-TOKEN')
    })

    it('falls back to STUN, quietly and without leaking the token, when Cloudflare fails', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const env = { CF_TURN_KEY_ID: 'key_123', CF_TURN_API_TOKEN: 'SECRET-TOKEN' }
        const failing = createIceProvider({ env, fetchFn: vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) } as Response) })
        expect((await failing()).turn).toBe(false)
        const throwing = createIceProvider({ env, fetchFn: vi.fn().mockRejectedValue(new Error('network SECRET-TOKEN')) })
        expect((await throwing()).iceServers).toEqual([{ urls: DEFAULT_STUN_URL }])
        const empty = createIceProvider({ env, fetchFn: vi.fn().mockResolvedValue(okResponse({ iceServers: [] })) })
        expect((await empty()).turn).toBe(false)
        expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET-TOKEN')
        warn.mockRestore()
    })

    it('refuses a key id that is not a plain id', async () => {
        const fetchFn = vi.fn()
        const get = createIceProvider({ env: { CF_TURN_KEY_ID: '../evil', CF_TURN_API_TOKEN: 't' }, fetchFn })
        expect((await get()).turn).toBe(false)
        expect(fetchFn).not.toHaveBeenCalled()
    })

    it('reuses credentials for half their lifetime', async () => {
        let t = 1_000_000
        const fetchFn = vi.fn().mockResolvedValue(okResponse({ iceServers: [{ urls: ['turn:x'], username: 'u', credential: 'c' }] }))
        const get = createIceProvider({ env: { CF_TURN_KEY_ID: 'k', CF_TURN_API_TOKEN: 't' }, fetchFn, now: () => t })
        await get()
        t += 1_000_000
        await get()
        expect(fetchFn).toHaveBeenCalledTimes(1)
        t += 1_000_000
        await get()
        expect(fetchFn).toHaveBeenCalledTimes(2)
    })

    it('the ice route returns only iceServers and ttl to a whitelisted user', async () => {
        const ice = await import('../app/api/messages/call/ice/route')
        mocks.getCurrentUser.mockResolvedValue({ id: A, name: '甲' })
        const res = await ice.GET()
        expect(res.status).toBe(200)
        const body = await res.json()
        expect(Object.keys(body).sort()).toEqual(['iceServers', 'ttl'])
        expect(body.iceServers[0].urls).toBe(DEFAULT_STUN_URL)
    })
})

describe('call records and the chat', () => {
    const base: DmRow = {
        id: 'r1', senderId: A, body: '', imageMime: null, ephemeral: false, readAt: new Date('2026-12-12T10:00:00Z'),
        createdAt: new Date('2026-12-12T10:00:00Z'), isReply: false, replyToId: null, replyTo: null,
    }

    it('maps a call row to a call dto and leaves normal rows as text', () => {
        const dto = toMessageDto({ ...base, kind: 'call', callType: 'video', callResult: 'completed', callDurationSec: 45 }, B)
        expect(dto).toMatchObject({ kind: 'call', call: { type: 'video', result: 'completed', durationSec: 45 } })
        expect(toMessageDto({ ...base, body: 'hi' }, A)).toMatchObject({ kind: 'text', call: null })
        expect(toMessageDto({ ...base, kind: 'call', callType: 'zzz', callResult: 'completed' }, A).kind).toBe('text')
    })

    it('burning hard-deletes by min clear point with no kind filter, so call records go too', async () => {
        const deleteMany = vi.fn().mockResolvedValue({ count: 3 })
        const t1 = new Date('2026-12-12T10:00:00Z'), t2 = new Date('2026-12-12T11:00:00Z')
        const findUnique = vi.fn(async ({ where }: { where: { userId: string } }) => ({ clearedAt: where.userId === A ? t2 : t1 }))
        const prisma = { $transaction: async (fn: (tx: unknown) => unknown) => fn({ dmClear: { upsert: vi.fn(), findUnique }, directMessage: { deleteMany } }) }
        await burnConversation(prisma as never, A, B, t2)
        const where = deleteMany.mock.calls[0][0].where
        expect(where).toEqual({ createdAt: { lte: t1 }, OR: [{ senderId: A, receiverId: B }, { senderId: B, receiverId: A }] })
        expect(JSON.stringify(where)).not.toContain('kind')
    })

    it('a call record cannot be quoted: the reply lookup only matches text rows', async () => {
        const route = await import('../app/api/messages/route')
        mocks.getCurrentUser.mockResolvedValue({ id: A, name: '甲' })
        mocks.prisma.directMessage.findFirst.mockResolvedValue(null)
        mocks.prisma.directMessage.create.mockResolvedValue({ ...base, id: 'm9', body: 'x', isReply: true })
        const res = await route.POST(
            new NextRequest('http://localhost/api/messages', { method: 'POST', body: JSON.stringify({ body: 'x', replyToId: 'call-record-id' }), headers: { 'Content-Type': 'application/json' } }),
        )
        expect(res.status).toBe(201)
        expect(mocks.prisma.directMessage.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'call-record-id', kind: { not: 'call' } })
        expect(mocks.prisma.directMessage.create.mock.calls[0][0].data.replyToId).toBeNull()
    })
})
