"use client"

import { useEffect } from "react"

/**
 * Keep document.title at `title` while mounted (null = leave it alone). The framework rewrites the <title>
 * text node after hydration and on refreshes, which would otherwise put the app name back over ours.
 */
export function useForcedTitle(title: string | null): void {
    useEffect(() => {
        if (!title) return
        const previous = document.title
        const apply = () => {
            if (document.title !== title) document.title = title
        }
        apply()
        const observer = new MutationObserver(apply)
        observer.observe(document.head, { subtree: true, childList: true, characterData: true })
        return () => {
            observer.disconnect()
            document.title = previous
        }
    }, [title])
}
