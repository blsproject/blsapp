import { Fragment, memo } from "react";
import type { Prim } from "@/lib/label";

const gray = (g: number) => {
  const v = Math.round(Math.max(0, Math.min(1, g)) * 255);
  return `rgb(${v},${v},${v})`;
};

const rgb = (c: [number, number, number]) => {
  const ch = (v: number) => Math.round(Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0)) * 255);
  return `rgb(${ch(c[0])},${ch(c[1])},${ch(c[2])})`;
};
const n = (x: number) => Math.round(x * 1000) / 1000;

function pathD(pts: [number, number][], closed: boolean) {
  let d = `M${n(pts[0][0])} ${n(pts[0][1])}`;
  for (let i = 1; i < pts.length; i++) d += `L${n(pts[i][0])} ${n(pts[i][1])}`;
  return closed ? `${d}Z` : d;
}

export const PrimLayer = memo(function PrimLayer({ prims }: { prims: Prim[] }) {
  return (
    <>
      {prims.map((p, i) =>
        p.t === "image" ? (
          <image key={i} href={p.src} x={n(p.x)} y={n(p.y)} width={n(p.w)} height={n(p.h)} preserveAspectRatio="xMidYMid meet" />
        ) : p.t === "text" ? (
          <Fragment key={i}>
            <text
              x={n(p.x)}
              y={n(p.y)}
              fontSize={n(p.size)}
              fontWeight={p.bold ? 700 : 400}
              fontFamily="Helvetica, Arial, sans-serif"
              fill={p.rgb ? rgb(p.rgb) : gray(p.gray)}
            >
              {p.text}
            </text>
            {/* Separator so assistive tech reads the words apart; SVG does not render whitespace between elements. */}
            {" "}
          </Fragment>
        ) : p.pts.length > 1 ? (
          <path
            key={i}
            d={pathD(p.pts, p.closed)}
            fill={p.fill === null ? "none" : p.fillRgb ? rgb(p.fillRgb) : gray(p.fill)}
            stroke={p.stroke === null ? "none" : p.strokeRgb ? rgb(p.strokeRgb) : gray(p.stroke)}
            strokeWidth={p.stroke === null ? undefined : n(p.sw)}
            strokeLinejoin="round"
            strokeLinecap="round"
            strokeDasharray={p.dash ? `${p.dash[0]} ${p.dash[1]}` : undefined}
          />
        ) : null,
      )}
    </>
  );
});

export function PrimsSvg({
  prims,
  w,
  h,
  className,
  title,
  physical,
}: {
  prims: Prim[];
  w: number;
  h: number;
  className?: string;
  title?: string;
  physical?: boolean;
}) {
  return (
    <svg
      viewBox={`0 0 ${n(w)} ${n(h)}`}
      width={physical ? `${n(w)}mm` : undefined}
      height={physical ? `${n(h)}mm` : undefined}
      className={className}
      role="img"
      aria-label={title}
      xmlns="http://www.w3.org/2000/svg"
    >
      <PrimLayer prims={prims} />
    </svg>
  );
}
