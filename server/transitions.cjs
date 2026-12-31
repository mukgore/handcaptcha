// "자연스러운 전환" (smooth) variant: pose-distance-matched splice points
// between two clips, ported from the Motion Graphs technique (Kovar, Gleicher
// & Pighin, 2002, SIGGRAPH -- automatic transitions between motion-capture
// clips by searching for frame pairs whose pose distance is below a
// threshold, rather than cutting at an arbitrary point). See
// docs/security_remediation_2026-12-17.md's discussion with the user for why
// a plain crossfade was rejected (HaMeR attack already exploited one; see
// 작품설명서 5장) and why more splice points (not just one per session) were
// rejected (prediction-violation literature is ambiguous on whether a human
// is actually helped or hurt by more cuts -- needs its own pilot, not
// assumed). This keeps exactly the ONE cross-clip splice per session the
// existing design already has; it only chooses WHERE in each clip that
// splice lands.
'use strict';
const { ppSingle, angleErr } = require('./scoring.cjs');

const SPLICE_SEARCH_WINDOW = 30; // frames from each clip's natural end/start to search

// frames: clip.byMirror[mirror].frames (already mirror-corrected, normalized [0,1] xy)
function poseDistance(frameA, frameB) {
    return angleErr(ppSingle(frameA), ppSingle(frameB));
}

// Searches the last SPLICE_SEARCH_WINDOW frames of clip A against the first
// SPLICE_SEARCH_WINDOW frames of clip B for the closest-pose pair. Returns
// {idxA, idxB, distance} using each clip's own frame-array indices (not
// origIdx/keyframeIdxs -- caller is responsible for mapping back to a real
// playback time via origIdx[idx]/fps, same as every other frameIdx in this
// codebase).
function findBestSplice(framesA, framesB) {
    const endStart = Math.max(0, framesA.length - SPLICE_SEARCH_WINDOW);
    const startEnd = Math.min(framesB.length, SPLICE_SEARCH_WINDOW);
    let best = null;
    for (let ia = endStart; ia < framesA.length; ia++) {
        for (let ib = 0; ib < startEnd; ib++) {
            const d = poseDistance(framesA[ia], framesB[ib]);
            if (!best || d < best.distance) best = { idxA: ia, idxB: ib, distance: d };
        }
    }
    return best;
}

module.exports = { findBestSplice, poseDistance, SPLICE_SEARCH_WINDOW };
