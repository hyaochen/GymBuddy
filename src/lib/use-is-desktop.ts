"use client"

import { useSyncExternalStore } from "react"

function subscribe(cb: () => void) {
    const mq = window.matchMedia("(min-width: 768px)")
    mq.addEventListener("change", cb)
    return () => mq.removeEventListener("change", cb)
}

/** Desktop width (md and up). The server render and the first hydration pass say "phone". */
export function useIsDesktop(): boolean {
    return useSyncExternalStore(subscribe, () => window.matchMedia("(min-width: 768px)").matches, () => false)
}
