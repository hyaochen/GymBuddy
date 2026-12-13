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
