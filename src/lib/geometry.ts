// Tiny isometric vector renderer used to draw LEGO-style parts.
// Units: 1 = one stud pitch (8 mm). Plate height = 0.4, brick height = 1.2.
// Output is a list of 2D shapes (screen space, y down) that can be turned into
// SVG elements or PDF path operators.

export type V2 = [number, number];
export type V3 = [number, number, number];
export type Axis = "x" | "y" | "z";

export interface Shape {
  pts: V2[];
  closed: boolean;
  fill: number | null; // gray 0 (black) .. 1 (white)
  stroke: number | null;
  w: number; // relative line weight
  face?: boolean; // shaded surface (whitened in line-art style)
}

const COS30 = Math.cos(Math.PI / 6);
export const proj = (p: V3): V2 => [(p[0] - p[1]) * COS30, (p[0] + p[1]) * 0.5 - p[2]];
const depthOf = (p: V3) => p[0] + p[1] + p[2];

const LIGHT: V3 = [0.6, 0.83, 1];
export function shade(n: V3): number {
  const len = Math.hypot(n[0], n[1], n[2]) || 1;
  let g = 0;
  for (let i = 0; i < 3; i++) {
    const c = n[i] / len;
    g += c * c * (c > 0 ? LIGHT[i] : 0.42);
  }
  return g;
}

export class Drawing {
  shapes: Shape[] = [];

  face(pts: V3[], gray: number) {
    this.shapes.push({ pts: pts.map(proj), closed: true, fill: gray, stroke: gray, w: 0.45, face: true });
  }

  poly(pts: V3[], fill: number | null, stroke: number | null = 0, w = 1, face = false) {
    this.shapes.push({ pts: pts.map(proj), closed: true, fill, stroke, w, face });
  }

  poly2(pts: V2[], fill: number | null, stroke: number | null = 0, w = 1, face = false) {
    this.shapes.push({ pts, closed: true, fill, stroke, w, face });
  }

  line(pts: V3[], w = 1) {
    this.shapes.push({ pts: pts.map(proj), closed: false, fill: null, stroke: 0, w });
  }
}

const AXIS_VEC: Record<Axis, V3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

export function mapAxis(axis: Axis, u: number, v: number, t: number): V3 {
  if (axis === "z") return [u, v, t];
  if (axis === "y") return [u, t, v];
  return [t, u, v];
}

function signedArea(pts: V2[]) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function dedupe(pts: V2[]): V2[] {
  const out: V2[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-6) out.push(p);
  }
  while (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 1e-6) {
    out.pop();
  }
  return out;
}

/** Extrude a 2D outline (u,v) along an axis from t0 to t1, drawing visible faces. */
export function extrude(
  d: Drawing,
  outline: V2[],
  axis: Axis,
  t0: number,
  t1: number,
  opts: { smoothDeg?: number; capFill?: number } = {},
) {
  const pts = dedupe(outline);
  const n = pts.length;
  if (n < 3) return;
  const sgn = signedArea(pts) > 0 ? 1 : -1;
  const m = (p: V2, t: number) => mapAxis(axis, p[0], p[1], t);
  const normals: V3[] = [];
  const vis: boolean[] = [];
  const dirs: V2[] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    const du = q[0] - p[0];
    const dv = q[1] - p[1];
    const len = Math.hypot(du, dv) || 1;
    dirs.push([du / len, dv / len]);
    const nn = mapAxis(axis, (sgn * dv) / len, (-sgn * du) / len, 0);
    normals.push(nn);
    vis.push(nn[0] + nn[1] + nn[2] > 1e-6);
  }
  const cosLim = Math.cos(((opts.smoothDeg ?? 24) * Math.PI) / 180);
  const hard: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const a = dirs[(i - 1 + n) % n];
    const b = dirs[i];
    hard.push(a[0] * b[0] + a[1] * b[1] < cosLim);
  }
  const faces: { i: number; depth: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (!vis[i]) continue;
    const p = pts[i];
    const q = pts[(i + 1) % n];
    const c = m([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], (t0 + t1) / 2);
    faces.push({ i, depth: depthOf(c) });
  }
  faces.sort((a, b) => a.depth - b.depth);
  for (const { i } of faces) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    d.face([m(p, t0), m(q, t0), m(q, t1), m(p, t1)], shade(normals[i]));
    d.line([m(p, t0), m(q, t0)]);
    if (hard[i] || !vis[(i - 1 + n) % n]) d.line([m(p, t0), m(p, t1)]);
    const ni = (i + 1) % n;
    if (hard[ni] || !vis[ni]) d.line([m(q, t0), m(q, t1)]);
  }
  d.poly(
    pts.map((p) => m(p, t1)),
    opts.capFill ?? shade(AXIS_VEC[axis]),
    0,
    1,
    true,
  );
}

export function circle2(cu: number, cv: number, r: number, n = 32, a0 = 0, a1 = Math.PI * 2): V2[] {
  const out: V2[] = [];
  const full = Math.abs(a1 - a0 - Math.PI * 2) < 1e-9;
  const steps = full ? n : Math.max(2, Math.round((n * Math.abs(a1 - a0)) / (Math.PI * 2)));
  for (let k = 0; k < (full ? steps : steps + 1); k++) {
    const a = a0 + ((a1 - a0) * k) / steps;
    out.push([cu + r * Math.cos(a), cv + r * Math.sin(a)]);
  }
  return out;
}

/** Vertical cylinder / frustum with soft banded shading. */
export function cylZ(d: Drawing, cx: number, cy: number, z0: number, z1: number, r0: number, r1 = r0, top = true) {
  const BANDS = 6;
  const SUB = 4;
  const a0 = -Math.PI / 4;
  const pt = (a: number, r: number, z: number): V3 => [cx + r * Math.cos(a), cy + r * Math.sin(a), z];
  for (let b = 0; b < BANDS; b++) {
    const s = a0 + (Math.PI * b) / BANDS;
    const e = a0 + (Math.PI * (b + 1)) / BANDS;
    const poly: V3[] = [];
    for (let k = 0; k <= SUB; k++) poly.push(pt(s + ((e - s) * k) / SUB, r0, z0));
    for (let k = SUB; k >= 0; k--) poly.push(pt(s + ((e - s) * k) / SUB, r1, z1));
    const mid = (s + e) / 2;
    d.face(poly, shade([Math.cos(mid), Math.sin(mid), (r0 - r1) / Math.max(0.01, z1 - z0)]));
  }
  const outline: V3[] = [];
  const N = BANDS * SUB;
  for (let k = 0; k <= N; k++) outline.push(pt(a0 + (Math.PI * k) / N, r0, z0));
  for (let k = N; k >= 0; k--) outline.push(pt(a0 + (Math.PI * k) / N, r1, z1));
  d.poly(outline, null, 0, 1);
  if (top) d.poly(circle2(cx, cy, r1, 36).map(([u, v]) => [u, v, z1] as V3), 1, 0, 1, true);
}

export function stud(d: Drawing, x: number, y: number, z: number) {
  cylZ(d, x, y, z, z + 0.18, 0.3);
}

export function studs(d: Drawing, cells: V2[], z: number) {
  [...cells].sort((a, b) => a[0] + a[1] - (b[0] + b[1])).forEach(([x, y]) => stud(d, x, y, z));
}

function clipConvex(subject: V2[], clipper: V2[]): V2[] {
  const s = signedArea(clipper) > 0 ? 1 : -1;
  let out = subject;
  for (let i = 0; i < clipper.length && out.length; i++) {
    const a = clipper[i];
    const b = clipper[(i + 1) % clipper.length];
    const inside = (p: V2) => s * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) >= 0;
    const hit = (p: V2, q: V2): V2 => {
      const x1 = p[0], y1 = p[1], x2 = q[0], y2 = q[1];
      const x3 = a[0], y3 = a[1], x4 = b[0], y4 = b[1];
      const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4) || 1e-9;
      const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
      return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
    };
    const input = out;
    out = [];
    for (let j = 0; j < input.length; j++) {
      const cur = input[j];
      const prev = input[(j - 1 + input.length) % input.length];
      const ci = inside(cur);
      const pi = inside(prev);
      if (ci) {
        if (!pi) out.push(hit(prev, cur));
        out.push(cur);
      } else if (pi) out.push(hit(prev, cur));
    }
  }
  return out;
}

/** Round (pin) hole on a face perpendicular to `axis`, centered at c. */
export function hole(d: Drawing, c: V3, axis: Axis, r = 0.24, ring = 0) {
  const ring3 = (rad: number, off: number) => {
    const ax = AXIS_VEC[axis];
    return circle2(0, 0, rad, 36).map(([u, v]) => {
      const p = mapAxis(axis, u, v, 0);
      return proj([c[0] + p[0] - ax[0] * off, c[1] + p[1] - ax[1] * off, c[2] + p[2] - ax[2] * off]);
    });
  };
  if (ring) d.poly2(ring3(r * ring, 0), null, 0, 0.55);
  const outer = ring3(r, 0);
  const inner = ring3(r, 0.55);
  d.poly2(outer, 0.55, null, 1, true);
  const dark = clipConvex(inner, outer);
  if (dark.length > 2) d.poly2(dark, 0.12, null);
  d.poly2(outer, null, 0, 0.9);
}

export function plus2(cu: number, cv: number, R = 0.3, a = 0.09): V2[] {
  const P: V2[] = [
    [-a, -R], [a, -R], [a, -a], [R, -a], [R, a], [a, a],
    [a, R], [-a, R], [-a, a], [-R, a], [-R, -a], [-a, -a],
  ];
  return P.map(([u, v]) => [cu + u, cv + v]);
}

/** Flat polygon lying in plane perpendicular to axis at position t. */
export function flat(d: Drawing, pts: V2[], axis: Axis, t: number, fill: number, w = 0.8) {
  d.poly(pts.map(([u, v]) => mapAxis(axis, u, v, t)), fill, 0, w);
}

/** Axle (cross) hole on a face. */
export function axleHole(d: Drawing, cu: number, cv: number, axis: Axis, t: number, R = 0.26) {
  flat(d, plus2(cu, cv, R, R * 0.32), axis, t, 0.12);
}

export function bbox(shapes: Shape[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of shapes)
    for (const [x, y] of s.pts) {
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  if (!isFinite(x0)) return { x: 0, y: 0, w: 1, h: 1 };
  return { x: x0, y: y0, w: Math.max(1e-6, x1 - x0), h: Math.max(1e-6, y1 - y0) };
}
