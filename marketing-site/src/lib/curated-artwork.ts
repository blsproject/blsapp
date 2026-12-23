import { Drawing, extrude, studs, type V2 } from './geometry';

// Explicit plain-part IDs only. Never infer a printed/modified part from its name.
export interface BlockArtwork { id: string; width: number; length: number; height: number; studded: boolean }
const specs: BlockArtwork[] = [];
function family(height: number, studded: boolean, entries: [string, number, number][]) {
  for (const [id, width, length] of entries) specs.push({ id, width, length, height, studded });
}
family(1.2, true, [['30072', 12, 24], ['30400', 4, 18], ['4201', 8, 8], ['4204', 8, 16]]);
family(3.6, true, [['30144', 2, 4], ['6213', 2, 6]]);
family(2.4, true, [['39266', 1, 5]]);
family(0.4, true, [['728', 8, 11], ['78329', 1, 5], ['91988', 2, 14]]);
family(0.4, false, [['1751', 4, 4], ['6320', 6, 8], ['8165', 4, 8], ['6934', 3, 6]]);
// Baseplates are thinner than plates. Include full stud grids, not a texture bitmap.
family(0.16, true, [
  ['184', 16, 18], ['210', 16, 22], ['3334', 16, 24], ['3497', 8, 24],
  ['3645', 24, 40], ['3811', 32, 32], ['3857', 16, 32], ['3865', 8, 16],
  ['3867', 16, 16], ['397', 10, 16], ['4186', 48, 48], ['4187', 8, 32],
  ['6850', 16, 18], ['782', 50, 50], ['819', 8, 12], ['u1193', 24, 24],
  ['u1454', 14, 20], ['u568', 8, 22],
]);
export const BLOCK_ARTWORK: readonly BlockArtwork[] = specs;

// Only variants whose distinguishing features are on the hidden underside.
// Open studs, printed patterns, clips, holes and surface modifications stay LDraw.
export const ARTWORK_ALIASES: Readonly<Record<string, string>> = {
  '3023b': '3023',
  '3070a': '3070', '3070b': '3070',
  '3069a': '3069', '3069b': '3069',
  '3068a': '3068', '3068b': '3068',
  '3040a': '3040', '3040b': '3040',
  '3062a': '3062', '2453b': '2453',
  '3245b': '3245', '3245c': '3245',
};

export function buildBlockArtwork(spec: BlockArtwork): Drawing {
  const { width, length, height, studded } = spec;
  const d = new Drawing();
  extrude(d, [[0, 0], [length, 0], [length, width], [0, width]], 'z', 0, height);
  if (!studded) return d;
  if (width * length <= 64) {
    const cells: V2[] = [];
    for (let x = 0; x < length; x++) for (let y = 0; y < width; y++) cells.push([x + 0.5, y + 0.5]);
    studs(d, cells, height);
    return d;
  }
  // Three paths per stud: smooth top and shaded front wall. This keeps large
  // baseplates complete and lightweight instead of thousands of mesh facets.
  for (let depth = 0; depth < length + width - 1; depth++) for (let x = 0; x < length; x++) {
    const y = depth - x;
    if (y < 0 || y >= width) continue;
    const ring = (z: number, start: number, end: number, steps: number): [number, number, number][] =>
      Array.from({ length: steps + 1 }, (_, i) => {
        const a = start + (end - start) * i / steps;
        return [x + 0.5 + 0.3 * Math.cos(a), y + 0.5 + 0.3 * Math.sin(a), z];
      });
    const top = height + 0.18;
    d.poly([...ring(height, -Math.PI / 4, 3 * Math.PI / 4, 8), ...ring(top, 3 * Math.PI / 4, -Math.PI / 4, 8)], 0.65, 0, 0.7, true);
    d.face(ring(top, 0, 2 * Math.PI, 24), 1);
    d.poly(ring(top, 0, 2 * Math.PI, 24), null, 0, 0.7);
  }
  return d;
}
