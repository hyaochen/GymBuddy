/**
 * Synchronous privacy cover. iOS takes the app-switcher snapshot at the moment the app goes to the
 * background, before a React re-render can finish, so these helpers change the DOM directly: show the
 * fake screen and hide the real conversation in the same task as the event handler.
 */
export const COVER_ID = 'dm-privacy-cover'
export const REAL_ROOT_ATTR = 'data-dm-real-root'

function coverEl(): HTMLElement | null {
    return typeof document === 'undefined' ? null : document.getElementById(COVER_ID)
}

function realRoots(): HTMLElement[] {
    if (typeof document === 'undefined') return []
    return Array.from(document.querySelectorAll<HTMLElement>(`[${REAL_ROOT_ATTR}]`))
}

/** Show the fake screen over everything and hide the real conversation. No React state involved. */
export function showPrivacyCover(): void {
    const cover = coverEl()
    if (!cover) return
    for (const r of realRoots()) r.style.visibility = 'hidden'
    cover.style.display = 'block'
}

export function hidePrivacyCover(): void {
    const cover = coverEl()
    if (cover) cover.style.display = 'none'
    for (const r of realRoots()) r.style.visibility = ''
}

export function isPrivacyCoverShown(): boolean {
    const cover = coverEl()
    return !!cover && cover.style.display === 'block'
}

/** Bottom strip (px) that the iOS home-indicator swipe starts in. The composer clears it with safe-area padding. */
export const EDGE_BOTTOM_PX = 34
/** Without a home indicator (no safe-area inset) the bottom strip shrinks so the composer is not covered. */
export const EDGE_BOTTOM_NO_INSET_PX = 20
/** Top strip (px) at the right edge where the control-center swipe starts. */
export const EDGE_TOP_PX = 20
/** Fraction of the width, measured from the right, that counts as the control-center corner. */
export const EDGE_TOP_RIGHT_FRACTION = 0.4
/** After touchend, wait this long for a system gesture to take over before the cover is lifted. */
export const EDGE_RESTORE_MS = 300

/**
 * Pure rule: does a touch start where an iOS system gesture (home / app switcher / control center) begins?
 * viewportHeight and viewportWidth come from window.innerHeight/innerWidth (the full screen in standalone).
 */
export function isSystemGestureStart(opts: {
    x: number
    y: number
    viewportWidth: number
    viewportHeight: number
    safeBottom: number
}): boolean {
    const bottom = opts.safeBottom > 0 ? EDGE_BOTTOM_PX : EDGE_BOTTOM_NO_INSET_PX
    if (opts.y >= opts.viewportHeight - bottom) return true
    if (opts.y <= EDGE_TOP_PX && opts.x >= opts.viewportWidth * (1 - EDGE_TOP_RIGHT_FRACTION)) return true
    return false
}
