import { createRateLimiter } from '@/lib/rate-limiter'
import { PROBE_MAX_PER_WINDOW, PROBE_WINDOW_MS } from '@/lib/dm-disguise'

const limiter = createRateLimiter({ namespace: 'dm:probe:10min', maxAttempts: PROBE_MAX_PER_WINDOW, windowMs: PROBE_WINDOW_MS })

/**
 * Counts one probe and says whether it may be checked. Over the limit the caller must behave exactly like
 * a miss. There is no permanent lockout: the counter rolls over by itself when the window ends.
 */
export async function allowProbe(userId: string): Promise<boolean> {
    if (await limiter.isBlocked(userId)) return false
    await limiter.record(userId)
    return true
}
