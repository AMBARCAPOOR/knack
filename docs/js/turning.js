// Turns the loudness of a voice into a lathe-turned object.
// A "shape" is a list of numbers from 0 to 1, foot to top: quiet is narrow, loud is wide.
const NS = 'http://www.w3.org/2000/svg';
const BINS = 48;
const WIDTH = 120, HEIGHT = 230, CENTRE = 60, FLOOR = 218, RADIUS = 46, TILT = 0.17;

const FINISHES = [
  { body: '#e8c892', band: '#d63f2a' }, // birch, red band
  { body: '#c46a42', band: '#f1dcb4' }, // cherry, cream band
  { body: '#7d5138', band: '#e9b44c' }, // walnut, yellow band
  { body: '#dba656', band: '#2c4aa8' }, // oak, blue band
  { body: '#4f8a6b', band: '#f1dcb4' }, // green paint
  { body: '#d9a08c', band: '#7a2f2a' }, // pear, oxblood band
  { body: '#3a3f55', band: '#e8c892' }, // ebonised, bare band
];
let count = 0;

const clamp = (n, low = 0, high = 1) => Math.min(high, Math.max(low, n));
const at = (list, f) => {
  const x = clamp(f) * (list.length - 1), i = Math.floor(x);
  return list[i] + ((list[i + 1] ?? list[i]) - list[i]) * (x - i);
};

export function shapeFrom(levels, bins = BINS) {
  if (!levels.length) return Array(bins).fill(0.5);
  let shape = Array.from({ length: bins }, (_, i) => {
    const from = Math.floor((i / bins) * levels.length);
    const to = Math.max(from + 1, Math.floor(((i + 1) / bins) * levels.length));
    const part = levels.slice(from, to);
    return part.reduce((a, b) => a + b, 0) / part.length;
  });
  // A chisel can't follow every syllable, so ease the edges.
  for (let pass = 0; pass < 2; pass++) {
    shape = shape.map((v, i) => ((shape[i - 1] ?? v) + 2 * v + (shape[i + 1] ?? v)) / 4);
  }
  const low = Math.min(...shape), high = Math.max(...shape);
  return shape.map((v) => Math.round((high - low < 0.02 ? 0.5 : (v - low) / (high - low)) * 1000) / 1000);
}

export const shapeFromWords = (text) =>
  shapeFrom(text.split(/\s+/).filter(Boolean).map((word) => clamp(word.length / 12)));

const pickFinish = (seed) => {
  let hash = 7;
  for (const letter of String(seed)) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  return FINISHES[hash % FINISHES.length];
};

const svg = (tag, attributes = {}) => {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
};

export class Turning {
  constructor({ seed, label } = {}) {
    const id = `turn${++count}`;
    const finish = seed == null ? FINISHES[0] : pickFinish(seed);
    this.node = svg('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, class: 'turning', ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }) });
    const defs = svg('defs');
    const shade = svg('linearGradient', { id: `${id}s`, x1: CENTRE - RADIUS, x2: CENTRE + RADIUS, y1: 0, y2: 0, gradientUnits: 'userSpaceOnUse' });
    for (const [offset, colour, opacity] of [[0, '#000', 0.42], [0.2, '#000', 0.08], [0.34, '#fff', 0.34], [0.5, '#fff', 0], [0.8, '#000', 0.22], [1, '#000', 0.5]]) {
      shade.append(svg('stop', { offset, 'stop-color': colour, 'stop-opacity': opacity }));
    }
    const clip = svg('clipPath', { id: `${id}c` });
    this.clipBody = svg('path');
    clip.append(this.clipBody);
    defs.append(shade, clip);

    this.shadow = svg('ellipse', { cx: CENTRE + 5, cy: FLOOR + 3, fill: '#0b1230', opacity: 0.28 });
    this.body = svg('path', { fill: finish.body });
    this.marks = svg('g', { 'clip-path': `url(#${id}c)`, fill: 'none' });
    this.band = svg('path', { stroke: finish.band, 'stroke-width': 9 });
    this.lines = svg('path', { stroke: '#1a0e05', 'stroke-width': 0.9, opacity: 0.38 });
    this.marks.append(this.band, this.lines);
    this.light = svg('path', { fill: `url(#${id}s)` });
    this.top = svg('ellipse', { cx: CENTRE, fill: finish.body });
    this.topLight = svg('ellipse', { cx: CENTRE, fill: '#fff', opacity: 0.24 });
    this.node.append(defs, this.shadow, this.body, this.marks, this.light, this.top, this.topLight);
  }

  // turned: how much of the block has been carved so far, 0 to 1. The rest is still a plain cylinder.
  draw(shape, { seconds = 60, turned = 1 } = {}) {
    const tall = 118 + 82 * clamp(seconds / 120);
    const radius = (f) => (f > turned ? RADIUS * 0.94 : RADIUS * (0.24 + 0.76 * at(shape, turned ? f / turned : 0)));
    const y = (f) => FLOOR - RADIUS * TILT - f * tall + RADIUS * TILT * 0.4;
    const steps = 120, right = [], left = [];
    for (let i = 0; i <= steps; i++) {
      const f = i / steps, r = radius(f), h = y(f).toFixed(1);
      right.push(`${(CENTRE + r).toFixed(1)} ${h}`);
      left.unshift(`${(CENTRE - r).toFixed(1)} ${h}`);
    }
    const foot = radius(0), head = radius(1);
    const outline = `M${CENTRE - foot} ${y(0)}A${foot} ${foot * TILT} 0 0 0 ${CENTRE + foot} ${y(0)}L${right.join('L')}A${head} ${head * TILT} 0 0 0 ${CENTRE - head} ${y(1)}L${left.join('L')}Z`;
    for (const part of [this.body, this.clipBody, this.light]) part.setAttribute('d', outline);

    const ring = (f) => { const r = radius(f) + 0.6; return `M${CENTRE - r} ${y(f)}A${r} ${r * TILT} 0 0 0 ${CENTRE + r} ${y(f)}`; };
    let lines = '', widest = 0;
    shape.forEach((v, i) => {
      const f = (i / (shape.length - 1)) * turned;
      if (v > shape[widest]) widest = i;
      const before = shape[i - 1], after = shape[i + 1];
      if (before != null && after != null && ((v <= before && v < after) || (v >= before && v > after))) lines += ring(f);
    });
    if (turned > 0 && turned < 1) lines += ring(turned);
    this.lines.setAttribute('d', lines);
    this.band.setAttribute('d', turned ? ring((widest / (shape.length - 1)) * turned) : '');
    for (const [part, inset] of [[this.top, 0], [this.topLight, 2]]) {
      part.setAttribute('cy', y(1));
      part.setAttribute('rx', Math.max(1, head - inset));
      part.setAttribute('ry', Math.max(0.5, (head - inset) * TILT));
    }
    this.shadow.setAttribute('rx', foot + 9);
    this.shadow.setAttribute('ry', (foot + 9) * TILT);
    return this;
  }
}

// Listens to a microphone stream and reports how loud it is, 0 to 1.
export class Loudness {
  constructor(stream) {
    this.context = new (window.AudioContext || window.webkitAudioContext)();
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 2048;
    this.context.createMediaStreamSource(stream).connect(this.analyser);
    this.samples = new Float32Array(this.analyser.fftSize);
    this.context.resume?.();
  }
  read() {
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const s of this.samples) sum += s * s;
    const decibels = 20 * Math.log10(Math.sqrt(sum / this.samples.length) || 1e-6);
    return clamp((decibels + 58) / 46);
  }
  close() { this.context.close().catch(() => {}); }
}
