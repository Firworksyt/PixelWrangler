// Helpers for the enlarged preview popover.

/**
 * Scale for showing a w×h image inside maxW×maxH. Uses the largest whole-number
 * scale when it is at least 2, so every source pixel becomes the same number of
 * screen pixels. Below that (small screens), it fills the space instead, since
 * rounding down to 1 would show the preview smaller than its card.
 */
export function fitScale(w, h, maxW, maxH) {
    if (!(w > 0 && h > 0 && maxW > 0 && maxH > 0)) return 1;
    const fit = Math.min(maxW / w, maxH / h);
    return fit >= 2 ? Math.floor(fit) : fit;
}

/** Which frame of a looping animation to show `elapsedMs` after it started. */
export function frameAt(count, delayCs, elapsedMs) {
    if (!(count > 1) || !(delayCs > 0) || !(elapsedMs > 0)) return 0;
    return Math.floor(elapsedMs / (delayCs * 10)) % count;
}
