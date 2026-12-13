/** Chat colour theme of the DM area. Per device (localStorage), no content, never sent to the server. */
export type DmTheme = "earth" | "gray"

export const DM_THEME_KEY = "dm.theme.v1"
export const DEFAULT_DM_THEME: DmTheme = "earth"
export const DM_THEME_ATTR = "data-dm-theme"

export const DM_THEME_OPTIONS: { value: DmTheme; label: string; bg: string; peer: string; mine: string }[] = [
    { value: "earth", label: "大地色", bg: "hsl(30 10% 14%)", peer: "hsl(30 8% 22%)", mine: "hsl(15 36% 44%)" },
    { value: "gray", label: "灰底", bg: "hsl(220 3% 20%)", peer: "hsl(220 3% 29%)", mine: "hsl(18 34% 42%)" },
]

export function parseDmTheme(raw: string | null | undefined): DmTheme {
    return raw === "gray" ? "gray" : DEFAULT_DM_THEME
}

export function loadDmTheme(): DmTheme {
    try {
        return parseDmTheme(localStorage.getItem(DM_THEME_KEY))
    } catch {
        return DEFAULT_DM_THEME
    }
}

export function saveDmTheme(theme: DmTheme): void {
    try {
        localStorage.setItem(DM_THEME_KEY, theme)
    } catch {
        // storage unavailable: the choice only lasts for this visit
    }
}

/**
 * Runs inline as the first child of the theme root element, before the chat inside it is parsed or painted, so a saved "gray" never
 * flashes earth. Earth is the CSS default and needs no attribute.
 */
export const DM_THEME_PRE_PAINT_SCRIPT =
    `try{var t=localStorage.getItem(${JSON.stringify(DM_THEME_KEY)});var s=document.currentScript;var e=s&&s.parentElement;if(e&&t==="gray")e.setAttribute(${JSON.stringify(DM_THEME_ATTR)},"gray")}catch(_){}`
