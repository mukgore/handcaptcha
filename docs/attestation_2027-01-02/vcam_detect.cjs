// Item 3: virtual-camera detection (defense-in-depth, NOT a standalone defense).
// Expands camera_check's name list and adds a device-enumeration heuristic.
// Everything here is client-reported and therefore spoofable by a pure-API
// attacker; it only raises the bar for off-the-shelf virtual-camera software.
'use strict';

// Expanded from camera_check.VIRTUAL_NAME (kept in sync; superset).
const VIRTUAL_NAME = new RegExp([
    '\\bobs\\b', 'virtual', 'vcam', 'manycam', 'snap camera', 'xsplit', 'splitcam',
    'webcamoid', 'youcam', 'v4l2', 'loopback', 'dummy', 'sparkocam', 'altercam',
    'avatarify', 'deepfacelive', '\\bndi\\b', 'e2esoft', 'vmix', 'streamlabs',
    'restream', 'mmhmm', 'fineshare', 'cyberlink', 'nvidia broadcast', 'logi capture',
    'camtwist', 'camo studio', 'droidcam(?!.*(iriun|phone))', 'iriun', 'epoccam',
    'obs-camera', 'unity video capture', 'magic camera', 'wirecast',
].join('|'), 'i');

const isVirtualName = label => typeof label === 'string' && VIRTUAL_NAME.test(label.slice(0, 200));

// devices: the navigator.mediaDevices.enumerateDevices() list the client reports:
// [{ kind:'videoinput'|'audioinput'|'audiooutput', deviceId, groupId, label }]
// Heuristics that tend to flag software cameras (each weak; combine):
function enumerationSuspicious(devices) {
    const d = Array.isArray(devices) ? devices : [];
    const cams = d.filter(x => x && x.kind === 'videoinput');
    const reasons = [];
    if (cams.some(c => isVirtualName(c.label))) reasons.push('virtual_name');
    // A real integrated/USB camera usually shares a groupId with an audio device
    // (the same physical unit); a lone videoinput whose groupId pairs with nothing
    // is a common virtual-camera signature.
    for (const c of cams) {
        if (!c.groupId) { reasons.push('no_group'); continue; }
        const paired = d.some(x => x !== c && x.groupId === c.groupId && x.kind !== 'videoinput');
        if (!paired && cams.length === 1) reasons.push('unpaired_group');
    }
    // duplicate/empty labels across multiple cams (clones) or blank deviceId.
    const labels = cams.map(c => (c.label || '').trim());
    if (labels.length > 1 && new Set(labels).size < labels.length) reasons.push('duplicate_labels');
    if (cams.some(c => !c.deviceId)) reasons.push('blank_device_id');
    return { suspicious: reasons.length > 0, reasons: [...new Set(reasons)] };
}
module.exports = { isVirtualName, enumerationSuspicious, VIRTUAL_NAME };
