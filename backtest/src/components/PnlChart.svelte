<script lang="ts">
  // Cumulative P/L from the first live day, with the bootstrap 5–95% band of each period and a
  // marker at the split. Follows bonds' LineChart. Only Results mounts it, always next to the
  // verdict, the out-of-sample split and the random-strategy share (the anti-goal).
  import { axisMoney, niceTicks, signedMoney } from "../lib/format.ts";
  import { yearFraction, type BandRow, type Point } from "../lib/results.ts";

  interface Props {
    inSample: Point[];
    outOfSample: Point[];
    inBand: BandRow[];
    outBand: BandRow[];
    split: string;
    label: string;
  }

  let { inSample, outOfSample, inBand, outBand, split, label }: Props = $props();

  let width = $state(760);
  const H = $derived(Math.round(Math.max(240, Math.min(360, width * 0.42))));
  const PAD = { left: 58, right: 14, top: 16, bottom: 30 };

  const all = $derived([...inSample, ...outOfSample]);
  const splitX = $derived(yearFraction(split));
  const xRange = $derived.by(() => {
    const xs = all.map((p) => yearFraction(p.day));
    return xs.length ? [Math.min(...xs, splitX), Math.max(...xs)] : [0, 1];
  });
  const yRange = $derived.by(() => {
    const ys = [...all.map((p) => p.value), ...inBand.flatMap((r) => [r.low, r.high]), ...outBand.flatMap((r) => [r.low, r.high]), 0];
    const lo = Math.min(...ys);
    const hi = Math.max(...ys);
    const pad = (hi - lo || Math.abs(hi) || 1) * 0.06;
    return [lo - pad, hi + pad];
  });
  const sx = (x: number) => PAD.left + ((x - xRange[0]) / (xRange[1] - xRange[0] || 1)) * (width - PAD.left - PAD.right);
  const sy = (y: number) => PAD.top + ((yRange[1] - y) / (yRange[1] - yRange[0] || 1)) * (H - PAD.top - PAD.bottom);
  const xTicks = $derived(niceTicks(Math.ceil(xRange[0]), Math.floor(xRange[1]), width < 480 ? 4 : 8).filter((t) => Number.isInteger(t)));
  const yTicks = $derived(niceTicks(yRange[0], yRange[1], 5).filter((t) => t >= yRange[0] && t <= yRange[1]));

  const line = (points: Point[]) => points.map((p, i) => `${i ? "L" : "M"}${sx(yearFraction(p.day)).toFixed(1)} ${sy(p.value).toFixed(1)}`).join("");
  const area = (rows: BandRow[]) => {
    if (rows.length < 2) return "";
    const top = rows.map((r, i) => `${i ? "L" : "M"}${sx(yearFraction(r.day)).toFixed(1)} ${sy(r.high).toFixed(1)}`).join("");
    const bottom = [...rows].reverse().map((r) => `L${sx(yearFraction(r.day)).toFixed(1)} ${sy(r.low).toFixed(1)}`).join("");
    return `${top}${bottom}Z`;
  };

  let hoverX = $state<number | null>(null);
  const readout = $derived.by(() => {
    if (hoverX === null || all.length === 0) return null;
    const x = xRange[0] + ((hoverX - PAD.left) / (width - PAD.left - PAD.right)) * (xRange[1] - xRange[0]);
    if (x < xRange[0] || x > xRange[1]) return null;
    // The points are in day order: a binary search for the nearest.
    let lo = 0;
    let hi = all.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (yearFraction(all[mid].day) < x) lo = mid;
      else hi = mid;
    }
    const p = Math.abs(yearFraction(all[lo].day) - x) <= Math.abs(yearFraction(all[hi].day) - x) ? all[lo] : all[hi];
    return { p, x: yearFraction(p.day), side: p.day < split ? "in sample" : "out of sample" };
  });
</script>

<div class="chart" bind:clientWidth={width}>
  <div class="legend">
    <span class="item"><span class="swatch in"></span>in sample</span>
    <span class="item"><span class="swatch out"></span>out of sample</span>
    <span class="item"><span class="patch"></span>bootstrap 5–95% band</span>
    <span class="unit">cumulative P/L, $ (book: $10,000 per bp)</span>
  </div>
  <svg
    {width}
    height={H}
    role="img"
    aria-label={label}
    onpointermove={(e) => (hoverX = e.clientX - (e.currentTarget as SVGElement).getBoundingClientRect().left)}
    onpointerleave={() => (hoverX = null)}
  >
    {#each yTicks as t (t)}
      <line class="grid" class:zero={t === 0} x1={PAD.left} x2={width - PAD.right} y1={sy(t)} y2={sy(t)} />
      <text class="tick" x={PAD.left - 8} y={sy(t) + 4} text-anchor="end">{axisMoney(t)}</text>
    {/each}
    {#each xTicks as t (t)}
      <text class="tick" x={sx(t)} y={H - 10} text-anchor="middle">{t}</text>
    {/each}
    <path class="band in" d={area(inBand)} />
    <path class="band out" d={area(outBand)} />
    {#if inSample.length > 1}<path class="line in" d={line(inSample)} />{/if}
    {#if outOfSample.length > 1}<path class="line out" d={line(outOfSample)} />{/if}
    <line class="marker" x1={sx(splitX)} x2={sx(splitX)} y1={PAD.top} y2={H - PAD.bottom} />
    <text class="tick" x={sx(splitX) + 5} y={PAD.top + 8}>out of sample from {split}</text>
    {#if readout}<line class="cursor" x1={sx(readout.x)} x2={sx(readout.x)} y1={PAD.top} y2={H - PAD.bottom} />{/if}
  </svg>
  {#if readout}
    <div class="tip" style="left: {Math.min(width - 190, Math.max(0, sx(readout.x) + 10))}px">
      <div class="num">{readout.p.day}, {readout.side}</div>
      <div>Cumulative P/L <b class="num">{signedMoney(readout.p.value)}</b></div>
    </div>
  {/if}
</div>

<style>
  .chart {
    position: relative;
    width: 100%;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    align-items: center;
    font: 500 11px/1.4 var(--mono);
    color: var(--muted);
    margin-bottom: 6px;
  }
  .item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .unit {
    margin-left: auto;
  }
  .swatch {
    width: 18px;
    border-top: 2px solid var(--ink);
  }
  .swatch.out {
    border-top-color: var(--accent);
  }
  .patch {
    width: 14px;
    height: 10px;
    background: var(--muted);
    opacity: 0.3;
  }
  svg {
    display: block;
    touch-action: pan-y;
  }
  .grid {
    stroke: var(--grid);
  }
  .grid.zero {
    stroke: var(--zero);
  }
  .tick {
    font: 500 10px var(--mono);
    fill: var(--muted);
  }
  .band {
    stroke: none;
    fill: var(--muted);
    opacity: 0.2;
  }
  .band.out {
    fill: var(--accent);
  }
  .line {
    fill: none;
    stroke-width: 1.6;
    stroke-linejoin: round;
    stroke: var(--ink);
  }
  .line.out {
    stroke: var(--accent);
  }
  .marker,
  .cursor {
    stroke: var(--muted);
    stroke-dasharray: 2 3;
  }
  .tip {
    position: absolute;
    top: 28px;
    width: 180px;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--bg);
    font-size: 12px;
    pointer-events: none;
    display: grid;
    gap: 3px;
  }
  .tip b {
    font-weight: 500;
    float: right;
  }
</style>
