/* Hand features shared by the browser client (guidance, calibration) and the
   server (scoring). Nothing here is secret: it never sees the target motion.

   Coordinates arriving here are already in the USER's own frame:
   x grows toward the user's right, y grows upward. toUserFrame() converts. */
(function (root) {
    'use strict';
    // Bend at MCP, PIP and DIP of the four fingers. The thumb is left out: its
    // open/closed range is small and differs a lot between people.
    const JOINTS = [[0,5,6],[5,6,7],[6,7,8],[0,9,10],[9,10,11],[10,11,12],
        [0,13,14],[13,14,15],[14,15,16],[0,17,18],[17,18,19],[18,19,20]];
    const PALM = [0, 5, 9, 13, 17];

    function angle(a, b, c) {
        const u = [0, 1, 2].map(i => a[i] - b[i]), v = [0, 1, 2].map(i => c[i] - b[i]);
        const n = Math.hypot(...u) * Math.hypot(...v);
        if (!(n > 0)) return 180;
        return Math.acos(Math.max(-1, Math.min(1, (u[0]*v[0] + u[1]*v[1] + u[2]*v[2]) / n))) * 180 / Math.PI;
    }
    // Twelve 3D joint angles in degrees; 180 is a straight joint.
    const jointAngles = points => JOINTS.map(([a, b, c]) => angle(points[a], points[b], points[c]));
    const mean = values => values.reduce((s, v) => s + v, 0) / values.length;
    function median(values) {
        const s = [...values].sort((a, b) => a - b), m = s.length >> 1;
        return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    }

    // [x, y, nearness] of the palm. The wrist and knuckles stay put when the
    // fingers bend. Nearness is log(palm size): one camera cannot measure
    // absolute distance, but size is inversely proportional to it.
    function handPosition(points) {
        const p = PALM.map(i => points[i]);
        const x = mean(p.map(q => q[0])), y = mean(p.map(q => q[1]));
        const span = 2 * Math.sqrt(mean(p.map(q => (q[0] - x) ** 2 + (q[1] - y) ** 2)));
        return [x, y, Math.log(Math.max(span, 1e-4))];
    }

    // MediaPipe image points -> user frame. A user-facing camera sees the
    // user's right hand on the LEFT of the raw image, hence 1 - x.
    // y is scaled by the aspect ratio so both axes use the same unit.
    function toUserFrame(landmarks, aspect, userFacing = true) {
        return landmarks.map(p => [userFacing ? 1 - p.x : p.x, (1 - p.y) * aspect]);
    }

    root.HandFeatures = { JOINTS, jointAngles, handPosition, toUserFrame, mean, median };
    if (typeof module !== 'undefined') module.exports = root.HandFeatures;
})(typeof window !== 'undefined' ? window : {});
