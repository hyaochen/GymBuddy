import { NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { sendPushNow } from '@/lib/push-scheduler'
import { createRateLimiter } from '@/lib/rate-limiter'

export const runtime = 'nodejs'

// 5 test pushes per user per minute — prevents device self-DoS + VAPID burn.
const pushTestLimiter = createRateLimiter({ namespace: 'push:test', maxAttempts: 5, windowMs: 60 * 1000 })

// GET /api/push/test  — send a push notification immediately and return result
export async function GET() {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    if (await pushTestLimiter.isBlocked(user.id)) {
        return NextResponse.json(
            { error: '測試推播過於頻繁，請稍後再試' },
            { status: 429 }
        )
    }
    await pushTestLimiter.record(user.id)

    const result = await sendPushNow(user.id, '推播測試成功！', '伺服器端 Web Push 運作正常')

    return NextResponse.json(result)
}
