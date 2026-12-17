<script lang="ts">
  // A run's results, in one component on purpose: the P/L chart is only ever drawn here, below
  // the verdict, the out-of-sample split and the random-strategy share (the anti-goal: no
  // Sharpe or P/L curve without them). Every number is the library's; this component only
  // cumulates the daily P/L and lifts the out-of-sample band to where the P/L stood at the split.
  import CarryVsRates from "./CarryVsRates.svelte";
  import PnlChart from "./PnlChart.svelte";
  import SensitivityChart from "./SensitivityChart.svelte";
  import Verdict from "./Verdict.svelte";
  import YearBars from "./YearBars.svelte";
  import { money, percent, ratio, signedMoney } from "../lib/format.ts";
  import { bandRows, cumulate, cumulativeBefore, splitPoints, type Num, type PeriodMetrics, type RunReport } from "../lib/results.ts";

  interface Props {
    run: RunReport;
    /** The maturities the run used, in maturity order (one average |DV01| each). */
    tenors: string[];
    /** The settings on screen differ from the ones this run used. */
    stale: boolean;
  }

  let { run, tenors, stale }: Props = $props();

  const points = $derived(cumulate(run.days, run.pnl));
  const halves = $derived(splitPoints(points, run.split));
  const atSplit = $derived(cumulativeBefore(points, run.split));
  const inBand = $derived(bandRows(run.bootstrap.inSample.bandDays, run.bootstrap.inSample.band, 0));
  const outBand = $derived(bandRows(run.bootstrap.outOfSample.bandDays, run.bootstrap.outOfSample.band, atSplit));

  const PERIODS = [
    ["inSample", "In sample"],
    ["outOfSample", "Out of sample"],
    ["full", "Both"],
  ] as const;

  const cell = (value: Num, show: (v: number) => string) => (value === null ? "n/a" : show(value));
  const rows: { label: string; show: (m: PeriodMetrics) => string }[] = [
    { label: "Sharpe", show: (m) => ratio(m.sharpe, 2) },
    { label: "Annual P/L", show: (m) => cell(m.annualPnl, signedMoney) },
    { label: "Annual volatility", show: (m) => cell(m.annualVol, (v) => money(v)) },
    {
      label: "Max drawdown",
      show: (m) => cell(m.maxDrawdown, (v) => `${money(v)}${m.maxDrawdownDays === null ? "" : ` over ${m.maxDrawdownDays.toLocaleString("en-US")} days`}`),
    },
    { label: "Turnover (book traded per year)", show: (m) => cell(m.turnover, (v) => `${ratio(v, 1)}×`) },
  ];
  const shares = $derived([run.random.shareInSample, run.random.shareOutOfSample, null]);

  type Tab = "years" | "sensitivity" | "parts";
  const TABS: [Tab, string][] = [
    ["years", "P/L by year"],
    ["sensitivity", "Sensitivity"],
    ["parts", "Carry vs rate moves"],
  ];
  let tab = $state<Tab>("years");

  // The tab pattern (WAI-ARIA APG): one tab in the Tab order, arrows, Home and End move along.
  function ontabkey(event: KeyboardEvent) {
    const at = TABS.findIndex(([id]) => id === tab);
    const moves: Record<string, number> = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 };
    if (!(event.key in moves)) return;
    event.preventDefault();
    const next = (moves[event.key] + TABS.length) % TABS.length;
    tab = TABS[next][0];
    document.getElementById(`tab-${tab}`)?.focus();
  }
</script>

<section class="results" aria-label="Results">
  <p class="meta">
    <span class="num">{run.formula}</span>, data to <span class="num">{run.lastDay}</span>.
    {#if stale}<span class="stale">The settings have changed since this run; Run again to see them.</span>{/if}
  </p>

  <Verdict
    verdict={run.verdict}
    random={run.random}
    deflated={run.deflated}
    sharpeIn={run.metrics.inSample.sharpe}
    sharpeOut={run.metrics.outOfSample.sharpe}
    split={run.split}
  />

  <div class="table-wrap">
    <table class="metrics">
      <thead>
        <tr>
          <th scope="col"></th>
          {#each PERIODS as [, name] (name)}<th scope="col">{name}</th>{/each}
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">Beat random strategies</th>
          {#each shares as s, i (i)}<td class="num">{i === 2 ? "" : s === null ? "n/a" : percent(s, 0)}</td>{/each}
        </tr>
        {#each rows as row (row.label)}
          <tr>
            <th scope="row">{row.label}</th>
            {#each PERIODS as [key] (key)}<td class="num">{row.show(run.metrics[key])}</td>{/each}
          </tr>
          {#if row.label === "Sharpe"}
            <tr>
              <th scope="row">Sharpe, bootstrap 5–95%</th>
              {#each PERIODS as [key] (key)}
                {@const b = run.bootstrap[key]}
                <td class="num">{b.reason ? "n/a" : `${ratio(b.sharpe.p5, 2)} to ${ratio(b.sharpe.p95, 2)}`}</td>
              {/each}
            </tr>
          {/if}
        {/each}
        {#each tenors as tenor, i (tenor)}
          <tr>
            <th scope="row">Average |DV01|, {tenor}</th>
            {#each PERIODS as [key] (key)}<td class="num">{cell(run.metrics[key].avgAbsDv01[i] ?? null, (v) => money(v))}</td>{/each}
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  {#if run.random.reason}<p class="why">{run.random.reason}</p>{/if}
  {#each PERIODS as [key, name] (key)}
    {#if run.bootstrap[key].reason}<p class="why">{name}: {run.bootstrap[key].reason}</p>{/if}
  {/each}

  <div class="chart">
    {#if points.length > 1}
      <PnlChart
        inSample={halves.inSample}
        outOfSample={halves.outOfSample}
        {inBand}
        {outBand}
        split={run.split}
        label="Cumulative P/L of {run.formula} from {points[0].day} to {points[points.length - 1].day}, split at {run.split}, with bootstrap bands"
      />
    {:else}
      <p class="why">The formula never took a position, so there is no P/L to draw.</p>
    {/if}
  </div>

  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div class="tabs" role="tablist" aria-label="More results" onkeydown={ontabkey}>
    {#each TABS as [id, name] (id)}
      <button
        type="button"
        role="tab"
        id="tab-{id}"
        aria-selected={tab === id}
        aria-controls="panel-{id}"
        tabindex={tab === id ? 0 : -1}
        onclick={() => (tab = id)}>{name}</button
      >
    {/each}
  </div>
  <div class="panel" role="tabpanel" id="panel-{tab}" aria-labelledby="tab-{tab}">
    {#if tab === "years"}
      <YearBars inSample={run.metrics.inSample.pnlByYear} outOfSample={run.metrics.outOfSample.pnlByYear} />
    {:else if tab === "sensitivity"}
      <SensitivityChart lines={run.sensitivity.lines} />
    {:else}
      <CarryVsRates
        periods={PERIODS.map(([key, name]) => ({ name, parts: run.metrics[key].parts }))}
      />
    {/if}
  </div>
</section>

<style>
  .results {
    margin-top: 24px;
  }
  .meta {
    margin: 0;
    font-size: 13.5px;
    color: var(--muted);
  }
  .stale {
    color: var(--loss);
    margin-left: 6px;
  }
  .table-wrap {
    overflow-x: auto;
    margin-top: 16px;
  }
  .metrics {
    border-collapse: collapse;
    font-size: 13.5px;
    min-width: 520px;
  }
  .metrics th,
  .metrics td {
    padding: 5px 16px 5px 0;
    border-bottom: 1px solid var(--grid);
    text-align: right;
  }
  .metrics th[scope="row"] {
    text-align: left;
    font-weight: 400;
    color: var(--soft);
  }
  .metrics thead th {
    font: 500 11px/1.4 var(--mono);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .why {
    margin: 6px 0 0;
    font-size: 13px;
    color: var(--muted);
  }
  .chart {
    margin-top: 20px;
  }
  .tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 22px;
    border-bottom: 1px solid var(--line);
  }
  .tabs button {
    font: 500 12px/1 var(--mono);
    letter-spacing: 0.07em;
    text-transform: uppercase;
    padding: 12px 14px;
    border: 0;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  .tabs button[aria-selected="true"] {
    color: var(--ink);
    border-bottom-color: var(--accent);
  }
  .panel {
    margin-top: 14px;
  }
</style>
