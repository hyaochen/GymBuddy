// Pure helpers for the swipe-left-to-reply gesture on direct messages.
// dx / dy are finger displacement since pointerdown (negative dx = moving left).

/** Finger travel (px) before the gesture direction is decided. */
export const SWIPE_SLOP_PX = 10
/** Finger travel (px) to the left at which releasing triggers a reply. */
export const SWIPE_THRESHOLD_PX = 64
/** The bubble never moves further than this (px). */
export const SWIPE_MAX_OFFSET_PX = 80

export type GestureKind = "pending" | "swipe" | "scroll" | "reject"

/**
 * Decide what a touch gesture is once it has moved far enough.
 * - pending: not enough movement yet
 * - swipe: horizontal-dominant, towards the left (we take over)
 * - scroll: vertical-dominant (leave it to native scrolling)
 * - reject: horizontal-dominant towards the right (do nothing; keeps iOS back-swipe untouched)
 */
export function classifyGesture(dx: number, dy: number, slop: number = SWIPE_SLOP_PX): GestureKind {
    const ax = Math.abs(dx)
    const ay = Math.abs(dy)
    if (Math.max(ax, ay) < slop) return "pending"
    if (ax > ay) return dx < 0 ? "swipe" : "reject"
    return "scroll"
}

/** Damped bubble offset (px, positive = shifted left) for a given finger displacement. */
export function swipeOffset(dx: number, max: number = SWIPE_MAX_OFFSET_PX): number {
    const travel = -dx
    if (!(travel > 0)) return 0
    return max * Math.tanh(travel / max)
}

export function hasReachedThreshold(dx: number, threshold: number = SWIPE_THRESHOLD_PX): boolean {
    return -dx >= threshold
}

/** 0..1 progress towards the threshold, used to fade the reply icon in. */
export function swipeProgress(dx: number, threshold: number = SWIPE_THRESHOLD_PX): number {
    const travel = -dx
    if (!(travel > 0)) return 0
    return Math.min(1, travel / threshold)
}
