import { NextResponse } from 'next/server'
import { DM_UNLOCK_COOKIE } from '@/lib/dm-disguise'
import { sessionCookieSecure } from '@/lib/cookie-security'

export const NO_STORE = { 'Cache-Control': 'private, no-store' }

export function disguiseJson(data: unknown, status = 200): NextResponse {
    return NextResponse.json(data, { status, headers: NO_STORE })
}

export function setUnlockCookie(res: NextResponse, token: string): void {
    res.cookies.set({
        name: DM_UNLOCK_COOKIE,
        value: token,
        httpOnly: true,
        sameSite: 'strict',
        secure: sessionCookieSecure(),
        path: '/',
    })
}

export function clearUnlockCookie(res: NextResponse): void {
    res.cookies.set({
        name: DM_UNLOCK_COOKIE,
        value: '',
        httpOnly: true,
        sameSite: 'strict',
        secure: sessionCookieSecure(),
        path: '/',
        maxAge: 0,
    })
}
