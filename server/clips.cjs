// Loads pool_manifest.json and every clip's *_landmarks.json straight off
// disk (never through an HTTP route -- that direct-fetch route is exactly
// what SEC-01 in docs/security_remediation_2026-12-17.md exploited) and
// precomputes, once at startup, everything a session needs: both mirror
// orientations of the per-frame landmark trace, and the clip's keyframe
// indices. Ported from getBaseFromLandmarkData/getInfoFromLandmarkData/
// findKeyframes in hand_captcha_prod.html (lines 253-292).
'use strict';
const fs = require('fs');
const path = require('path');
const { LN, findKeyframes } = require('./scoring.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');

function extractFrames(d, mirror) {
    const info = d.video_info || {};
    const w = info.width || 720, h = info.height || 720;
    const frames = [], origIdx = [];
    d.frames.forEach((f, i) => {
        if (!f.detected || !f.landmarks_px) return;
        const lm = f.landmarks_px;
        frames.push(LN.map(n => mirror ? [1 - lm[n].x/w, lm[n].y/h] : [lm[n].x/w, lm[n].y/h]));
        origIdx.push(f.frame_idx !== undefined ? f.frame_idx : i);
    });
    return { frames, origIdx, fps: info.fps || 24, width: w, height: h };
}

function loadClips() {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'pool_manifest.json'), 'utf8'));
    const clips = new Map();
    for (const clip of manifest.clips) {
        const landmarksPath = path.join(REPO_ROOT, clip.landmarks_file);
        if (!fs.existsSync(landmarksPath)) {
            console.warn(`[clips] skipping ${clip.clip_id}: ${clip.landmarks_file} not found`);
            continue;
        }
        const d = JSON.parse(fs.readFileSync(landmarksPath, 'utf8'));
        const byMirror = { false: extractFrames(d, false), true: extractFrames(d, true) };
        // Keyframes are a property of the motion itself, so both mirror
        // orientations share the same indices into their own frame arrays.
        const keyframeIdxs = findKeyframes(byMirror.false.frames);
        clips.set(clip.clip_id, {
            clipId: clip.clip_id,
            handedness: clip.handedness,
            videoFile: clip.video_file,
            byMirror,
            keyframeIdxs,
        });
    }
    if (clips.size < 2) throw new Error(`Only ${clips.size} usable clips loaded (need >= 2)`);
    console.log(`[clips] loaded ${clips.size} clips: ${[...clips.keys()].join(', ')}`);
    return clips;
}

module.exports = { loadClips, REPO_ROOT };
