// Web Push endpoint 白名單：只允許主流推播服務的 HTTPS 位址，避免伺服器被導去打任意主機（SSRF）。

const MAX_ENDPOINT_LENGTH = 2048

const EXACT_HOSTS = new Set([
    "fcm.googleapis.com",
    "updates.push.services.mozilla.com",
])

// 必須是 "." 開頭的後綴，evilpush.apple.com 之類不會因為結尾相同而通過
const HOST_SUFFIXES = [".push.apple.com", ".notify.windows.com"]

export function isAllowedPushEndpoint(value: unknown): boolean {
    if (typeof value !== "string" || value.length === 0 || value.length > MAX_ENDPOINT_LENGTH) return false

    let url: URL
    try {
        url = new URL(value)
    } catch {
        return false
    }

    if (url.protocol !== "https:") return false
    if (url.username || url.password) return false
    if (url.port !== "" && url.port !== "443") return false

    const host = url.hostname.toLowerCase()
    if (EXACT_HOSTS.has(host)) return true
    return HOST_SUFFIXES.some(suffix => host.endsWith(suffix) && host.length > suffix.length)
}

const MAX_KEY_LENGTH = 512

/** 驗證前端送來的 PushSubscription JSON 形狀（不含 endpoint 白名單以外的語意檢查） */
export function parsePushSubscriptionInput(
    value: unknown,
): { endpoint: string; keys: { p256dh: string; auth: string } } | null {
    if (!value || typeof value !== "object") return null
    const sub = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null }
    if (!isAllowedPushEndpoint(sub.endpoint)) return null
    const p256dh = sub.keys?.p256dh
    const auth = sub.keys?.auth
    if (typeof p256dh !== "string" || !p256dh || p256dh.length > MAX_KEY_LENGTH) return null
    if (typeof auth !== "string" || !auth || auth.length > MAX_KEY_LENGTH) return null
    return { endpoint: sub.endpoint as string, keys: { p256dh, auth } }
}
