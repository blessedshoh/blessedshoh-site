<script lang="ts">
  // P/L by calendar year, in-sample years then out-of-sample years, as the library reports
  // them (a year the split cuts in two appears once on each side). Bars follow LineChart's
  // sizing and ticks; the numbers are also in a table under the chart.
  import { axisMoney, niceTicks, signedMoney } from "../lib/format.ts";
  import type { Num } from "../lib/results.ts";

  interface Props {
    inSample: [number, Num][];
    outOfSample: [number, Num][];
  }

  let { inSample, outOfSample }: Props = $props();

  const bars = $derived([
    ...inSample.map(([year, value]) => ({ year, value, out: false })),
    ...outOfSample.map(([year, value]) => ({ year, value, out: true })),
  ]);

  let width = $state(760);
  const H = 240;
  const PAD = { left: 58, right: 10, top: 12, bottom: 28 };
  const yRange = $derived.by(() => {
    const ys = [0, ...bars.map((b) => b.value ?? 0)];
    const lo = Math.min(...ys);
    const hi = Math.max(...ys);
    const pad = (hi - lo || 1) * 0.06;
    return [lo - (lo < 0 ? pad : 0), hi + (hi > 0 ? pad : 0)];
  });
  const slot = $derived((width - PAD.left - PAD.right) / Math.max(1, bars.length));
  const sy = (y: number) => PAD.top + ((yRange[1] - y) / (yRange[1] - yRange[0] || 1)) * (H - PAD.top - PAD.bottom);
  const yTicks = $derived(niceTicks(yRange[0], yRange[1], 5).filter((t) => t >= yRange[0] && t <= yRange[1]));
  const every = $derived(Math.max(1, Math.ceil(28 / Math.max(slot, 1))));
</script>

<div class="chart" bind:clientWidth={width}>
  <div class="legend">
    <span class="item"><span class="patch in"></span>in sample</span>
    <span class="item"><span class="patch out"></span>out of sample</span>
    <span class="unit">P/L per year, $</span>
  </div>
  <svg {width} height={H} role="img" aria-label="P/L by year, in sample then out of sample; the numbers are in the table below">
    {#each yTicks as t (t)}
      <line class="grid" class:zero={t === 0} x1={PAD.left} x2={width - PAD.right} y1={sy(t)} y2={sy(t)} />
      <text class="tick" x={PAD.left - 8} y={sy(t) + 4} text-anchor="end">{axisMoney(t)}</text>
    {/each}
    {#each bars as b, i (i)}
      {#if b.value !== null}
        <rect
          class="bar"
          class:out={b.out}
          x={PAD.left + i * slot + slot * 0.15}
          width={Math.max(1, slot * 0.7)}
          y={Math.min(sy(b.value), sy(0))}
          height={Math.max(1, Math.abs(sy(b.value) - sy(0)))}
        >
          <title>{b.year}{b.out ? " (out of sample)" : " (in sample)"}: {signedMoney(b.value)}</title>
        </rect>
      {/if}
      {#if i % every === 0}
        <text class="tick" x={PAD.left + i * slot + slot / 2} y={H - 10} text-anchor="middle">{String(b.year).slice(-2)}</text>
      {/if}
    {/each}
  </svg>
  <details>
    <summary class="k">The numbers</summary>
    <table>
      <thead><tr><th scope="col">Year</th><th scope="col">Side of the split</th><th scope="col">P/L</th></tr></thead>
      <tbody>
        {#each bars as b, i (i)}
          <tr><td class="num">{b.year}</td><td>{b.out ? "out of sample" : "in sample"}</td><td class="num">{b.value === null ? "n/a" : signedMoney(b.value)}</td></tr>
        {/each}
      </tbody>
    </table>
  </details>
</div>

<style>
  .chart {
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
  .patch {
    width: 12px;
    height: 10px;
    background: var(--soft);
  }
  .patch.out,
  .bar.out {
    fill: var(--accent);
    background: var(--accent);
  }
  .bar {
    fill: var(--soft);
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
  details {
    margin-top: 8px;
  }
  table {
    border-collapse: collapse;
    font-size: 13px;
    margin-top: 6px;
  }
  th,
  td {
    text-align: left;
    padding: 3px 14px 3px 0;
    border-bottom: 1px solid var(--grid);
  }
  td.num {
    text-align: right;
  }
</style>
