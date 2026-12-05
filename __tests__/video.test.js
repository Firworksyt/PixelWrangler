import { captureFrame, isFrameStale, openVideo, releaseVideo, seekTo } from "../public/video.js";

function makeFakeVideo(overrides = {}) {
    const target = new EventTarget();
    let currentTime = overrides.currentTime ?? 0;
    let src = "";
    const el = {
        muted: false,
        playsInline: false,
        preload: "",
        readyState: overrides.readyState ?? 2,
        videoWidth: overrides.videoWidth ?? 640,
        videoHeight: overrides.videoHeight ?? 360,
        duration: overrides.duration ?? 5,
        paused: false,
        loadCalls: 0,
        get currentTime() {
            return currentTime;
        },
        set currentTime(v) {
            currentTime = v;
            overrides.onSeek?.(el, v);
        },
        get src() {
            return src;
        },
        set src(v) {
            src = v;
            overrides.onSrc?.(el, v);
        },
        pause() {
            el.paused = true;
        },
        removeAttribute(name) {
            if (name === "src") src = "";
        },
        load() {
            el.loadCalls += 1;
        },
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        dispatchEvent: target.dispatchEvent.bind(target),
    };
    return el;
}

describe("seekTo", () => {
    test("resolves immediately when already at the requested time with frame data", async () => {
        let seeked = false;
        const el = makeFakeVideo({ currentTime: 0, readyState: 2, onSeek: () => { seeked = true; } });
        await expect(seekTo(el, 0)).resolves.toBeUndefined();
        expect(seeked).toBe(false);
    });

    test("waits for seeked event when moving to a new time", async () => {
        const el = makeFakeVideo({
            currentTime: 0,
            onSeek(v) {
                queueMicrotask(() => v.dispatchEvent(new Event("seeked")));
            },
        });
        await expect(seekTo(el, 1.5)).resolves.toBeUndefined();
        expect(el.currentTime).toBe(1.5);
    });

    test("rejects with AbortError when cancelled mid-seek", async () => {
        const ac = new AbortController();
        const el = makeFakeVideo({ currentTime: 0 });
        const pending = seekTo(el, 2.0, ac.signal);
        ac.abort();
        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    });
});

describe("releaseVideo", () => {
    test("pauses, clears src, calls load(), and only removes extractor elements", () => {
        let removedRegular = false;
        const regular = makeFakeVideo();
        regular.remove = () => { removedRegular = true; };
        regular.src = "blob:test";
        releaseVideo(regular);
        expect(regular.paused).toBe(true);
        expect(regular.src).toBe("");
        expect(regular.loadCalls).toBe(1);
        expect(removedRegular).toBe(false);

        let removedExtractor = false;
        const extractor = makeFakeVideo();
        extractor.dataset = { extractor: "1" };
        extractor.remove = () => { removedExtractor = true; };
        releaseVideo(extractor);
        expect(removedExtractor).toBe(true);
    });
});

describe("isFrameStale", () => {
    test("flags a repeated previous frame when target time moved past its duration", () => {
        expect(isFrameStale({ timestamp: 250_000, duration: 33_333 }, 0.5, 250_000, 0)).toBe(true);
    });

    test("accepts a fresh frame matching target time", () => {
        expect(isFrameStale({ timestamp: 500_000, duration: 33_333 }, 0.5, 250_000, 0)).toBe(false);
    });

    test("accepts a long-duration VFR frame that legitimately covers target time", () => {
        expect(isFrameStale({ timestamp: 250_000, duration: 1_000_000 }, 0.5, 250_000, 0)).toBe(false);
    });

    test("flags an intermediate frame still far behind target time", () => {
        expect(isFrameStale({ timestamp: 350_000, duration: 33_333 }, 0.5, 250_000, 0)).toBe(true);
    });
});

describe("captureFrame", () => {
    const origVideoFrame = globalThis.VideoFrame;
    const origCreateImageBitmap = globalThis.createImageBitmap;
    const origDocument = globalThis.document;

    afterEach(() => {
        globalThis.VideoFrame = origVideoFrame;
        globalThis.createImageBitmap = origCreateImageBitmap;
        globalThis.document = origDocument;
    });

    test("waits for requestVideoFrameCallback when seeked fires with a stale frame", async () => {
        let presentedTs = 250_000;
        let vfcCb = null;
        const el = makeFakeVideo({
            currentTime: 0.25,
            onSeek(v) {
                // Simulate Chromium firing seeked BEFORE the new frame is presented.
                queueMicrotask(() => {
                    v.dispatchEvent(new Event("seeked"));
                    setTimeout(() => {
                        presentedTs = 500_000;
                        vfcCb?.(performance.now(), { mediaTime: 0.5 });
                    }, 10);
                });
            },
        });
        el.requestVideoFrameCallback = (cb) => {
            vfcCb = cb;
            return 1;
        };
        el.cancelVideoFrameCallback = () => {
            vfcCb = null;
        };
        globalThis.document = { createElement: () => ({}) };
        globalThis.VideoFrame = class {
            constructor() {
                this.timestamp = presentedTs;
                this.duration = 33_333;
            }
            close() {}
        };
        globalThis.createImageBitmap = async () => ({ ts: presentedTs, close() {} });

        const { bitmap, timestamp } = await captureFrame(el, 0.5, { prevTimestamp: 250_000, baseOffset: 0 });
        expect(timestamp).toBe(500_000);
        expect(bitmap.ts).toBe(500_000);
    });

    test("nudges decode via brief play() if paused seek stays stale", async () => {
        let presentedTs = 250_000;
        let playCalls = 0;
        let vfcCb = null;
        const el = makeFakeVideo({
            currentTime: 0.25,
            onSeek(v) {
                queueMicrotask(() => v.dispatchEvent(new Event("seeked")));
            },
        });
        el.requestVideoFrameCallback = (cb) => {
            vfcCb = cb;
            return 1;
        };
        el.cancelVideoFrameCallback = () => {
            vfcCb = null;
        };
        el.play = async () => {
            playCalls += 1;
            queueMicrotask(() => {
                presentedTs = 500_000;
                vfcCb?.(performance.now(), { mediaTime: 0.5 });
            });
        };
        globalThis.document = { createElement: () => ({}) };
        globalThis.VideoFrame = class {
            constructor() {
                this.timestamp = presentedTs;
                this.duration = 33_333;
            }
            close() {}
        };
        globalThis.createImageBitmap = async () => ({ ts: presentedTs, close() {} });

        const { bitmap, timestamp } = await captureFrame(el, 0.5, { prevTimestamp: 250_000, baseOffset: 0 });
        expect(playCalls).toBe(1);
        expect(el.paused).toBe(true);
        expect(timestamp).toBe(500_000);
        expect(bitmap.ts).toBe(500_000);
    });
});

describe("openVideo", () => {
    const origDocument = globalThis.document;
    afterEach(() => {
        globalThis.document = origDocument;
    });

    test("rejects cleanly if infinite-duration WebM seek fails", async () => {
        const fake = makeFakeVideo({
            duration: Infinity,
            onSrc(v) {
                queueMicrotask(() => v.dispatchEvent(new Event("loadeddata")));
            },
            onSeek(v) {
                queueMicrotask(() => v.dispatchEvent(new Event("error")));
            },
        });
        globalThis.document = { createElement: () => fake };
        await expect(openVideo("blob:webm")).rejects.toThrow(/seek failed/);
        expect(fake.loadCalls).toBe(1);
    });

    test("rejects with AbortError and releases video when aborted during open", async () => {
        const fake = makeFakeVideo();
        globalThis.document = { createElement: () => fake };
        const ac = new AbortController();
        const pending = openVideo("blob:slow", ac.signal);
        ac.abort();
        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
        expect(fake.loadCalls).toBe(1);
    });
});
