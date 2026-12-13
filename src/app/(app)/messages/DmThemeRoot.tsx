"use client"

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react"
import { DEFAULT_DM_THEME, DM_THEME_ATTR, loadDmTheme, saveDmTheme, type DmTheme } from "@/lib/dm-theme"

type Ctx = { theme: DmTheme; setTheme: (t: DmTheme) => void }
const DmThemeContext = createContext<Ctx>({ theme: DEFAULT_DM_THEME, setTheme: () => undefined })

export function useDmTheme(): Ctx {
    return useContext(DmThemeContext)
}

/**
 * Scope of the DM colour theme. The CSS variables are redefined under [data-dm-root] (see globals.css), so the
 * real chat, the locked fake chat, the privacy cover and the search panel all inherit one palette and the
 * colours never tell an onlooker whether the chat is locked. The attribute is set through the DOM (not as a
 * prop) so the inline pre-paint script and React never disagree during hydration.
 */
export default function DmThemeRoot({ children }: { children: React.ReactNode }) {
    const ref = useRef<HTMLDivElement>(null)
    const [theme, setThemeState] = useState<DmTheme>(DEFAULT_DM_THEME)

    useLayoutEffect(() => {
        setThemeState(loadDmTheme())
    }, [])

    useLayoutEffect(() => {
        ref.current?.setAttribute(DM_THEME_ATTR, theme)
    }, [theme])

    const setTheme = useCallback((t: DmTheme) => {
        setThemeState(t)
        saveDmTheme(t)
    }, [])

    const value = useMemo(() => ({ theme, setTheme }), [theme, setTheme])
    return (
        <div ref={ref} data-dm-root="" className="contents">
            <DmThemeContext.Provider value={value}>{children}</DmThemeContext.Provider>
        </div>
    )
}
