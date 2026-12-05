// Reading frames out of a video with the browser's own decoder.

const captureCanvases = new WeakMap();

/** Release a video element's decoder, buffered frames, and scratch canvas. */
export function releaseVideo(el) {
    if (!el) return;
    el.pause();
    el.removeAttribute("src");
    el.load();
    const canvas = captureCanvases.get(el);
    if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
        captureCanvases.delete(el);
    }
    if (el.dataset?.extractor === "1") el.remove?.();
}

/** Load a video URL far enough to know its size and length. Rejects if it can't be played. */
export function openVideo(url, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
        }
        const el = document.createElement("video");
        el.muted = true;
        el.playsInline = true;
        el.preload = "auto";
        // Keeping the extractor attached in the viewport (visually invisible) prevents browsers
        // from throttling hardware decoding or dropping requestVideoFrameCallback updates.
        if (el.dataset) el.dataset.extractor = "1";
        if (el.style) {
            Object.assign(el.style, {
                position: "fixed",
                top: "0",
                left: "0",
                width: "1px",
                height: "1px",
                opacity: "0.001",
                pointerEvents: "none",
                zIndex: "-1",
            });
        }
        el.setAttribute?.("aria-hidden", "true");
        el.tabIndex = -1;
        document.body?.append?.(el);
        const cleanup = () => {
            el.removeEventListener("error", fail);
            el.removeEventListener("loadeddata", onLoaded);
            signal?.removeEventListener("abort", onAbort);
        };
        const fail = () => {
            cleanup();
            releaseVideo(el);
            reject(new Error("unsupported video"));
        };
        const onAbort = () => {
            cleanup();
            releaseVideo(el);
            reject(new DOMException("Aborted", "AbortError"));
        };
        const onLoaded = async () => {
            cleanup();
            if (!el.videoWidth || !el.videoHeight) {
                releaseVideo(el);
                reject(new Error("unsupported video")); // e.g. a codec the browser can only play the audio of
                return;
            }
            let duration = el.duration;
            if (!Number.isFinite(duration)) {
                // Some WebM files don't record their length; seeking far ahead reveals it.
                try {
                    await seekTo(el, 1e9, signal);
                    duration = el.duration;
                } catch (err) {
                    releaseVideo(el);
                    reject(err);
                    return;
                }
            }
            if (signal?.aborted) {
                releaseVideo(el);
                reject(new DOMException("Aborted", "AbortError"));
                return;
            }
            resolve({ el, width: el.videoWidth, height: el.videoHeight, duration: Number.isFinite(duration) ? duration : 0 });
        };
        el.addEventListener("error", fail, { once: true });
        el.addEventListener("loadeddata", onLoaded, { once: true });
        signal?.addEventListener("abort", onAbort, { once: true });
        el.src = url;
    });
}

/** Seek and wait until that frame is ready to draw. */
export function seekTo(el, time, signal) {
    if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
    // Setting currentTime to its existing value doesn't reliably fire "seeked" in all browsers (e.g. WebKit).
    if (el.readyState >= 2 && Math.abs(el.currentTime - time) < 1e-6) return Promise.resolve();
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            el.removeEventListener("seeked", done);
            el.removeEventListener("error", failed);
            signal?.removeEventListener("abort", aborted);
        };
        const done = () => {
            cleanup();
            resolve();
        };
        const failed = () => {
            cleanup();
            reject(new Error("seek failed"));
        };
        const aborted = () => {
            cleanup();
            reject(new DOMException("Aborted", "AbortError"));
        };
        el.addEventListener("seeked", done, { once: true });
        el.addEventListener("error", failed, { once: true });
        signal?.addEventListener("abort", aborted, { once: true });
        el.currentTime = time;
    });
}

/** Read the current presented VideoFrame's timestamp/duration (microseconds), if supported. */
function readFrameMeta(el) {
    if (typeof VideoFrame !== "function") return null;
    try {
        const vf = new VideoFrame(el);
        const meta = { timestamp: vf.timestamp, duration: vf.duration ?? 0 };
        vf.close();
        return meta;
    } catch {
        return null;
    }
}

/**
 * True when the video element is still presenting an earlier frame even though
 * the target timestamp has moved past that frame's duration.
 */
export function isFrameStale(meta, targetSec, prevTimestampUs, baseOffsetUs = 0) {
    if (!meta || prevTimestampUs === null) return false;
    const targetUs = baseOffsetUs + targetSec * 1e6;
    const frameEndUs = meta.timestamp + (meta.duration > 0 ? meta.duration : 40_000);
    if (meta.timestamp === prevTimestampUs) return frameEndUs < targetUs - 20_000;
    return frameEndUs < targetUs - 60_000;
}

function waitPaint(ms, signal) {
    return new Promise((resolve) => {
        if (signal?.aborted) {
            resolve();
            return;
        }
        let done = false;
        let raf1 = 0;
        let raf2 = 0;
        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (raf1) cancelAnimationFrame(raf1);
            if (raf2) cancelAnimationFrame(raf2);
            signal?.removeEventListener("abort", finish);
            resolve();
        };
        const timer = setTimeout(finish, ms);
        signal?.addEventListener("abort", finish, { once: true });
        if (typeof requestAnimationFrame === "function") {
            raf1 = requestAnimationFrame(() => {
                raf1 = 0;
                raf2 = requestAnimationFrame(finish);
            });
        }
    });
}

function waitVfcOrTimeout(el, ms, signal) {
    return new Promise((resolve) => {
        if (signal?.aborted) {
            resolve();
            return;
        }
        let done = false;
        let vfcId = null;
        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (vfcId !== null) el.cancelVideoFrameCallback?.(vfcId);
            signal?.removeEventListener("abort", finish);
            resolve();
        };
        const timer = setTimeout(finish, ms);
        signal?.addEventListener("abort", finish, { once: true });
        if (typeof el.requestVideoFrameCallback === "function") {
            vfcId = el.requestVideoFrameCallback(finish);
        }
    });
}

async function nudgeDecode(el, signal) {
    if (signal?.aborted || typeof el.play !== "function") return;
    try {
        const nextFrame = waitVfcOrTimeout(el, 200, signal);
        await el.play();
        await nextFrame;
    } catch {
        // Ignore play rejections; caller checks signal/frame metadata.
    } finally {
        el.pause();
    }
}

async function snapshotFrame(el) {
    // Draw synchronously to a reusable 2D canvas before createImageBitmap so we lock in
    // the exact presented frame and preserve display orientation across all browsers.
    const canvas = captureCanvases.get(el) || document.createElement?.("canvas");
    const ctx = canvas?.getContext?.("2d");
    if (ctx && el.videoWidth && el.videoHeight) {
        if (canvas.width !== el.videoWidth || canvas.height !== el.videoHeight) {
            canvas.width = el.videoWidth;
            canvas.height = el.videoHeight;
        }
        captureCanvases.set(el, canvas);
        ctx.drawImage(el, 0, 0, el.videoWidth, el.videoHeight);
        return createImageBitmap(canvas);
    }
    return createImageBitmap(el);
}

/**
 * Seek to `time` and wait until the decoder has actually presented a fresh frame
 * before snapshotting it as a transferable ImageBitmap.
 */
export async function captureFrame(el, time, { prevTimestamp = null, baseOffset = 0, signal } = {}) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

    let vfcId = null;
    let vfcDone = false;
    let onVfc = null;
    const armVfc = () => {
        if (typeof el.requestVideoFrameCallback !== "function") return;
        vfcDone = false;
        vfcId = el.requestVideoFrameCallback(() => {
            vfcId = null;
            vfcDone = true;
            onVfc?.();
        });
    };
    const cancelVfc = () => {
        if (vfcId !== null) {
            el.cancelVideoFrameCallback?.(vfcId);
            vfcId = null;
        }
    };

    const willSeek = !(el.readyState >= 2 && Math.abs(el.currentTime - time) < 1e-6);
    if (willSeek) armVfc();

    try {
        await seekTo(el, time, signal);
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

        let meta = readFrameMeta(el);
        const needsWait = willSeek && (meta ? isFrameStale(meta, time, prevTimestamp, baseOffset) : !vfcDone);

        if (needsWait) {
            if (vfcId !== null) {
                await new Promise((resolve) => {
                    let done = false;
                    const finish = () => {
                        if (done) return;
                        done = true;
                        clearTimeout(timer);
                        signal?.removeEventListener("abort", finish);
                        onVfc = null;
                        cancelVfc();
                        resolve();
                    };
                    onVfc = finish;
                    const timer = setTimeout(finish, 180);
                    signal?.addEventListener("abort", finish, { once: true });
                });
            } else {
                await waitPaint(80, signal);
            }
            if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
            meta = readFrameMeta(el);
        } else {
            cancelVfc();
        }

        // If the browser's paused seek still handed back the previous frame's timestamp,
        // briefly nudge playback so the decoder flushes the target frame to the compositor.
        if (meta && isFrameStale(meta, time, prevTimestamp, baseOffset)) {
            await nudgeDecode(el, signal);
            if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
            meta = readFrameMeta(el);
        }

        const bitmap = await snapshotFrame(el);
        if (signal?.aborted) {
            bitmap.close?.();
            throw new DOMException("Aborted", "AbortError");
        }
        return { bitmap, timestamp: meta ? meta.timestamp : null };
    } finally {
        cancelVfc();
    }
}
