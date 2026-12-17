<script lang="ts">
  // Parameter sensitivity: for each of the formula's first three numbers, the in-sample Sharpe
  // as that number alone runs from half to double. In-sample only, as the library reports it:
  // out-of-sample numbers across the grid would let a visitor tune on the test years.
  import { niceTicks, ratio } from "../lib/format.ts";
  import type { SensitivityLine } from "../lib/results.ts";

  interface Props {
    lines: SensitivityLine[];
  }

  let { lines }: Props = $props();

  let width = $state(760);
  const H = 170;
  const PAD = { left: 44, right: 12, top: 12, bottom: 26 };
  const ORDINAL = ["first", "second", "third"];

  function plot(line: SensitivityLine, w: number) {
    const pts = line.values
      .map((x, i) => ({ x, y: line.sharpes[i] }))
      .filter((p): p is { x: number; y: number } => p.x !== null && p.y !== null);
    if (pts.length === 0) return null;
    const xs = pts.map((p) => p.x);
    const ys = [...pts.map((p) => p.y), 0];
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const pad = (Math.max(...ys) - Math.min(...ys) || 1) * 0.1;
    const y0 = Math.min(...ys) - pad;
    const y1 = Math.max(...ys) + pad;
    const sx = (x: number) => PAD.left + ((x - x0) / (x1 - x0 || 1)) * (w - PAD.left - PAD.right);
    const sy = (y: number) => PAD.top + ((y1 - y) / (y1 - y0 || 1)) * (H - PAD.top - PAD.bottom);
    return {
      pts: pts.map((p) => ({ ...p, cx: sx(p.x), cy: sy(p.y) })),
      d: pts.map((p, i) => `${i ? "L" : "M"}${sx(p.x).toFixed(1)} ${sy(p.y).toFixed(1)}`).join(""),
      yTicks: niceTicks(y0, y1, 4).filter((t) => t >= y0 && t <= y1),
      sy,
      base: line.base === null ? null : sx(line.base),
    };
  }

  const fmt = (v: number | null) => (v === null ? "n/a" : v.toLocaleString("en-US", { maximumFractionDigits: 4 }));
</script>

<div class="sens" bind:clientWidth={width}>
  {#if lines.length === 0}
    <p class="note">The formula has no numbers, so there is nothing to vary.</p>
  {/if}
  {#each lines as line (line.ordinal)}
    {@const p = line.reason ? null : plot(line, width)}
    <figure>
      <figcaption>
        <span class="k">{ORDINAL[line.ordinal] ?? `number ${line.ordinal + 1}`} number{line.isWindow ? ", a window" : ""}</span>
        In-sample Sharpe as <span class="num">{fmt(line.base)}</span> runs over
        <span class="num">{line.values.map(fmt).join(", ")}</span>
      </figcaption>
      {#if line.reason}
        <p class="note">{line.reason}</p>
      {:else if !p}
        <p class="note">No Sharpe was defined at any of these values.</p>
      {:else}
        <svg width={width} height={H} role="img" aria-label="In-sample Sharpe for each value: {line.values.map((v, i) => `${fmt(v)}: ${ratio(line.sharpes[i], 2)}`).join('; ')}">
          {#each p.yTicks as t (t)}
            <line class="grid" class:zero={t === 0} x1={PAD.left} x2={width - PAD.right} y1={p.sy(t)} y2={p.sy(t)} />
            <text class="tick" x={PAD.left - 6} y={p.sy(t) + 4} text-anchor="end">{ratio(t, 2)}</text>
          {/each}
          {#if p.base !== null}
            <line class="marker" x1={p.base} x2={p.base} y1={PAD.top} y2={H - PAD.bottom} />
          {/if}
          <path class="line" d={p.d} />
          {#each p.pts as q, i (i)}
            <circle cx={q.cx} cy={q.cy} r="3"><title>{fmt(q.x)}: Sharpe {ratio(q.y, 2)}</title></circle>
            <text class="tick" x={q.cx} y={H - 8} text-anchor="middle">{fmt(q.x)}</text>
          {/each}
        </svg>
      {/if}
    </figure>
  {/each}
  <p class="note">Shown in sample only: tuning a number on the out-of-sample years would make them in-sample. These variants don't count as tries.</p>
</div>

<style>
  .sens {
    width: 100%;
    display: grid;
    gap: 14px;
  }
  figure {
    margin: 0;
  }
  figcaption {
    font-size: 13.5px;
    margin-bottom: 4px;
  }
  .note {
    margin: 0;
    font-size: 13px;
    color: var(--muted);
  }
  svg {
    display: block;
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
  .line {
    fill: none;
    stroke: var(--accent);
    stroke-width: 1.8;
  }
  circle {
    fill: var(--accent);
  }
  .marker {
    stroke: var(--muted);
    stroke-dasharray: 2 3;
  }
</style>
