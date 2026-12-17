<script lang="ts">
  // The verdict exactly as the library wrote it (label, sentence, reasons: never reworded),
  // with the numbers it rests on beside it: the random-strategy share in and out of sample,
  // the deflated Sharpe after the visitor's tries, and the Sharpe on each side of the split.
  import { pValue, percent, ratio } from "../lib/format.ts";
  import { verdictReasons, type Deflated, type Num, type Random, type Verdict } from "../lib/results.ts";

  interface Props {
    verdict: Verdict;
    random: Random;
    deflated: Deflated;
    sharpeIn: Num;
    sharpeOut: Num;
    split: string;
  }

  let { verdict, random, deflated, sharpeIn, sharpeOut, split }: Props = $props();

  const share = (value: Num) => (value === null ? "n/a" : percent(value, 0));
  // A one-reason verdict's sentence already says its reason; listing it again only repeats it.
  const reasons = $derived(verdictReasons(verdict));
</script>

<section class="verdict" aria-labelledby="verdict-label">
  <p class="label"><span class="k">Verdict</span> <strong id="verdict-label">{verdict.label}</strong></p>
  <p class="sentence">{verdict.sentence}</p>
  {#if reasons.length > 0}
    <ul class="reasons">
      {#each reasons as reason, i (i)}<li>{reason}</li>{/each}
    </ul>
  {/if}
  <dl class="facts">
    <div>
      <dt>Beat random strategies</dt>
      <dd class="num">{share(random.shareInSample)} in sample · {share(random.shareOutOfSample)} out of sample</dd>
      {#if random.reason}<dd class="why">{random.reason}</dd>{/if}
    </div>
    <div>
      <dt>Sharpe</dt>
      <dd class="num">{ratio(sharpeIn, 2)} in sample · {ratio(sharpeOut, 2)} out of sample (from {split})</dd>
    </div>
    <div>
      <dt>Deflated Sharpe</dt>
      <dd class="num">
        {ratio(deflated.excessSharpe, 2)} over a benchmark of {ratio(deflated.benchmark, 2)} after {deflated.trials ?? "n/a"}
        {deflated.trials === 1 ? "try" : "tries"} (p = {pValue(deflated.pValue)})
      </dd>
      {#if deflated.reason}<dd class="why">{deflated.reason}</dd>{/if}
    </div>
  </dl>
</section>

<style>
  .verdict {
    margin-top: 18px;
    padding: 14px 16px;
    border: 1px solid var(--line);
    border-left: 3px solid var(--accent);
    border-radius: var(--radius);
    background: var(--panel);
  }
  .label {
    margin: 0;
    font-size: 18px;
  }
  .label strong {
    font-weight: 600;
    margin-left: 6px;
  }
  .sentence {
    margin: 6px 0 0;
    font-size: 15px;
  }
  .reasons {
    margin: 8px 0 0;
    padding-left: 18px;
    font-size: 14px;
    color: var(--soft);
  }
  .facts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 10px 20px;
    margin: 12px 0 0;
  }
  dt {
    font: 500 11px/1.4 var(--mono);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }
  dd {
    margin: 2px 0 0;
    font-size: 13.5px;
  }
  .why {
    font-family: var(--sans);
    color: var(--muted);
    font-size: 12.5px;
  }
</style>
