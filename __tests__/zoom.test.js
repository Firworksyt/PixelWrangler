import { fitScale, frameAt } from "../public/lib/zoom.js";

describe("fitScale", () => {
    test("uses the largest whole-number scale that fits", () => {
        expect(fitScale(160, 80, 1000, 700)).toBe(6);
        expect(fitScale(80, 160, 1000, 700)).toBe(4);
        expect(fitScale(100, 100, 399, 1000)).toBe(3);
    });

    test("exact fit keeps the whole number", () => {
        expect(fitScale(100, 50, 400, 200)).toBe(4);
    });

    test("below 2x it fills the space instead of rounding down", () => {
        expect(fitScale(100, 100, 150, 150)).toBe(1.5);
        expect(fitScale(256, 128, 326, 700)).toBeCloseTo(326 / 256);
        expect(fitScale(400, 200, 200, 200)).toBe(0.5);
    });

    test("bad sizes fall back to 1", () => {
        expect(fitScale(0, 10, 100, 100)).toBe(1);
        expect(fitScale(10, 10, 0, 100)).toBe(1);
        expect(fitScale(NaN, 10, 100, 100)).toBe(1);
    });
});

describe("frameAt", () => {
    test("steps through frames at the GIF delay and loops", () => {
        // 25 cs = 250 ms per frame
        expect(frameAt(4, 25, 0)).toBe(0);
        expect(frameAt(4, 25, 249)).toBe(0);
        expect(frameAt(4, 25, 250)).toBe(1);
        expect(frameAt(4, 25, 999)).toBe(3);
        expect(frameAt(4, 25, 1000)).toBe(0);
    });

    test("single frame or bad input stays on frame 0", () => {
        expect(frameAt(1, 25, 5000)).toBe(0);
        expect(frameAt(4, 0, 5000)).toBe(0);
        expect(frameAt(4, 25, -10)).toBe(0);
    });
});
