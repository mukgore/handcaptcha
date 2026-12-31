// Pure scoring/matching math, ported verbatim (same formulas, same constants)
// from hand_captcha_prod.html's <script> block (the preserved paper/experiment
// build at the repo root). Do not fork the math here without also updating
// that file's comments -- the two must stay numerically identical or the
// server's verdict silently diverges from what the paper measured.
//
// Source lines in hand_captcha_prod.html at the time of writing:
//   constants: 130-137           ang/ppSingle/angleErr: 295-308
//   findKeyframes: 277-292       pp/rs/mA/mDA/mAc/es: 880-885
'use strict';

const crypto = require('crypto');

const THRESHOLD = 0.25;
const W2 = { da: 0.38, ac: 0.37, a: 0.25 };
const MX = { angle: 46.9413, dtw_angle: 44.0014, accel: 0.1926 };
const MATCH_ANGLE_THRESH = 38;
// A circle-centroid/optical-flow-only attack (tracking just the visible mask
// circle's motion, per 작품설명서 p.25-26 "한계와 보완 방안" 1, and PIPE-01 in
// the prior codex audit) never reconstructs finger articulation, so it scores
// near 0 on the joint-angle-sensitive sub-metric specifically -- exactly the
// pattern already visible in the paper's own HaMeR failure rows (표 11, l2:
// 관절 0.087 against a 1차 점수 that still clears threshold on other terms).
// A single weighted sum can let a big Accel/DTW-관절 win paper over a true-zero
// 관절 score; this per-submetric floor closes that loophole without touching
// the published weights. 0.05 is well below every recorded human 관절 score
// (0.3-0.7 range across all three design iterations) so it costs no real user
// a pass, and is a deliberately conservative placeholder, not a value derived
// from a formal ROC/threshold study -- see docs/security_remediation_2026-12-17.md.
const MIN_SUBMETRIC_A = 0.05;
// Minimum-motion floor (defense vs the "static open hand passes" gap, docs/
// agentic_attack_test_2026-12-31.md §3.2/§3.4 "단서 1": a submission that holds
// one pose for the whole session reproduces zero of the clip's open/close
// travel yet could still clear THRESHOLD on the velocity/accel terms). Rather
// than pick an absolute pixel distance (which depends on the clip), the floor
// is SELF-CALIBRATING: the server knows the clip's own trajectory, so it
// requires the submitted hand to actually travel at least this FRACTION of the
// clip's own total joint-path length. A held hand -> ~0 travel -> fails; a
// genuine attempt that follows the gesture moves comparably and clears it with
// wide margin. 0.25 is a deliberately conservative placeholder (well below any
// real following attempt), not an ROC-tuned value -- same stance as
// MIN_SUBMETRIC_A above.
const MIN_MOTION_FOLLOW_FRAC = 0.25;
// Motion-follow correlation floor (defense vs the match-oracle attack once its
// feedback is removed, docs/agentic_attack_test_2026-12-31.md §3.4/§6). motionFollow()
// (below) already measures how strongly the submitted hand's joint angles moved
// *together with* the clip's over the session (corr in -1..1). Measured: an
// ideal following performance scores corr ~= +0.99, while an attacker that
// cannot see the occluded motion (the oracle attack with its feedback gone, or
// a blind pixel estimator) submits trajectories UNcorrelated or anti-correlated
// with the clip -- every passing oracle run measured corr <= 0. Requiring a
// modest positive correlation therefore closes that gap while matching the
// CAPTCHA's own premise (a human genuinely follows the occluded gesture). 0.3
// is a deliberately conservative placeholder (well below a real following
// corr, roughly at the level a crude blind estimator reaches on its best
// clips) and should be re-tuned against real human data before production --
// same stance as MIN_SUBMETRIC_A/MIN_MOTION_FOLLOW_FRAC. Applied only when
// motionFollow is computable (enough same-clip data); null -> not gated.
const MIN_MOTION_FOLLOW_CORR = 0.3;
const AT = [[0,5,6],[5,6,7],[6,7,8],[0,9,10],[9,10,11],[10,11,12],[0,13,14],[13,14,15],[14,15,16],[0,17,18],[17,18,19],[18,19,20],[0,1,2],[1,2,3],[2,3,4]];
const LN = ['WRIST','THUMB_CMC','THUMB_MCP','THUMB_IP','THUMB_TIP','INDEX_MCP','INDEX_PIP','INDEX_DIP','INDEX_TIP','MIDDLE_MCP','MIDDLE_PIP','MIDDLE_DIP','MIDDLE_TIP','RING_MCP','RING_PIP','RING_DIP','RING_TIP','PINKY_MCP','PINKY_PIP','PINKY_DIP','PINKY_TIP'];

function ang(p1, j, p2) {
    const v1 = [p1[0]-j[0], p1[1]-j[1]], v2 = [p2[0]-j[0], p2[1]-j[1]];
    const dot = v1[0]*v2[0]+v1[1]*v2[1];
    const m1 = Math.sqrt(v1[0]*v1[0]+v1[1]*v1[1])+1e-8, m2 = Math.sqrt(v2[0]*v2[0]+v2[1]*v2[1])+1e-8;
    return Math.acos(Math.max(-1, Math.min(1, dot/(m1*m2)))) * 180 / Math.PI;
}
function ppSingle(lm) {
    const w = lm[0], n = lm.map(p => [p[0]-w[0], p[1]-w[1]]);
    const dx = n[9][0], dy = n[9][1], h = Math.max(Math.sqrt(dx*dx+dy*dy), 1e-6);
    return n.map(p => [p[0]/h, p[1]/h]);
}
function angleErr(uLm, tLm) {
    let tot = 0, c = 0;
    for (const [p,j,d] of AT) { tot += Math.abs(ang(uLm[p],uLm[j],uLm[d]) - ang(tLm[p],tLm[j],tLm[d])); c++; }
    return tot/c;
}
// Boolean only -- never return `err` itself to a client. A continuous error
// value would let an attacker hill-climb/binary-search a pose it cannot see,
// turning /api/match into a far more powerful oracle than the matched/waiting
// indicator the original client already (intentionally, per its own §7.4
// comment) kept coarse for the on-screen skeleton color.
function isMatch(userLm, targetLm) {
    return angleErr(ppSingle(userLm), ppSingle(targetLm)) < MATCH_ANGLE_THRESH;
}

// Post-hoc keyframe verification (ORACLE_SAFE mode, docs/
// agentic_attack_test_2026-12-31.md §3.4/§6). When /api/match no longer leaks a
// per-probe matched bit, correctness is judged here instead: every keyframe
// pose must actually appear somewhere in the submitted trajectory (a frame
// within MATCH_ANGLE_THRESH of it). This is the SAME threshold the live oracle
// used, but applied once, after the fact, over the whole trajectory the client
// already has to send for scoring -- so it no longer hands the attacker a
// searchable yes/no signal per guess. Returns {hit:[bool...], allHit}.
const KEYFRAME_HOLD_RUN = 3; // consecutive in-threshold frames required to count a keyframe as "held"
function keyframesHit(segments, keyframes) {
    const hit = new Array(keyframes.length).fill(false);
    for (const seg of (segments || [])) {
        for (const kfi of [seg.fromKf, seg.toKf]) {
            const kf = keyframes[kfi];
            if (!kf || hit[kfi]) continue;
            const target = ppSingle(kf.allBaseLm[kf.frameIdx]);
            // Require a RUN of consecutive frames within threshold -- i.e. the
            // pose was actually HELD, not merely swept through for one frame.
            // Keyframes are velocity minima (the reference video pauses there),
            // so a human following the video naturally dwells; a synthetic
            // smoothstep/sweep trajectory passes through each pose for a single
            // frame and fails this. Closes the residual "plausible sweep still
            // trips a single-frame match" gap left by the oracle removal.
            let run = 0;
            for (const f of (seg.frames || [])) {
                if (f.lm && f.lm.length === LN.length && angleErr(ppSingle(f.lm), target) < MATCH_ANGLE_THRESH) {
                    if (++run >= KEYFRAME_HOLD_RUN) { hit[kfi] = true; break; }
                } else run = 0;
            }
        }
    }
    return { hit, allHit: hit.every(Boolean) };
}

function findKeyframes(baseLm) {
    if (!baseLm || baseLm.length < 10) return [0, Math.floor(baseLm.length/2), baseLm.length-1];
    const vel = [];
    for (let i=1;i<baseLm.length;i++){
        let s=0; for(let j=0;j<21;j++){ const dx=baseLm[i][j][0]-baseLm[i-1][j][0], dy=baseLm[i][j][1]-baseLm[i-1][j][1]; s+=Math.sqrt(dx*dx+dy*dy); }
        vel.push(s/21);
    }
    const w=5, sm=[];
    for(let i=0;i<vel.length;i++){ let s=0,c=0; for(let j=Math.max(0,i-w);j<=Math.min(vel.length-1,i+w);j++){s+=vel[j];c++;} sm.push(s/c); }
    const mins=[0];
    for(let i=5;i<sm.length-5;i++) if(sm[i]<sm[i-1]&&sm[i]<sm[i+1]&&sm[i]<0.005&&(mins.length===0||i-mins[mins.length-1]>15)) mins.push(i);
    mins.push(baseLm.length-1);
    if (mins.length<=4) return mins;
    const step = Math.floor(mins.length/3);
    return [mins[0], mins[step], mins[step*2], mins[mins.length-1]];
}

function pp(f){ if(!f||f.length<3)return null; return f.map(fr=>{ const w=fr[0],n=fr.map(p=>[p[0]-w[0],p[1]-w[1]]); const dx=n[9][0],dy=n[9][1],h=Math.max(Math.sqrt(dx*dx+dy*dy),1e-6); return n.map(p=>[p[0]/h,p[1]/h]); }); }
function rs(d,n){ if(!d||d.length<3)return null; if(d.length===n)return d; const r=[]; for(let t=0;t<n;t++){ const s=t/(n-1)*(d.length-1),lo=Math.floor(s),hi=Math.min(lo+1,d.length-1),f=s-lo; r.push(d[lo].map((p,i)=>[p[0]*(1-f)+d[hi][i][0]*f,p[1]*(1-f)+d[hi][i][1]*f])); } return r; }
function mA(t,b){ const tr=rs(t,b.length); if(!tr)return null; let tot=0,c=0; for(const[p,j,d]of AT){ let s=0; for(let i=0;i<b.length;i++) s+=Math.abs(ang(b[i][p],b[i][j],b[i][d])-ang(tr[i][p],tr[i][j],tr[i][d])); tot+=s/b.length;c++; } return tot/c; }
function mDA(t,b){ if(!t||t.length<3||!b||b.length<3)return null; const tr=rs(t,Math.round(b.length*1.2)); if(!tr)return null; let best=1e9; for(let sh=0;sh<=tr.length-b.length;sh++){ const s=tr.slice(sh,sh+b.length); let tot=0,c=0; for(const[p,j,d]of AT){ let sm=0; for(let i=0;i<b.length;i++) sm+=Math.abs(ang(b[i][p],b[i][j],b[i][d])-ang(s[i][p],s[i][j],s[i][d])); tot+=sm/b.length;c++; } best=Math.min(best,tot/c); } return best; }
function mAc(t,b){ const tr=rs(t,b.length); if(!tr||b.length<5)return null; function ac(d){ const r=[]; for(let i=1;i<d.length-1;i++){ let s=0,c=0; for(let j=1;j<21;j++){ const ax=d[i+1][j][0]-2*d[i][j][0]+d[i-1][j][0],ay=d[i+1][j][1]-2*d[i][j][1]+d[i-1][j][1]; s+=Math.sqrt(ax*ax+ay*ay);c++; } r.push(s/c); } return r; } const ba=ac(b),ta=ac(tr); if(ba.length!==ta.length)return null; let s=0; for(let i=0;i<ba.length;i++)s+=Math.abs(ba[i]-ta[i]); return s/ba.length; }
function es(raw,mx,dr,hi=false){ if(raw===null)return 0; const n=mx>0?raw/mx:0; return Math.max(0,Math.min(1,hi?dr*Math.min(1,n):dr*Math.max(0,1-n))); }
// How much the hand's *articulation* actually travels over a trajectory, as the
// average per-joint-angle range (90th minus 10th percentile, in degrees) across
// the frames. Uses joint ANGLES, not positions, so it is invariant to hand
// translation/scale AND robust to per-frame coordinate jitter -- a held pose
// with camera noise still reads ~a few degrees, while a real open<->close swing
// reads tens of degrees. (A naive summed path length instead accumulates jitter
// linearly and would let a jittered-but-static submission fake "motion".)
function angularTravel(frames){
    const det=(frames||[]).filter(f=>f&&f.length>=21);
    if(det.length<3)return 0;
    const series=AT.map(()=>[]);
    for(const fr of det) AT.forEach(([p,j,d],k)=>series[k].push(ang(fr[p],fr[j],fr[d])));
    const pct=(arr,q)=>{ const s=[...arr].sort((a,b)=>a-b); return s[Math.max(0,Math.min(s.length-1,Math.floor(q*(s.length-1))))]; };
    let tot=0; for(const s of series) tot+=pct(s,0.9)-pct(s,0.1);
    return tot/series.length;
}

// segments: [{fromKf, toKf, frames:[{t, lm|null}]}], keyframes: session's own
// keyframe list (each {allBaseLm, frameIdx, clipId}). Mirrors computeScores()
// in hand_captcha_prod.html line 887 exactly, except it reads allBaseLm from
// the server's private clip store instead of a value the client supplied.
function computeScores(segments, keyframes) {
    let allUserLm = [], allBaseLm = [];
    for (const seg of segments) {
        const det = seg.frames.filter(f => f.lm !== null && f.lm !== undefined).map(f => f.lm);
        if (det.length < 3) continue;
        const fromKf = keyframes[seg.fromKf], toKf = keyframes[seg.toKf];
        if (!fromKf || !toKf) continue;
        let baseSeg;
        if (fromKf.clipId === toKf.clipId) baseSeg = fromKf.allBaseLm.slice(fromKf.frameIdx, toKf.frameIdx+1);
        else baseSeg = [...fromKf.allBaseLm.slice(fromKf.frameIdx), ...toKf.allBaseLm.slice(0, toKf.frameIdx+1)];
        allUserLm.push(...det); allBaseLm.push(...baseSeg);
    }
    const tF = segments.reduce((s,seg)=>s+seg.frames.length,0), dC = allUserLm.length, dR = tF>0 ? dC/tF : 0;
    const bPP = pp(allBaseLm), tPP = pp(allUserLm);
    let rA=null, rDA=null, rAc=null;
    if (tPP && bPP && tPP.length>=3) { rA=mA(tPP,bPP); rDA=mDA(tPP,bPP); rAc=mAc(tPP,bPP); }
    const sA=es(rA,MX.angle,dR), sDA=es(rDA,MX.dtw_angle,dR), sAc=es(rAc,MX.accel,dR);
    const fin = sDA*W2.da + sAc*W2.ac + sA*W2.a;
    // Self-calibrating minimum-motion floor (see MIN_MOTION_FOLLOW_FRAC): the
    // submitted hand must travel at least a fraction of the clip's own joint-
    // path length. Catches the held-pose ("static open hand") submission that
    // otherwise clears THRESHOLD on velocity-shaped terms without reproducing
    // any of the open/close gesture.
    const userMotion = angularTravel(allUserLm), baseMotion = angularTravel(allBaseLm);
    const meetsMotionFloor = baseMotion <= 1e-6 ? true : (userMotion >= MIN_MOTION_FOLLOW_FRAC * baseMotion);
    return {
        totalSegments: segments.length, tF, dC, dR, rA, rDA, rAc, sA, sDA, sAc, captcha: fin,
        meetsSubmetricFloor: sA >= MIN_SUBMETRIC_A,
        userMotion, baseMotion, meetsMotionFloor,
    };
}

// Replay fingerprint for one segment's captured trajectory (see
// sessions.cjs isReplay/rememberFingerprint). Resampled to a fixed length and
// coarsely quantized so two independent live recordings of the *same* real
// motion still collide (ordinary camera/sensor noise washes out), while a
// genuinely different motion essentially never does. Returns null when there
// isn't enough signal to fingerprint meaningfully.
const FINGERPRINT_SAMPLES = 24, FINGERPRINT_GRID = 40;
function fingerprintSegment(frames) {
    const det = (frames || []).filter(f => f.lm).map(f => f.lm);
    if (det.length < 5) return null;
    const normalized = pp(det);
    const resampled = rs(normalized, FINGERPRINT_SAMPLES);
    if (!resampled) return null;
    const q = resampled.map(frame => frame.map(([x,y]) => [
        Math.round(x*FINGERPRINT_GRID)/FINGERPRINT_GRID,
        Math.round(y*FINGERPRINT_GRID)/FINGERPRINT_GRID,
    ]));
    return crypto.createHash('sha256').update(JSON.stringify(q)).digest('hex');
}

// Advisory-only "human catch-up" signature, not a pass/fail gate (see
// docs/security_remediation_2026-12-17.md -- this is a new, untested
// heuristic and a hard gate on it risks false-rejecting real users). Rao &
// Ballard (1999)'s predictive coding account, which 작품설명서 §2-나-2 already
// cites as the mechanism behind amodal completion of a moving occluded
// object, predicts a human reacting to a just-revealed new target should be
// *worse* in the first part of a segment than the last (closed-loop
// correction as the error feedback arrives), whereas a frame-independent
// estimator (MediaPipe-style) or a per-frame online HaMeR-class attacker
// without temporal memory has no reason to show that particular shape.
// Returns null when a segment is too short to split meaningfully.
function segmentRampSignature(segFrames, baseSeg) {
    const det = (segFrames || []).filter(f => f.lm !== null && f.lm !== undefined);
    if (det.length < 10 || !baseSeg || baseSeg.length < 10) return null;
    const userPP = pp(det.map(f => f.lm));
    const basePP = pp(baseSeg);
    if (!userPP || !basePP) return null;
    const baseRs = rs(basePP, userPP.length);
    if (!baseRs) return null;
    const half = Math.floor(userPP.length/2);
    const errAt = i => angleErr(userPP[i], baseRs[i]);
    let early = 0, late = 0;
    for (let i=0;i<half;i++) early += errAt(i);
    for (let i=half;i<userPP.length;i++) late += errAt(i);
    early /= half; late /= (userPP.length - half);
    return { early, late, ramp: early - late };
}

// Advisory-only, not a pass/fail gate: how the hand's joint angles moved together
// with the clip's over the whole session. corr is the shape agreement (-1..1),
// gain the share of the clip's movement that was reproduced. Movement is taken
// around each clip's own average pose; the cross-clip segment is left out.
// Collected so a limit can be studied on enough people first. null = not enough data.
function motionFollow(segments, keyframes) {
    const angles = lm => AT.map(([p,j,d]) => ang(lm[p], lm[j], lm[d]));
    const byClip = new Map();
    for (const seg of segments) {
        const from = keyframes[seg.fromKf], to = keyframes[seg.toKf];
        if (!from || !to || from.clipId !== to.clipId) continue;
        const user = (seg.frames || []).filter(f => f.lm).map(f => angles(f.lm));
        const clip = from.allBaseLm.slice(from.frameIdx, to.frameIdx+1).map(angles);
        if (user.length < 3 || clip.length < 2) continue;
        const g = byClip.get(from.clipId) || { user: [], clip: [] };
        clip.forEach((c, t) => {
            const x = t/(clip.length-1)*(user.length-1), lo = Math.floor(x), hi = Math.min(lo+1, user.length-1), f = x-lo;
            g.user.push(user[lo].map((v, i) => v*(1-f) + user[hi][i]*f));
            g.clip.push(c);
        });
        byClip.set(from.clipId, g);
    }
    let both = 0, uu = 0, cc = 0;
    for (const g of byClip.values()) for (let i = 0; i < AT.length; i++) {
        const mu = g.user.reduce((s, r) => s+r[i], 0)/g.user.length, mc = g.clip.reduce((s, r) => s+r[i], 0)/g.clip.length;
        g.clip.forEach((r, t) => { const u = g.user[t][i]-mu, c = r[i]-mc; both += u*c; uu += u*u; cc += c*c; });
    }
    const corr = both/Math.sqrt(uu*cc), gain = both/cc;
    return Number.isFinite(corr) && Number.isFinite(gain) ? { corr, gain } : null;
}

module.exports = {
    THRESHOLD, W2, MX, MATCH_ANGLE_THRESH, AT, LN, MIN_SUBMETRIC_A, MIN_MOTION_FOLLOW_FRAC, MIN_MOTION_FOLLOW_CORR,
    isMatch, keyframesHit, findKeyframes, computeScores, fingerprintSegment, segmentRampSignature, motionFollow,
    angleErr, ppSingle, // exported for server/transitions.cjs's pose-distance splice search
};
