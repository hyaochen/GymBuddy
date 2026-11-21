import { describe, it, expect } from 'vitest'
import { isAllowedPushEndpoint, parsePushSubscriptionInput } from '../lib/push-endpoint'

describe('isAllowedPushEndpoint', () => {
    it('通過：正式站與主流推播服務', () => {
        expect(isAllowedPushEndpoint('https://web.push.apple.com/QOabc123')).toBe(true)
        expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc:def')).toBe(true)
        expect(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/xyz')).toBe(true)
        expect(isAllowedPushEndpoint('https://par02p.notify.windows.com/w/?token=abc')).toBe(true)
        expect(isAllowedPushEndpoint('https://WEB.PUSH.APPLE.COM:443/x')).toBe(true)
    })

    it('拒絕：非 https、非 443 port、帳密', () => {
        expect(isAllowedPushEndpoint('http://web.push.apple.com/x')).toBe(false)
        expect(isAllowedPushEndpoint('https://web.push.apple.com:8443/x')).toBe(false)
        expect(isAllowedPushEndpoint('https://user:pass@web.push.apple.com/x')).toBe(false)
        expect(isAllowedPushEndpoint('https://user@fcm.googleapis.com/x')).toBe(false)
    })

    it('拒絕：IP 與 localhost', () => {
        expect(isAllowedPushEndpoint('https://127.0.0.1/x')).toBe(false)
        expect(isAllowedPushEndpoint('https://169.254.169.254/latest/meta-data')).toBe(false)
        expect(isAllowedPushEndpoint('https://[::1]/x')).toBe(false)
        expect(isAllowedPushEndpoint('https://localhost/x')).toBe(false)
    })

    it('拒絕：後綴偽裝', () => {
        expect(isAllowedPushEndpoint('https://evilpush.apple.com/x')).toBe(false)
        expect(isAllowedPushEndpoint('https://web.push.apple.com.attacker.example/x')).toBe(false)
        expect(isAllowedPushEndpoint('https://fcm.googleapis.com.attacker.example/x')).toBe(false)
        expect(isAllowedPushEndpoint('https://evilfcm.googleapis.com/x')).toBe(false)
        expect(isAllowedPushEndpoint('https://push.apple.com/x')).toBe(false)
        expect(isAllowedPushEndpoint('https://attacker.example/?h=web.push.apple.com')).toBe(false)
    })

    it('拒絕：非字串、空字串、超長、無法解析', () => {
        expect(isAllowedPushEndpoint(undefined)).toBe(false)
        expect(isAllowedPushEndpoint(null)).toBe(false)
        expect(isAllowedPushEndpoint(123)).toBe(false)
        expect(isAllowedPushEndpoint({ endpoint: 'https://web.push.apple.com/x' })).toBe(false)
        expect(isAllowedPushEndpoint('')).toBe(false)
        expect(isAllowedPushEndpoint('not a url')).toBe(false)
        expect(isAllowedPushEndpoint('https://web.push.apple.com/' + 'a'.repeat(2048))).toBe(false)
    })
})

describe('parsePushSubscriptionInput', () => {
    const endpoint = 'https://web.push.apple.com/QOabc123'
    it('合法訂閱通過', () => {
        expect(parsePushSubscriptionInput({ endpoint, keys: { p256dh: 'BKey', auth: 'authKey' } }))
            .toEqual({ endpoint, keys: { p256dh: 'BKey', auth: 'authKey' } })
    })
    it('缺 keys、空字串、超長、非物件、endpoint 不合法皆拒絕', () => {
        expect(parsePushSubscriptionInput({ endpoint })).toBeNull()
        expect(parsePushSubscriptionInput({ endpoint, keys: { p256dh: '', auth: 'a' } })).toBeNull()
        expect(parsePushSubscriptionInput({ endpoint, keys: { p256dh: 'a', auth: 5 } })).toBeNull()
        expect(parsePushSubscriptionInput({ endpoint, keys: { p256dh: 'a'.repeat(513), auth: 'a' } })).toBeNull()
        expect(parsePushSubscriptionInput('字串')).toBeNull()
        expect(parsePushSubscriptionInput(null)).toBeNull()
        expect(parsePushSubscriptionInput({ endpoint: 'https://evil.example/x', keys: { p256dh: 'a', auth: 'b' } })).toBeNull()
    })
})
