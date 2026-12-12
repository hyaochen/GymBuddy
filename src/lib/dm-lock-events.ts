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
