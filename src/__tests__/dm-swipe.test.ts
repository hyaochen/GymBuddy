import { describe, expect, it } from "vitest"
import {
    SWIPE_MAX_OFFSET_PX,
    SWIPE_THRESHOLD_PX,
    classifyGesture,
    hasReachedThreshold,
    swipeOffset,
    swipeProgress,
} from "@/lib/dm-swipe"

describe("classifyGesture", () => {
    it("waits until the finger has moved past the slop", () => {
        expect(classifyGesture(0, 0)).toBe("pending")
        expect(classifyGesture(-9, 3)).toBe("pending")
    })
    it("takes over for a leftward horizontal-dominant move", () => {
        expect(classifyGesture(-12, 2)).toBe("swipe")
        expect(classifyGesture(-30, -29)).toBe("swipe")
    })
    it("leaves vertical-dominant moves to native scrolling", () => {
        expect(classifyGesture(-5, 14)).toBe("scroll")
        expect(classifyGesture(-12, 12)).toBe("scroll")
        expect(classifyGesture(3, -40)).toBe("scroll")
    })
    it("rejects rightward swipes", () => {
        expect(classifyGesture(20, 2)).toBe("reject")
    })
})

describe("swipeOffset", () => {
    it("is zero for no movement or rightward movement", () => {
        expect(swipeOffset(0)).toBe(0)
        expect(swipeOffset(40)).toBe(0)
    })
    it("grows with damping and never exceeds the max", () => {
        const a = swipeOffset(-20)
        const b = swipeOffset(-80)
        const c = swipeOffset(-400)
        expect(a).toBeGreaterThan(0)
        expect(a).toBeLessThan(20)
        expect(b).toBeGreaterThan(a)
        expect(b).toBeLessThan(80)
        expect(c).toBeLessThanOrEqual(SWIPE_MAX_OFFSET_PX)
        expect(c).toBeGreaterThan(b)
    })
})

describe("threshold and progress", () => {
    it("triggers at the threshold only when moving left", () => {
        expect(hasReachedThreshold(-(SWIPE_THRESHOLD_PX - 1))).toBe(false)
        expect(hasReachedThreshold(-SWIPE_THRESHOLD_PX)).toBe(true)
        expect(hasReachedThreshold(-80)).toBe(true)
        expect(hasReachedThreshold(80)).toBe(false)
    })
    it("clamps progress to 0..1", () => {
        expect(swipeProgress(10)).toBe(0)
        expect(swipeProgress(-32)).toBeCloseTo(0.5)
        expect(swipeProgress(-500)).toBe(1)
    })
})
