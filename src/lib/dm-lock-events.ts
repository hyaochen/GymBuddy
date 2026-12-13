/** Window events that tell the rest of the client (calls) when the chat locks or unlocks. */
export const DM_LOCKED_EVENT = 'gymbuddy:dm-locked'
export const DM_UNLOCKED_EVENT = 'gymbuddy:dm-unlocked'

/** Idle time (no touch, key, scroll or mouse move) after which an unlocked chat locks itself. */
export const DM_IDLE_LOCK_MS = 3 * 60 * 1000
/** How often an unlocked, active client tells the server it is still there (server TTL is 10 minutes). */
export const DM_HEARTBEAT_MS = 30 * 1000
/** A native file chooser blurs the window; ignore blur for this long after the picker is opened. */
export const DM_BLUR_HOLD_MS = 60 * 1000

/**
 * Pure rule for the idle timer. A connected call counts as activity: nobody should be locked out
 * of the screen in the middle of a conversation.
 */
export function shouldIdleLock(now: number, lastActivity: number, callPhase: string | null | undefined): boolean {
    if (callPhase && callPhase !== 'idle' && callPhase !== 'ended') return false
    return now - lastActivity >= DM_IDLE_LOCK_MS
}

/** Phone only: an unlocked chat with no touch, scroll or key for this long is covered by the fake screen. */
export const DM_COVER_IDLE_MS = 15 * 1000

/** Test hook: a page may set window.__DM_COVER_IDLE_MS to shorten the cover delay (never below 500 ms). */
export function coverIdleMs(): number {
    if (typeof window !== 'undefined') {
        const v = Number((window as unknown as { __DM_COVER_IDLE_MS?: unknown }).__DM_COVER_IDLE_MS)
        if (Number.isFinite(v) && v >= 500) return v
    }
    return DM_COVER_IDLE_MS
}

/**
 * Pure rule for the phone idle cover. Not while a call is on, not while a hold (sticker preview) is
 * open, and only on phones. Typing counts as activity, so someone typing is never covered.
 */
export function shouldIdleCover(opts: {
    now: number
    lastActivity: number
    idleMs: number
    isPhone: boolean
    callPhase: string | null | undefined
    holdOpen: boolean
}): boolean {
    if (!opts.isPhone || opts.holdOpen) return false
    if (opts.callPhase && opts.callPhase !== 'idle' && opts.callPhase !== 'ended') return false
    return opts.now - opts.lastActivity >= opts.idleMs
}
