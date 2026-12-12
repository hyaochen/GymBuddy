/** Which view the unlocked desktop disguise shows: the spreadsheet or the ordinary chat. Stores no content. */
export type DmViewMode = "sheet" | "chat"

export const DM_VIEW_KEY = "dm.view.v1"
export const DEFAULT_DM_VIEW: DmViewMode = "sheet"

export function parseDmView(raw: string | null | undefined): DmViewMode {
    return raw === "chat" ? "chat" : DEFAULT_DM_VIEW
}

export function loadDmView(): DmViewMode {
    try {
        return parseDmView(localStorage.getItem(DM_VIEW_KEY))
    } catch {
        return DEFAULT_DM_VIEW
    }
}

export function saveDmView(mode: DmViewMode): void {
    try {
        localStorage.setItem(DM_VIEW_KEY, mode)
    } catch {
        // storage unavailable: the choice only lasts for this visit
    }
}
