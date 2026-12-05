// Decodes images and runs the pipeline off the main thread.
//
// Messages in:
//   { type: "load", id, file }                             decode an image File/Blob
//   { type: "render", job, key, w, h, pos, palettes }      dither the image
//   { type: "video-start", job, key, count, w, h, pos }    begin a set of video frames
//   { type: "video-frame", job, index, bitmap }            one frame (ImageBitmap)
//   { type: "render-video", job, key, palettes }           dither every frame
//   palettes: [{ slug, colors }]
// Messages out:
//   { type: "loaded", id, width, height } | { type: "load-error", id, message }
//   { type: "frame-done", job, index }                     a video frame was resized
//   { type: "video-error", job, message }                  a video frame failed to process
//   { type: "result", key, slug, w, h, frames }            one per palette; frames = [indices]
//   { type: "error", message }                             unexpected pipeline error

import { floydSteinbergIndices, hexPalette, toSmall } from "./lib/pipeline.js";

let image = null; // { rgba, width, height }
let small = null; // { key, rgb } for the image
let video = null; // { job, key, w, h, pos, frames: [rgb] }
let latestJob = 0;
let queue = Promise.resolve();

function enqueue(fn) {
    queue = queue.then(fn).catch((err) => {
        self.postMessage({ type: "error", message: String(err?.message || err) });
    });
}

self.onmessage = (e) => {
    const msg = e.data;
    if (msg.type === "load") {
        latestJob = Infinity; // drop any render still running for the old image
        enqueue(() => load(msg.id, msg.file));
    } else if (msg.type === "render" || msg.type === "video-start" || msg.type === "render-video") {
        latestJob = msg.job;
        enqueue(() => handlers[msg.type](msg));
    } else if (msg.type === "video-frame") {
        enqueue(() => videoFrame(msg));
    }
};

const handlers = { render, "video-start": videoStart, "render-video": renderVideo };

async function load(id, file) {
    image = null;
    small = null;
    video = null;
    let bitmap = null;
    try {
        bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
        image = { ...readBitmap(bitmap), width: bitmap.width, height: bitmap.height };
        self.postMessage({ type: "loaded", id, width: image.width, height: image.height });
    } catch (err) {
        self.postMessage({ type: "load-error", id, message: String(err?.message || err) });
    } finally {
        bitmap?.close();
    }
}

let readCanvas = null;
let readCtx = null;

function readBitmap(bitmap) {
    if (!readCanvas || readCanvas.width !== bitmap.width || readCanvas.height !== bitmap.height) {
        readCanvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        readCtx = readCanvas.getContext("2d", { willReadFrequently: true });
    }
    // Composite transparent pixels over black so semi-transparent edges don't keep un-premultiplied halos.
    readCtx.fillStyle = "#000";
    readCtx.fillRect(0, 0, bitmap.width, bitmap.height);
    readCtx.drawImage(bitmap, 0, 0);
    return { rgba: readCtx.getImageData(0, 0, bitmap.width, bitmap.height).data };
}

// Yield so newer messages can arrive and supersede this job.
const tick = () => new Promise((r) => setTimeout(r, 0));

async function render({ job, key, w, h, pos, palettes }) {
    if (!image) return;
    await tick();
    if (job !== latestJob) return;

    if (small?.key !== key) {
        small = { key, rgb: toSmall(image.rgba, image.width, image.height, w, h, pos) };
    }

    for (const p of palettes) {
        await tick();
        if (job !== latestJob) return;
        const idx = floydSteinbergIndices(small.rgb, w, h, hexPalette(p.colors));
        self.postMessage({ type: "result", key, slug: p.slug, w, h, frames: [idx] }, [idx.buffer]);
    }
}

// ---------- video ----------

function videoStart({ job, key, count, w, h, pos }) {
    image = null;
    small = null;
    video = { job, key, w, h, pos, frames: new Array(count) };
}

function videoFrame({ job, index, bitmap }) {
    // Always close the bitmap and acknowledge, so the sender's flow control never stalls.
    let failed = null;
    try {
        if (video?.job === job) {
            const { rgba } = readBitmap(bitmap);
            video.frames[index] = toSmall(rgba, bitmap.width, bitmap.height, video.w, video.h, video.pos);
        }
    } catch (err) {
        failed = err;
    } finally {
        bitmap.close();
        self.postMessage({ type: "frame-done", job, index });
    }
    if (failed && video?.job === job) {
        video = null;
        self.postMessage({ type: "video-error", job, message: String(failed?.message || failed) });
    }
}

async function renderVideo({ job, key, palettes }) {
    if (video?.key !== key) return;
    const { w, h, frames } = video;
    for (const p of palettes) {
        const pal = hexPalette(p.colors);
        const out = [];
        for (let i = 0; i < frames.length; i++) {
            if (i % 8 === 0) {
                await tick();
                if (job !== latestJob) return;
            }
            if (!frames[i]) return;
            out.push(floydSteinbergIndices(frames[i], w, h, pal));
        }
        self.postMessage({ type: "result", key, slug: p.slug, w, h, frames: out }, out.map((f) => f.buffer));
    }
}
