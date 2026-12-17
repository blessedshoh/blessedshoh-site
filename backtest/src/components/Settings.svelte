<script lang="ts">
  // The run's settings: maturities, hedge, cost, delay and the out-of-sample year. A hedge
  // the selection can't support is disabled, and says why in visible text.
  import { COST_MAX, COST_MIN, COST_STEP, HEDGES, TENORS, clampSplit, hedgeAllowed, sortTenors, type Hedge, type LabState, type Tenor } from "../lib/state.ts";

  interface Props {
    lab: LabState;
    /** The last stored day, once the API has said; the year list ends there. */
    lastDay: string | null;
  }

  let { lab = $bindable(), lastDay }: Props = $props();

  const SHORT: Record<Tenor, string> = {
    "3 Mo": "3M",
    "6 Mo": "6M",
    "1 Yr": "1Y",
    "2 Yr": "2Y",
    "3 Yr": "3Y",
    "5 Yr": "5Y",
    "7 Yr": "7Y",
    "10 Yr": "10Y",
  };
  const HEDGE_LABEL: Record<Hedge, string> = { none: "None", parallel: "Parallel", parallel_slope: "Parallel + slope" };

  let hedgeNote = $state("");

  function toggle(tenor: Tenor) {
    const on = lab.tenors.includes(tenor);
    if (on && lab.tenors.length === 1) return;
    lab.tenors = sortTenors(on ? lab.tenors.filter((t) => t !== tenor) : [...lab.tenors, tenor]);
    const allowed = hedgeAllowed(lab.tenors, lab.hedge);
    if (!allowed.ok) {
      hedgeNote = `${allowed.reason} The hedge is set to none.`;
      lab.hedge = "none";
    } else hedgeNote = "";
  }

  // Once a check or run has told the lab its last stored day, a split after it moves back to it.
  let splitNote = $state("");
  $effect(() => {
    const clamped = clampSplit(lab.split, lastDay);
    if (clamped !== lab.split) {
      splitNote = `The out-of-sample start ${lab.split} is after the last stored day, so it is moved back to ${clamped}.`;
      lab.split = clamped;
    }
  });

  const lastYear = $derived(Number((lastDay ?? new Date().toISOString()).slice(0, 4)));
  const years = $derived(Array.from({ length: Math.max(0, lastYear - 1991 + 1) }, (_, i) => 1991 + i));
  const offList = $derived(!years.some((y) => `${y}-01-01` === lab.split));
  const fill = $derived(((lab.costBp - COST_MIN) / (COST_MAX - COST_MIN)) * 100);
</script>

<div class="settings">
  <fieldset>
    <legend class="k">Maturities</legend>
    <div class="chips">
      {#each TENORS as tenor (tenor)}
        {@const on = lab.tenors.includes(tenor)}
        <label class="chip" class:on>
          <input type="checkbox" checked={on} disabled={on && lab.tenors.length === 1} onchange={() => toggle(tenor)} />
          <span aria-hidden="true">{SHORT[tenor]}</span><span class="sr">{tenor}</span>
        </label>
      {/each}
    </div>
    {#if lab.tenors.length === 1}<p class="note">At least one maturity stays selected.</p>{/if}
  </fieldset>

  <fieldset>
    <legend class="k">Hedge</legend>
    <div class="options">
      {#each HEDGES as h (h)}
        {@const allowed = hedgeAllowed(lab.tenors, h)}
        <label class="option" class:off={!allowed.ok}>
          <input type="radio" name="hedge" value={h} checked={lab.hedge === h} disabled={!allowed.ok} onchange={() => ((lab.hedge = h), (hedgeNote = ""))} />
          {HEDGE_LABEL[h]}
          {#if !allowed.ok}<span class="why">{allowed.reason}</span>{/if}
        </label>
      {/each}
    </div>
    {#if hedgeNote}<p class="note" role="status">{hedgeNote}</p>{/if}
  </fieldset>

  <div class="line">
    <label class="k" for="cost">Cost <span class="num value">{lab.costBp.toFixed(1)} bp</span></label>
    <input
      id="cost"
      type="range"
      min={COST_MIN}
      max={COST_MAX}
      step={COST_STEP}
      value={lab.costBp}
      oninput={(e) => (lab.costBp = Number(Number((e.currentTarget as HTMLInputElement).value).toFixed(1)))}
      style="--fill: {fill}%"
      aria-valuetext="{lab.costBp.toFixed(1)} basis points per unit of DV01 traded"
    />
  </div>

  <fieldset>
    <legend class="k">Delay</legend>
    <div class="options">
      <label class="option"><input type="radio" name="delay" checked={lab.delay === 1} onchange={() => (lab.delay = 1)} /> 1 day</label>
      <label class="option"
        ><input type="radio" name="delay" checked={lab.delay === 0} onchange={() => (lab.delay = 0)} /> 0, lookahead: trades at a close whose yields
        weren't published yet</label
      >
    </div>
  </fieldset>

  <div class="line">
    <label class="k" for="split">Out-of-sample from</label>
    <select id="split" class="field year" value={lab.split} onchange={(e) => ((lab.split = (e.currentTarget as HTMLSelectElement).value), (splitNote = ""))}>
      {#if offList}<option value={lab.split}>{lab.split}</option>{/if}
      {#each years as y (y)}<option value="{y}-01-01">{y}</option>{/each}
    </select>
  </div>
  {#if splitNote}<p class="note" role="status">{splitNote}</p>{/if}
</div>

<style>
  .settings {
    display: grid;
    gap: 14px;
    margin-top: 16px;
  }
  fieldset {
    border: 0;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .chip {
    position: relative;
    font: 500 12px/1 var(--mono);
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    color: var(--muted);
    cursor: pointer;
  }
  .chip.on {
    background: var(--ink);
    border-color: var(--ink);
    color: var(--bg);
  }
  .chip input {
    position: absolute;
    opacity: 0;
    inset: 0;
    margin: 0;
    cursor: pointer;
  }
  .chip:has(input:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .options {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 18px;
  }
  .option {
    font-size: 14px;
    display: inline-flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px;
  }
  .option.off {
    color: var(--muted);
  }
  .why,
  .note {
    font-size: 12.5px;
    color: var(--muted);
    margin: 0;
  }
  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
  }
  .line input[type="range"] {
    flex: 0 1 260px;
  }
  .value {
    color: var(--ink);
    margin-left: 6px;
  }
  .year {
    width: auto;
  }
</style>
