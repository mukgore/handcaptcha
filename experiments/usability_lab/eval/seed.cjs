// Evaluation only: makes the server deal the same clips to every variant.
let s = Number(process.env.LAB_SEED || 7) >>> 0;
// LAB_PAIR=custom03,custom05 forces the first challenge onto one clip pair.
const want = (process.env.LAB_PAIR || '').split(',').filter(Boolean).map(c => +c.slice(-2) - 1), queue = want.length === 2 ? [(want[0] + .5) / 8, ((want[1] > want[0] ? want[1] - 1 : want[1]) + .5) / 7] : [];
Math.random = () => { if (queue.length) return queue.shift(); s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
