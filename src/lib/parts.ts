import {
  Drawing,
  axleHole,
  circle2,
  cylZ,
  extrude,
  hole,
  plus2,
  stud,
  studs,
  type V2,
  type V3,
} from "./geometry";

export const CATEGORIES = [
  "Bricks",
  "Plates",
  "Tiles",
  "Slopes",
  "Curved",
  "Round",
  "Arches",
  "Wedges",
  "Brackets",
  "Beams",
  "Technic Bricks",
  "Axles & Pins",
  "Gears",
] as const;
export type Category = string;

export interface Part {
  id: string;
  name: string;
  cat: Category;
  drawingId?: string | null;
  build: () => Drawing;
}

const PL = 0.4;
const BR = 1.2;

const rect = (x0: number, y0: number, x1: number, y1: number): V2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

function grid(L: number, W: number, x0 = 0, y0 = 0): V2[] {
  const out: V2[] = [];
  for (let i = 0; i < L; i++) for (let j = 0; j < W; j++) out.push([x0 + i + 0.5, y0 + j + 0.5]);
  return out;
}

function pointInPoly(p: V2, poly: V2[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function distSeg(p: V2, a: V2, b: V2) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

function cellsInside(poly: V2[], L: number, W: number, margin = 0.32): V2[] {
  return grid(L, W).filter((c) => {
    if (!pointInPoly(c, poly)) return false;
    for (let i = 0; i < poly.length; i++) if (distSeg(c, poly[i], poly[(i + 1) % poly.length]) < margin) return false;
    return true;
  });
}

// ---------- builders ----------

function block(L: number, W: number, H: number, withStuds = true) {
  const d = new Drawing();
  extrude(d, rect(0, 0, L, W), "z", 0, H);
  if (withStuds) studs(d, grid(L, W), H);
  return d;
}

function shaped(outline: V2[], L: number, W: number, H: number, withStuds = true, cells?: V2[]) {
  const d = new Drawing();
  extrude(d, outline, "z", 0, H);
  if (withStuds) studs(d, cells ?? cellsInside(outline, L, W), H);
  return d;
}

function jumper(L: number, W: number) {
  const d = new Drawing();
  extrude(d, rect(0, 0, L, W), "z", 0, PL);
  stud(d, L / 2, W / 2, PL);
  return d;
}

function sideStudBlock(L: number, n: number) {
  const d = block(L, 1, BR);
  for (let i = 0; i < n; i++) extrude(d, circle2(i + 0.5, 0.6, 0.3, 28), "y", 1, 1.18);
  return d;
}

type Profile = "straight" | "curve" | "round";

function slope(L: number, W: number, H: number, F: number, lip = 0.3, profile: Profile = "straight") {
  const d = new Drawing();
  const sec: V2[] = [
    [0, 0],
    [L, 0],
    [L, lip],
  ];
  if (profile === "straight") sec.push([F, H]);
  else {
    const N = 18;
    for (let k = 1; k <= N; k++) {
      const t = 1 - k / N;
      const f = profile === "curve" ? Math.cos((t * Math.PI) / 2) : Math.sqrt(Math.max(0, 1 - t * t));
      sec.push([F + (L - F) * t, lip + (H - lip) * f]);
    }
  }
  sec.push([0, H]);
  extrude(d, sec, "y", 0, W);
  if (F > 0) studs(d, grid(F, W), H);
  return d;
}

function invSlope(L: number, W: number, H: number, Fb: number, lip = 0.3) {
  const d = new Drawing();
  extrude(
    d,
    [
      [0, 0],
      [Fb, 0],
      [L, H - lip],
      [L, H],
      [0, H],
    ],
    "y",
    0,
    W,
  );
  studs(d, grid(L, W), H);
  return d;
}

function doubleSlope(L: number, W: number, H: number, lip = 0.3) {
  const d = new Drawing();
  extrude(
    d,
    [
      [0, 0],
      [L, 0],
      [L, lip],
      [L / 2, H],
      [0, lip],
    ],
    "y",
    0,
    W,
  );
  return d;
}

function arch(L: number, H: number, leg: number, rise: number) {
  const d = new Drawing();
  const sec: V2[] = [
    [0, 0],
    [leg, 0],
  ];
  const cx = L / 2;
  const rx = L / 2 - leg;
  const N = 24;
  for (let k = 1; k < N; k++) {
    const a = Math.PI - (Math.PI * k) / N;
    sec.push([cx + rx * Math.cos(a), rise * Math.sin(a)]);
  }
  sec.push([L - leg, 0], [L, 0], [L, H], [0, H]);
  extrude(d, sec, "y", 0, 1, { smoothDeg: 20 });
  studs(d, grid(L, 1), H);
  return d;
}

function roundPart(r: number, H: number, cells: V2[], opts: { axle?: boolean; cx?: number } = {}) {
  const d = new Drawing();
  const c = opts.cx ?? r;
  cylZ(d, c, c, 0, H, r);
  if (opts.axle) axleHole(d, c, c, "z", H, 0.22);
  studs(d, cells, H);
  return d;
}

function cone() {
  const d = new Drawing();
  cylZ(d, 0.5, 0.5, 0, 0.16, 0.48, 0.48, false);
  cylZ(d, 0.5, 0.5, 0.16, BR, 0.48, 0.3);
  stud(d, 0.5, 0.5, BR);
  return d;
}

function dish() {
  const d = new Drawing();
  cylZ(d, 1, 1, 0, 0.1, 1, 1, false);
  cylZ(d, 1, 1, 0.1, 0.42, 1, 0.42);
  stud(d, 1, 1, 0.42);
  return d;
}

function quarter(r: number, H: number) {
  const d = new Drawing();
  extrude(d, [[0, 0], ...circle2(0, 0, r, 48, 0, Math.PI / 2)], "z", 0, H);
  return d;
}

function macaroni() {
  const d = new Drawing();
  const outline: V2[] = [...circle2(0, 0, 2, 48, 0, Math.PI / 2), ...circle2(0, 0, 1, 48, Math.PI / 2, 0)];
  extrude(d, outline, "z", 0, BR);
  const cells: V2[] = [0.32, 0.785, 1.25].map((a) => [1.5 * Math.cos(a), 1.5 * Math.sin(a)]);
  studs(d, cells, BR);
  return d;
}

function bracket(F: number, W: number, rows: number) {
  const d = new Drawing();
  extrude(d, rect(0, 0, F, W), "z", 0, PL);
  studs(d, grid(F, W), PL);
  const Hv = rows + 0.2;
  extrude(d, rect(F, 0, F + 0.4, W), "z", 0, Hv);
  const side: V2[] = [];
  for (let j = 0; j < W; j++) for (let r = 0; r < rows; r++) side.push([j + 0.5, 0.7 + r]);
  side
    .sort((a, b) => a[0] + a[1] - (b[0] + b[1]))
    .forEach(([y, z]) => extrude(d, circle2(y, z, 0.3, 28), "x", F + 0.4, F + 0.58));
  return d;
}

// ---- Technic ----
const BR_R = 0.45;

function stadium(n: number, R = BR_R): V2[] {
  return [...circle2(0, 0, R, 32, Math.PI / 2, (3 * Math.PI) / 2), ...circle2(n - 1, 0, R, 32, -Math.PI / 2, Math.PI / 2)];
}

function beam(n: number, thick = 0.9, axleAt: number[] = []) {
  const d = new Drawing();
  extrude(d, stadium(n), "z", 0, thick);
  for (let i = 0; i < n; i++) {
    if (axleAt.includes(i)) axleHole(d, i, 0, "z", thick, 0.24);
    else hole(d, [i, 0, thick], "z", 0.24);
  }
  return d;
}

function lBeam(A: number, B: number) {
  const d = new Drawing();
  const R = BR_R;
  const outline: V2[] = [
    ...circle2(A - 1, 0, R, 32, -Math.PI / 2, Math.PI / 2),
    [R, R],
    ...circle2(0, B - 1, R, 32, 0, Math.PI),
    ...circle2(0, 0, R, 32, Math.PI, (3 * Math.PI) / 2),
  ];
  extrude(d, outline, "z", 0, 0.9);
  for (let i = 0; i < A; i++) hole(d, [i, 0, 0.9], "z", 0.24);
  for (let j = 1; j < B; j++) hole(d, [0, j, 0.9], "z", 0.24);
  return d;
}

function technicBrick(n: number, axle = false) {
  const d = block(n, 1, BR);
  const positions = n === 1 ? [0.5] : Array.from({ length: n - 1 }, (_, i) => i + 1);
  for (const x of positions) {
    if (axle) {
      d.poly(circle2(x, 0.72, 0.31, 36).map(([u, v]) => [u, 1, v] as V3), null, 0, 0.55);
      axleHole(d, x, 0.72, "y", 1, 0.25);
    } else hole(d, [x, 1, 0.72], "y", 0.24, 1.3);
  }
  return d;
}

function technicPlate(L: number) {
  const d = new Drawing();
  extrude(d, rect(0, 0, L, 2), "z", 0, PL);
  for (let i = 1; i < L; i++) hole(d, [i, 1, PL], "z", 0.2);
  studs(d, grid(L, 2), PL);
  return d;
}

function axle(n: number) {
  const d = new Drawing();
  extrude(d, plus2(0, 0, 0.3, 0.09), "x", 0, n);
  return d;
}

type Seg = { x0: number; x1: number; r: number; kind?: "axle" | "pin" };

function shaft(segs: Seg[], end: "pin" | "axle" | "bush" | "none" = "none", ridges = false) {
  const d = new Drawing();
  for (const s of segs) {
    if (s.kind === "axle") extrude(d, plus2(0, 0, 0.3, 0.09), "x", s.x0, s.x1);
    else {
      extrude(d, circle2(0, 0, s.r, 36), "x", s.x0, s.x1);
      if (ridges && s.kind === "pin" && s.x1 - s.x0 > 0.5) {
        for (const a of [0.55, 0.95]) {
          const y = s.r * Math.cos(a) * 1.01;
          const z = s.r * Math.sin(a) * 1.01;
          d.line(
            [
              [s.x0 + 0.12, y, z],
              [s.x1 - 0.12, y, z],
            ],
            0.55,
          );
        }
      }
    }
  }
  const last = segs[segs.length - 1];
  if (end === "pin") {
    hole(d, [last.x1, 0, 0], "x", 0.17);
    d.poly(
      rect(-0.04, -last.r, 0.04, -0.17).map(([u, v]) => [last.x1, u, v] as V3),
      0.12,
      0,
      0.6,
    );
  }
  if (end === "bush") axleHole(d, 0, 0, "x", last.x1, 0.22);
  return d;
}

function gear(N: number, thick = 0.45) {
  const d = new Drawing();
  const tip = (N / 2 + 1) / 8;
  const root = (N / 2 - 1.25) / 8;
  const pts: V2[] = [];
  const p = (Math.PI * 2) / N;
  for (let k = 0; k < N; k++) {
    const a = k * p;
    const pol = (r: number, t: number): V2 => [r * Math.cos(a + t * p), r * Math.sin(a + t * p)];
    pts.push(pol(root, 0), pol(tip, 0.22), pol(tip, 0.48), pol(root, 0.7));
  }
  extrude(d, pts, "z", 0, thick, { smoothDeg: 8 });
  if (N >= 16) {
    d.poly(
      circle2(0, 0, root * 0.82, 48).map(([u, v]) => [u, v, thick] as V3),
      null,
      0,
      0.55,
    );
  }
  if (N >= 24) {
    d.poly(
      circle2(0, 0, 0.5, 40).map(([u, v]) => [u, v, thick] as V3),
      null,
      0,
      0.55,
    );
  }
  if (N >= 40) {
    for (const [x, y] of [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
    ] as V2[])
      hole(d, [x, y, thick], "z", 0.24);
  }
  axleHole(d, 0, 0, "z", thick, 0.26);
  return d;
}

// ---------- catalog ----------

const parts: Part[] = [];
const add = (id: string, name: string, cat: Category, build: () => Drawing) => parts.push({ id, name, cat, build });

// Bricks
(
  [
    [1, 1, "3005"], [1, 2, "3004"], [1, 3, "3622"], [1, 4, "3010"], [1, 6, "3009"], [1, 8, "3008"],
    [1, 10, "6111"], [1, 12, "6112"], [1, 16, "2465"], [2, 2, "3003"], [2, 3, "3002"], [2, 4, "3001"],
    [2, 6, "2456"], [2, 8, "3007"], [2, 10, "3006"], [4, 6, "2356"], [4, 10, "6212"], [4, 12, "4202"],
  ] as [number, number, string][]
).forEach(([w, l, id]) => add(id, `Brick ${w}×${l}`, "Bricks", () => block(l, w, BR)));
(
  [
    ["3245", 1, 2, 2], ["14716", 1, 1, 3], ["22886", 1, 2, 3], ["2453", 1, 1, 5], ["2454", 1, 2, 5],
    ["49311", 1, 4, 3], ["3754", 1, 6, 5], ["30145", 2, 2, 3],
  ] as [string, number, number, number][]
).forEach(([id, w, l, h]) => add(id, `Brick ${w}×${l}×${h}`, "Bricks", () => block(l, w, BR * h)));
add("2357", "Brick 2×2 Corner", "Bricks", () =>
  shaped([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]], 2, 2, BR),
);
add("87087", "Brick 1×1 with Stud on Side", "Bricks", () => sideStudBlock(1, 1));
add("11211", "Brick 1×2 with 2 Studs on Side", "Bricks", () => sideStudBlock(2, 2));
add("30414", "Brick 1×4 with 4 Studs on Side", "Bricks", () => sideStudBlock(4, 4));

// Plates
(
  [
    [1, 1, "3024"], [1, 2, "3023"], [1, 3, "3623"], [1, 4, "3710"], [1, 6, "3666"], [1, 8, "3460"],
    [1, 10, "4477"], [1, 12, "60479"], [2, 2, "3022"], [2, 3, "3021"], [2, 4, "3020"], [2, 6, "3795"],
    [2, 8, "3034"], [2, 10, "3832"], [2, 12, "2445"], [2, 16, "4282"], [3, 3, "11212"], [4, 4, "3031"],
    [4, 6, "3032"], [4, 8, "3035"], [4, 10, "3030"], [4, 12, "3029"], [6, 6, "3958"], [6, 8, "3036"],
    [6, 10, "3033"], [6, 12, "3028"], [6, 14, "3456"], [6, 16, "3027"], [6, 24, "3026"], [8, 8, "41539"],
    [8, 16, "92438"], [16, 16, "91405"],
  ] as [number, number, string][]
).forEach(([w, l, id]) => add(id, `Plate ${w}×${l}`, "Plates", () => block(l, w, PL)));
add("2420", "Plate 2×2 Corner", "Plates", () => shaped([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]], 2, 2, PL));
add("2639", "Plate 4×4 Corner", "Plates", () => shaped([[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]], 4, 4, PL));
add("15573", "Plate 1×2 with 1 Stud", "Plates", () => jumper(2, 1));
add("87580", "Plate 2×2 with 1 Stud", "Plates", () => jumper(2, 2));

// Tiles
(
  [
    [1, 1, "3070"], [1, 2, "3069"], [1, 3, "63864"], [1, 4, "2431"], [1, 6, "6636"], [1, 8, "4162"],
    [2, 2, "3068"], [2, 3, "26603"], [2, 4, "87079"], [2, 6, "69729"], [6, 6, "10202"],
  ] as [number, number, string][]
).forEach(([w, l, id]) => add(id, `Tile ${w}×${l}`, "Tiles", () => block(l, w, PL, false)));
add("14719", "Tile 2×2 Corner", "Tiles", () => shaped([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]], 2, 2, PL, false));
add("98138", "Tile 1×1 Round", "Tiles", () => roundPart(0.48, PL, [], { cx: 0.5 }));
add("14769", "Tile 2×2 Round", "Tiles", () => roundPart(1, PL, []));
add("25269", "Tile 1×1 Quarter Round", "Tiles", () => quarter(1, PL));
add("27925", "Tile 2×2 Quarter Round", "Tiles", () => quarter(2, PL));

// Slopes
add("3040", "Slope 45° 2×1", "Slopes", () => slope(2, 1, BR, 1));
add("3039", "Slope 45° 2×2", "Slopes", () => slope(2, 2, BR, 1));
add("3038", "Slope 45° 2×3", "Slopes", () => slope(2, 3, BR, 1));
add("3037", "Slope 45° 2×4", "Slopes", () => slope(2, 4, BR, 1));
add("4286", "Slope 33° 3×1", "Slopes", () => slope(3, 1, BR, 1));
add("3298", "Slope 33° 3×2", "Slopes", () => slope(3, 2, BR, 1));
add("4161", "Slope 33° 3×3", "Slopes", () => slope(3, 3, BR, 1));
add("3297", "Slope 33° 3×4", "Slopes", () => slope(3, 4, BR, 1));
add("54200", "Slope 30° 1×1×2/3", "Slopes", () => slope(1, 1, 0.8, 0, 0.1));
add("85984", "Slope 30° 1×2×2/3", "Slopes", () => slope(2, 1, 0.8, 0, 0.1));
add("60477", "Slope 18° 4×1", "Slopes", () => slope(4, 1, BR, 1, 0.4));
add("60481", "Slope 65° 2×1×2", "Slopes", () => slope(2, 1, BR * 2, 1));
add("4460", "Slope 75° 2×1×3", "Slopes", () => slope(2, 1, BR * 3, 1));
add("3044", "Slope 45° 2×1 Double", "Slopes", () => doubleSlope(2, 1, BR));
add("3043", "Slope 45° 2×2 Double", "Slopes", () => doubleSlope(2, 2, BR));
add("3665", "Slope Inverted 45° 2×1", "Slopes", () => invSlope(2, 1, BR, 1));
add("3660", "Slope Inverted 45° 2×2", "Slopes", () => invSlope(2, 2, BR, 1));
add("4287", "Slope Inverted 33° 3×1", "Slopes", () => invSlope(3, 1, BR, 1));
add("3747", "Slope Inverted 33° 3×2", "Slopes", () => invSlope(3, 2, BR, 1));

// Curved
add("11477", "Slope Curved 2×1", "Curved", () => slope(2, 1, 0.8, 0, 0.12, "curve"));
add("50950", "Slope Curved 3×1", "Curved", () => slope(3, 1, 0.8, 0, 0.12, "curve"));
add("61678", "Slope Curved 4×1", "Curved", () => slope(4, 1, BR, 0, 0.15, "curve"));
add("42022", "Slope Curved 6×1", "Curved", () => slope(6, 1, BR, 0, 0.15, "curve"));
add("15068", "Slope Curved 2×2", "Curved", () => slope(2, 2, 0.8, 0, 0.12, "curve"));
add("24309", "Slope Curved 3×2", "Curved", () => slope(3, 2, 0.8, 0, 0.12, "curve"));
add("93606", "Slope Curved 4×2", "Curved", () => slope(4, 2, 0.8, 0, 0.12, "curve"));
add("6091", "Brick 2×1×1 1/3 Curved Top", "Curved", () => slope(2, 1, 1.6, 1, 0, "round"));

// Round
add("3062", "Brick 1×1 Round", "Round", () => roundPart(0.48, BR, [[0.5, 0.5]], { cx: 0.5 }));
add("3941", "Brick 2×2 Round", "Round", () => roundPart(1, BR, grid(2, 2)));
add("4073", "Plate 1×1 Round", "Round", () => roundPart(0.48, PL, [[0.5, 0.5]], { cx: 0.5 }));
add("4032", "Plate 2×2 Round with Axle Hole", "Round", () => roundPart(1, PL, grid(2, 2), { axle: true }));
add("60474", "Plate 4×4 Round", "Round", () =>
  roundPart(2, PL, grid(4, 4).filter(([x, y]) => Math.hypot(x - 2, y - 2) < 1.7)),
);
add("4589", "Cone 1×1", "Round", cone);
add("4740", "Dish 2×2 Inverted", "Round", dish);
add("3063", "Brick 2×2 Round Corner", "Round", macaroni);

// Arches
add("4490", "Arch 1×3", "Arches", () => arch(3, BR, 1, 0.55));
add("3659", "Arch 1×4", "Arches", () => arch(4, BR, 1, 0.8));
add("3455", "Arch 1×6", "Arches", () => arch(6, BR, 1, 0.9));
add("6182", "Arch 1×4×2", "Arches", () => arch(4, BR * 2, 1, 1.8));
add("3307", "Arch 1×6×2", "Arches", () => arch(6, BR * 2, 1, 1.8));
add("3308", "Arch 1×8×2", "Arches", () => arch(8, BR * 2, 1, 1.9));

// Wedges
const wedgeR4: V2[] = [[0, 0], [4, 0], [4, 1], [2, 2], [0, 2]];
const wedgeL4: V2[] = [[0, 0], [2, 0], [4, 1], [4, 2], [0, 2]];
const wedgeR3: V2[] = [[0, 0], [3, 0], [3, 1], [1, 2], [0, 2]];
const wedgeL3: V2[] = [[0, 0], [1, 0], [3, 1], [3, 2], [0, 2]];
add("41769", "Wedge Plate 4×2 Right", "Wedges", () => shaped(wedgeR4, 4, 2, PL));
add("41770", "Wedge Plate 4×2 Left", "Wedges", () => shaped(wedgeL4, 4, 2, PL));
add("43722", "Wedge Plate 3×2 Right", "Wedges", () => shaped(wedgeR3, 3, 2, PL));
add("43723", "Wedge Plate 3×2 Left", "Wedges", () => shaped(wedgeL3, 3, 2, PL));

// Brackets
add("99781", "Bracket 1×2 – 1×2", "Brackets", () => bracket(1, 2, 1));
add("44728", "Bracket 1×2 – 2×2", "Brackets", () => bracket(1, 2, 2));
add("3956", "Bracket 2×2 – 2×2", "Brackets", () => bracket(2, 2, 2));

// Technic beams
(
  [
    [2, "43857"], [3, "32523"], [5, "32316"], [7, "32524"], [9, "40490"], [11, "32525"], [13, "41239"], [15, "32278"],
  ] as [number, string][]
).forEach(([n, id]) => add(id, `Technic Beam ${n}`, "Beams", () => beam(n)));
add("41677", "Technic Beam 2 Thin", "Beams", () => beam(2, 0.45, [0, 1]));
add("6632", "Technic Beam 3 Thin", "Beams", () => beam(3, 0.45, [0, 2]));
add("32063", "Technic Beam 6 Thin", "Beams", () => beam(6, 0.45));
add("32140", "Technic Beam 2×4 L-Shape", "Beams", () => lBeam(2, 4));
add("32526", "Technic Beam 3×5 L-Shape", "Beams", () => lBeam(3, 5));

// Technic bricks
(
  [
    [1, "6541"], [2, "3700"], [4, "3701"], [6, "3894"], [8, "3702"], [10, "2730"], [12, "3895"], [14, "32018"], [16, "3703"],
  ] as [number, string][]
).forEach(([n, id]) => add(id, `Technic Brick 1×${n}`, "Technic Bricks", () => technicBrick(n)));
add("32064", "Technic Brick 1×2 Axle Hole", "Technic Bricks", () => technicBrick(2, true));
add("3709", "Technic Plate 2×4 with Holes", "Technic Bricks", () => technicPlate(4));
add("32001", "Technic Plate 2×6 with Holes", "Technic Bricks", () => technicPlate(6));
add("3738", "Technic Plate 2×8 with Holes", "Technic Bricks", () => technicPlate(8));

// Axles & pins
(
  [
    [2, "32062"], [3, "4519"], [4, "3705"], [5, "32073"], [6, "3706"], [7, "44294"], [8, "3707"], [9, "60485"], [10, "3737"], [12, "3708"],
  ] as [number, string][]
).forEach(([n, id]) => add(id, `Technic Axle ${n}`, "Axles & Pins", () => axle(n)));
const pin2: Seg[] = [
  { x0: 0, x1: 0.92, r: 0.3, kind: "pin" },
  { x0: 0.92, x1: 1.08, r: 0.37 },
  { x0: 1.08, x1: 2, r: 0.3, kind: "pin" },
];
add("2780", "Technic Pin with Friction", "Axles & Pins", () => shaft(pin2, "pin", true));
add("3673", "Technic Pin", "Axles & Pins", () => shaft(pin2, "pin"));
add("6558", "Technic Pin 3L with Friction", "Axles & Pins", () =>
  shaft(
    [
      { x0: 0, x1: 0.92, r: 0.3, kind: "pin" },
      { x0: 0.92, x1: 1.08, r: 0.37 },
      { x0: 1.08, x1: 3, r: 0.3, kind: "pin" },
    ],
    "pin",
    true,
  ),
);
add("43093", "Technic Axle Pin with Friction", "Axles & Pins", () =>
  shaft(
    [
      { x0: 0, x1: 0.92, r: 0.3, kind: "pin" },
      { x0: 0.92, x1: 1.08, r: 0.37 },
      { x0: 1.08, x1: 2, r: 0.3, kind: "axle" },
    ],
    "none",
    true,
  ),
);
add("3749", "Technic Axle Pin", "Axles & Pins", () =>
  shaft([
    { x0: 0, x1: 0.92, r: 0.3, kind: "pin" },
    { x0: 0.92, x1: 1.08, r: 0.37 },
    { x0: 1.08, x1: 2, r: 0.3, kind: "axle" },
  ]),
);
add("4274", "Technic Pin ½", "Axles & Pins", () =>
  shaft(
    [
      { x0: 0, x1: 0.92, r: 0.3, kind: "pin" },
      { x0: 0.92, x1: 1.08, r: 0.37 },
      { x0: 1.08, x1: 1.4, r: 0.3 },
    ],
    "none",
  ),
);
add("3713", "Technic Bush", "Axles & Pins", () =>
  shaft(
    [
      { x0: 0, x1: 0.14, r: 0.4 },
      { x0: 0.14, x1: 0.76, r: 0.34 },
      { x0: 0.76, x1: 0.9, r: 0.4 },
    ],
    "bush",
  ),
);
add("32123", "Technic Bush ½", "Axles & Pins", () => shaft([{ x0: 0, x1: 0.45, r: 0.38 }], "bush"));

// Gears
add("3647", "Technic Gear 8 Tooth", "Gears", () => gear(8));
add("94925", "Technic Gear 16 Tooth", "Gears", () => gear(16));
add("3648", "Technic Gear 24 Tooth", "Gears", () => gear(24));
add("3649", "Technic Gear 40 Tooth", "Gears", () => gear(40));

export const PARTS = parts;
export const PART_MAP = new Map(parts.map((p) => [p.id, p]));

const cache = new Map<string, Drawing>();
const remoteIds = new Set<string>();
const pending = new Map<string, Promise<void>>();
let activeRequests = 0;
const waiting: (() => void)[] = [];

export interface CatalogResult { count: number; source: string; drawingCount?: number; catalogCount?: number }
export function drawingAvailable(id: string): boolean {
  return PART_MAP.has(id) && PART_MAP.get(id)?.drawingId !== null;
}

export function hasDrawing(id: string): boolean {
  return !remoteIds.has(id) || cache.has(id);
}

export async function ensureDrawing(id: string): Promise<void> {
  if (!drawingAvailable(id)) throw new Error(`No vector drawing available for ${id}. Turn off drawings to print text-only labels.`);
  if (hasDrawing(id)) return;
  const existing = pending.get(id);
  if (existing) return existing;
  const request = (async () => {
    if (activeRequests >= 4) await new Promise<void>((resolve) => waiting.push(resolve));
    activeRequests++;
    try {
      const drawingId = PART_MAP.get(id)?.drawingId ?? id;
      const response = await fetch(`/api/drawings/${encodeURIComponent(drawingId)}`);
      if (!response.ok) throw new Error(`Could not load drawing for ${id}`);
      const data = await response.json() as Drawing;
      if (!Array.isArray(data.shapes) || !data.shapes.length) throw new Error(`No geometry for ${id}`);
      const drawing = new Drawing();
      drawing.shapes = data.shapes;
      cache.set(id, drawing);
    } finally {
      activeRequests--;
      waiting.shift()?.();
    }
  })();
  pending.set(id, request);
  try { await request; } finally { pending.delete(id); }
}

export function getDrawing(id: string): Drawing {
  if (remoteIds.has(id)) return cache.get(id) ?? new Drawing();
  let d = cache.get(id);
  if (!d) {
    const p = PART_MAP.get(id);
    d = p ? p.build() : new Drawing();
    cache.set(id, d);
  }
  return d;
}

export const STARTER_SET = ["3005", "3004", "3010", "3003", "3001", "3024", "3023", "3710", "3022", "3020", "3070", "3069", "3068", "3040", "3039", "11477", "4073", "32523", "4519", "2780"];
