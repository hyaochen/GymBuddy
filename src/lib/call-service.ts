import prisma from '@/lib/prisma'
import { sendPushToMany } from '@/lib/push-scheduler'
import { canNotify } from '@/lib/social-privacy'
import { isDisguised } from '@/lib/dm-disguise'
import { NEUTRAL_PUSH_BODY, NEUTRAL_PUSH_TITLE } from '@/lib/dm-neutral-push'
import { CallHub, RING_TIMEOUT_MS, type ActiveCall, type BusyInfo, type EndedInfo } from '@/lib/call-hub'

/** The app has no fixed push-delay requirement; give a visible client a moment to ack before pushing. */
export const PUSH_DELAY_MS = 3000

function ringTimeoutFromEnv(): number {
    // Test-only override (never set in compose). Production value is always 30 seconds.
    const raw = process.env.CALL_RING_TIMEOUT_MS
    if (raw && /^\d{3,6}$/.test(raw)) return Number(raw)
    return RING_TIMEOUT_MS
}

async function displayNameOf(userId: string): Promise<string> {
    const u = await prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, profile: { select: { displayName: true } } },
    })
    return u?.profile?.displayName?.trim() || u?.name || '對方'
}

async function pushIncoming(call: ActiveCall): Promise<void> {
    try {
        // Call pushes ignore dmNotify (owner decision) but honour the social switch.
        if (!(await canNotify(call.calleeId))) return
        if (await isDisguised(call.calleeId)) {
            // Unlocked on some device but not looking at the app: still nothing identifying in the notice.
            await sendPushToMany([call.calleeId], NEUTRAL_PUSH_TITLE, NEUTRAL_PUSH_BODY, 'call')
            return
        }
        const who = await displayNameOf(call.callerId)
        const title = call.type === 'video' ? `${who} 視訊來電` : `${who} 來電`
        await sendPushToMany([call.calleeId], title, '', 'call')
    } catch {
        // push is best effort and must say nothing about the call
    }
}

async function writeRecord(
    senderId: string,
    receiverId: string,
    callType: 'audio' | 'video',
    result: string,
    durationSec: number,
): Promise<void> {
    try {
        await prisma.directMessage.create({
            data: {
                senderId,
                receiverId,
                kind: 'call',
                body: '',
                callType,
                callResult: result,
                callDurationSec: durationSec,
                // System rows never count as unread.
                readAt: new Date(),
            },
        })
    } catch {
        // losing a record is better than breaking the call
    }
}

function onEnded(info: EndedInfo): void {
    void writeRecord(info.call.callerId, info.call.calleeId, info.call.type, info.result, info.durationSec)
}

function onBusy(info: BusyInfo): void {
    void writeRecord(info.userId, info.peerId, info.callType, 'busy', 0)
}

function onInvite(call: ActiveCall): void {
    const t = setTimeout(() => {
        const live = getCallHub().getCall()
        if (live && live.id === call.id && live.phase === 'ringing' && !live.ringAcked) void pushIncoming(call)
    }, PUSH_DELAY_MS)
    t.unref?.()
}

const g = globalThis as unknown as { __gymCallHub?: CallHub; __gymCallSweep?: ReturnType<typeof setInterval> }

/** One hub per process, shared by every route bundle through globalThis. */
export function getCallHub(): CallHub {
    if (!g.__gymCallHub) {
        g.__gymCallHub = new CallHub({ ringTimeoutMs: ringTimeoutFromEnv(), onInvite, onEnded, onBusy })
        g.__gymCallSweep = setInterval(() => g.__gymCallHub?.sweepStale(), 15_000)
        g.__gymCallSweep.unref?.()
    }
    return g.__gymCallHub
}
