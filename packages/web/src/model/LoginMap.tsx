/**
 * The sign-in page's background: a map drawn here, not loaded — a city's warped street grid over the contours of its
 * hills, a river, a few parcels lifted out of it and the points a question would find, tilted away from the viewer
 * and in focus only across the middle. Generated from a fixed seed, so it is the same map on every visit, and decorative
 * only: hidden from assistive technology, and still when motion is reduced.
 */

import { memo, useMemo, type ReactElement } from "react";

const WIDTH = 3200, HEIGHT = 2200;

/** mulberry32: a small seeded generator, so the map is drawn the same way each time. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round = (value: number) => Math.round(value * 10) / 10;
const line = (points: readonly (readonly [number, number])[]) => `M${points.map(([x, y]) => `${round(x)} ${round(y)}`).join("L")}`;

/** Where the street running across at `row` and the one running down at `column` meet. */
function crossing(column: number, row: number): [number, number] {
  const x = column * 58 - 60, y = row * 50 - 40;
  return [x + 22 * Math.sin(y / 190 + column * 0.7) + 10 * Math.sin(y / 63), y + 16 * Math.sin(x / 230 + row * 0.9)];
}

function drawMap(): ReactElement {
  const random = seeded(20261130);
  const columns = Math.ceil(WIDTH / 58) + 2, rows = Math.ceil(HEIGHT / 50) + 2;

  // Hills: closed contours around three summits, each ring a little wavier than the last.
  const contours: string[] = [];
  for (const [cx, cy, rings] of [[700, 640, 11], [2300, 520, 9], [1750, 1500, 12], [420, 1700, 8], [2850, 1650, 10]] as const) {
    const phase = random() * Math.PI * 2;
    for (let ring = 1; ring <= rings; ring += 1) {
      const radius = ring * 30;
      const points: [number, number][] = [];
      for (let step = 0; step <= 72; step += 1) {
        const angle = (step / 72) * Math.PI * 2;
        const wobble = 1 + 0.14 * Math.sin(3 * angle + phase + ring * 0.3) + 0.06 * Math.sin(7 * angle - phase);
        points.push([cx + Math.cos(angle) * radius * wobble * 1.25, cy + Math.sin(angle) * radius * wobble]);
      }
      contours.push(`${line(points)}Z`);
    }
  }

  // Streets: a grid warped like an old town's, every fourth one an avenue.
  const streets: string[] = [], avenues: string[] = [];
  for (let column = 0; column < columns; column += 1) {
    const path = line(Array.from({ length: rows }, (_, row) => crossing(column, row)));
    (column % 4 === 2 ? avenues : streets).push(path);
  }
  for (let row = 0; row < rows; row += 1) {
    const path = line(Array.from({ length: columns }, (_, column) => crossing(column, row)));
    (row % 4 === 1 ? avenues : streets).push(path);
  }

  // A river crossing the whole map, and a ring road around its centre.
  const river = "M-80 1280C440 1120 760 1440 1200 1320S1920 960 2360 1120 3000 1400 3320 1200";
  const ring = "M1040 1040C1040 760 1400 660 1640 680S2160 840 2140 1120 1800 1520 1520 1480 1040 1320 1040 1040Z";

  // Parcels: blocks lifted out of the grid, as an answer's features would be.
  const parcels: ReactElement[] = [];
  for (let index = 0; index < 110; index += 1) {
    const column = 1 + Math.floor(random() * (columns - 3)), row = 1 + Math.floor(random() * (rows - 3));
    const corners = [crossing(column, row), crossing(column + 1, row), crossing(column + 1, row + 1), crossing(column, row + 1)];
    parcels.push(<path key={index} className="login-map-parcel" style={{ opacity: round(0.35 + random() * 0.65) }}
      d={`${line(corners.map(([x, y], corner) => [x + (corner === 0 || corner === 3 ? 9 : -9), y + (corner < 2 ? 8 : -8)]))}Z`} />);
  }

  // Points: crossings a question found, a few of them bright.
  const points: ReactElement[] = [];
  for (let column = 0; column < columns; column += 1) {
    for (let row = 0; row < rows; row += 1) {
      const chance = random();
      if (chance > 0.22) continue;
      const [x, y] = crossing(column, row);
      points.push(<circle key={`${column}-${row}`} className={chance < 0.035 ? "login-map-point is-bright" : "login-map-point"}
        cx={round(x)} cy={round(y)} r={chance < 0.035 ? 5 : 2} />);
    }
  }

  return (
    <>
      <g className="login-map-contours">{contours.map((d, index) => <path key={index} d={d} />)}</g>
      <path className="login-map-river" d={river} />
      <g className="login-map-streets">{streets.map((d, index) => <path key={index} d={d} />)}</g>
      <g className="login-map-avenues">{avenues.map((d, index) => <path key={index} d={d} />)}<path d={ring} /></g>
      <g>{parcels}</g>
      <g>{points}</g>
    </>
  );
}

/** The map twice, one copy blurred under one in focus across the middle, and out-of-focus lights in front of both. */
export const LoginMap = memo(function LoginMap() {
  const art = useMemo(drawMap, []);
  const view = `0 0 ${WIDTH} ${HEIGHT}`;
  return (
    <div className="login-map" aria-hidden="true">
      <div className="login-map-plane">
        <svg className="login-map-far" viewBox={view} preserveAspectRatio="xMidYMid slice">{art}</svg>
        <svg className="login-map-near" viewBox={view} preserveAspectRatio="xMidYMid slice">{art}</svg>
      </div>
      <div className="login-map-lights" />
      <div className="login-map-shade" />
    </div>
  );
});
