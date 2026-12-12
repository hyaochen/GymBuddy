/**
 * ICE servers for calls. STUN only by default; with CF_TURN_KEY_ID + CF_TURN_API_TOKEN the server asks
 * Cloudflare Realtime TURN for short-lived credentials. The API token stays on the server: it is never
 * returned to clients and never logged.
 * Docs: https://developers.cloudflare.com/realtime/turn/generate-credentials/
 */
export const DEFAULT_STUN_URL = 'stun:stun.cloudflare.com:3478'
export const TURN_TTL_SECONDS = 3600
export const CF_TURN_ENDPOINT = 'https://rtc.live.cloudflare.com/v1/turn/keys'

export interface IceServer {
    urls: string | string[]
    username?: string
    credential?: string
}

export interface IceResult {
    iceServers: IceServer[]
    ttl: number
    turn: boolean
}

type FetchFn = (url: string, init: RequestInit) => Promise<Response>

export interface IceProviderOptions {
    env?: Record<string, string | undefined>
    fetchFn?: FetchFn
    now?: () => number
}

function stunOnly(): IceResult {
    return { iceServers: [{ urls: DEFAULT_STUN_URL }], ttl: 0, turn: false }
}

function sanitize(raw: unknown): IceServer[] {
    if (!Array.isArray(raw)) return []
    const out: IceServer[] = []
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue
        const r = item as Record<string, unknown>
        const urls = Array.isArray(r.urls) ? r.urls.filter((u): u is string => typeof u === 'string') : typeof r.urls === 'string' ? r.urls : null
        if (!urls || (Array.isArray(urls) && urls.length === 0)) continue
        const s: IceServer = { urls }
        if (typeof r.username === 'string') s.username = r.username
        if (typeof r.credential === 'string') s.credential = r.credential
        out.push(s)
    }
    return out
}

export function createIceProvider(options: IceProviderOptions = {}) {
    const env = options.env ?? process.env
    const fetchFn: FetchFn = options.fetchFn ?? ((url, init) => fetch(url, init))
    const now = options.now ?? (() => Date.now())
    let cache: { result: IceResult; expiresAt: number } | null = null

    return async function getIceServers(): Promise<IceResult> {
        const keyId = env.CF_TURN_KEY_ID?.trim()
        const token = env.CF_TURN_API_TOKEN?.trim()
        if (!keyId || !token || !/^[A-Za-z0-9_-]+$/.test(keyId)) return stunOnly()

        // Reuse credentials for half their lifetime instead of calling Cloudflare on every call.
        if (cache && cache.expiresAt > now()) return cache.result

        try {
            const res = await fetchFn(`${CF_TURN_ENDPOINT}/${keyId}/credentials/generate-ice-servers`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
                signal: AbortSignal.timeout(4000),
            })
            if (!res.ok) {
                console.warn(`[call] TURN credential request failed status=${res.status}`)
                return stunOnly()
            }
            const data = (await res.json()) as { iceServers?: unknown }
            const servers = sanitize(data.iceServers)
            if (servers.length === 0) return stunOnly()
            const result: IceResult = { iceServers: servers, ttl: TURN_TTL_SECONDS, turn: servers.some(s => s.username) }
            cache = { result, expiresAt: now() + (TURN_TTL_SECONDS * 1000) / 2 }
            return result
        } catch {
            console.warn('[call] TURN credential request error')
            return stunOnly()
        }
    }
}

export const getIceServers = createIceProvider()
