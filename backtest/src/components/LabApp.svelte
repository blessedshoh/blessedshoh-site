<script lang="ts">
  // The backtest lab: the formula box, the settings, Run, and the results. The state lives
  // in the address (state.ts), the visitor's attempts in this browser only (attempts.ts), and
  // every number comes from backtestlab through the API (api.ts); nothing here evaluates a
  // formula or computes a statistic.
  import { onMount, untrack } from "svelte";
  import FormulaBox from "./FormulaBox.svelte";
  import Results from "./Results.svelte";
  import Settings from "./Settings.svelte";
  import { checkFormula, runLab } from "../lib/api.ts";
  import { attempt, browserStorage, clear, earlier, keyOf, status, type AttemptStore } from "../lib/attempts.ts";
  import { createFlight, TIMEOUT_MESSAGE } from "../lib/flight.ts";
  import { EXAMPLES, type Example } from "../lib/language.ts";
  import { readCheck, readRun, type Checked, type RunReport } from "../lib/results.ts";
  import { DEFAULTS, decode, encode, fromGuide, hedgeAllowed, sortTenors, type Hedge, type LabState, type Tenor } from "../lib/state.ts";
  import { track } from "../lib/track.ts";

  interface Props {
    apiBase: string;
    /** The page address's query, without "?": a shared link's state. */
    query: string;
  }

  let { apiBase, query }: Props = $props();

  // The link is read once, on the server and again in the browser, so the first paint already
  // shows the shared state.
  const opened = untrack(() => decode(query));
  let lab = $state<LabState>(opened.state);
  let dropped = $state<string[]>(opened.dropped);
  let checked = $state.raw<Checked | null>(null);
  let lastDay = $state<string | null>(null);
  let shown = $state.raw<{ run: RunReport; tenors: Tenor[]; encoded: string } | null>(null);
  let running = $state(false);
  let runProblem = $state("");
  let example = $state.raw<Example | null>(null);

  let store: AttemptStore | null = null;
  let storeStatus = $state<"ok" | "unavailable" | "unknown">("unknown");
  let tries = $state(0);
  let live = false;

  function refreshAttempts() {
    storeStatus = status(store);
    tries = earlier(store, "").count; // "" is no attempt's key, so every stored try counts
  }

  onMount(() => {
    store = browserStorage();
    refreshAttempts();
    if (fromGuide(query)) track("guide_try");
    else if (query.trim() !== "") track("link_opened");
    live = true;
  });

  // Keep the address bar in step with the settings, so a reload or a copied address restores them.
  let linkTimer = 0;
  $effect(() => {
    const encoded = encode($state.snapshot(lab) as LabState);
    if (!live) return;
    window.clearTimeout(linkTimer);
    linkTimer = window.setTimeout(() => history.replaceState(null, "", `?${encoded}`), 300);
  });

  function oncheck(result: Checked) {
    checked = result;
    if ("check" in result) lastDay = result.check.lastDay;
  }

  // ----- examples -----
  function loadExample(id: string) {
    const found = EXAMPLES.find((e) => e.id === id);
    if (!found) return;
    const tenors = sortTenors(found.tenors);
    lab.formula = found.formula;
    lab.tenors = tenors.length > 0 ? tenors : lab.tenors;
    lab.hedge = hedgeAllowed(lab.tenors, found.hedge).ok ? (found.hedge as Hedge) : "none";
    // The settings the library tests every example with (backtestlab.guide).
    lab.costBp = DEFAULTS.costBp;
    lab.delay = DEFAULTS.delay;
    lab.split = DEFAULTS.split;
    example = found;
    track("example"); // a usage count only: loading an example is no attempt
  }
  // The bet describes the example as loaded: hidden once its formula, maturities or hedge change.
  const exampleShown = $derived(
    example &&
      example.formula === lab.formula &&
      example.hedge === lab.hedge &&
      sortTenors(example.tenors).join() === sortTenors(lab.tenors).join()
      ? example
      : null,
  );

  // ----- Run -----
  const flight = createFlight();

  async function run() {
    const call = flight.start(); // aborts a run still in flight
    running = true;
    runProblem = "";
    const settings = $state.snapshot(lab) as LabState;
    const tenors = sortTenors(settings.tenors);
    let problem = "";
    try {
      // The attempt's key uses the service's canonical formula, so spacing makes no new attempt.
      let canonical: string | null = null;
      const latest = checked;
      if (latest && latest.source === settings.formula && "check" in latest && "formula" in latest.check) canonical = latest.check.formula;
      else {
        const read = readCheck(await checkFormula(apiBase, settings.formula, call.signal));
        if ("problem" in read) problem = read.problem;
        else {
          oncheck({ source: settings.formula, check: read.check });
          if ("error" in read.check) problem = `The formula can't run yet: ${read.check.error.message}.`;
          else canonical = read.check.formula;
        }
      }
      if (canonical !== null) {
        const key = keyOf(canonical, { ...settings, tenors });
        const report = await attempt(
          store,
          key,
          async (attempts) => {
            const body = {
              formula: settings.formula,
              tenors,
              hedge: settings.hedge,
              costBp: settings.costBp,
              delay: settings.delay,
              split: settings.split,
              attempts,
            };
            const read = readRun(await runLab<unknown>(apiBase, body, call.signal));
            if ("problem" in read) {
              problem = read.problem;
              return null;
            }
            return read.run;
          },
          (done) => done.metrics.inSample.sharpe,
        );
        if (report !== null) {
          refreshAttempts();
          lastDay = report.lastDay;
          shown = { run: report, tenors, encoded: encode(settings) };
          track("run");
        }
      }
    } catch (error) {
      if ((error as Error).name === "AbortError" && !call.timedOut()) return; // a newer Run replaced it
      problem = call.timedOut() ? TIMEOUT_MESSAGE : (error as Error).message;
    } finally {
      call.finish();
    }
    runProblem = problem;
    running = false;
  }

  const stale = $derived(shown !== null && shown.encoded !== encode($state.snapshot(lab) as LabState));

  // ----- share and clear -----
  let shareNote = $state("");
  async function share() {
    track("shared");
    const link = `${location.origin}/?${encode($state.snapshot(lab) as LabState)}`;
    try {
      await navigator.clipboard.writeText(link);
      shareNote = "Link copied. It holds the formula and settings only.";
    } catch {
      shareNote = `Copy this link: ${link}`;
    }
  }

  function clearAttempts() {
    const sure = window.confirm(
      `Clear your ${tries} ${tries === 1 ? "try" : "tries"} from this browser? The deflated Sharpe will then count fewer tries than you really made, so later results will look less like luck than they are.`,
    );
    if (!sure) return;
    if (clear(store)) track("attempts_cleared");
    refreshAttempts();
  }
</script>

<div class="lab wrap">
  <header class="top">
    <h1>Backtest lab</h1>
    <p class="lede">
      Write a rates trading rule as a formula, run it on US Treasury par yields since 1990, and see how much of the result luck
      explains. <a href="/guide">New to formulas? Start with the guide.</a>
    </p>
  </header>

  {#if dropped.length > 0}
    <div class="note" role="status">
      <p>The link had parts the lab can't use, so it loaded the rest:</p>
      <ul>
        {#each dropped as line, i (i)}<li>{line}</li>{/each}
      </ul>
      <button type="button" class="btn" onclick={() => (dropped = [])}>Dismiss</button>
    </div>
  {/if}

  <FormulaBox bind:formula={lab.formula} {apiBase} {oncheck} latest={checked} onrun={run}>
    {#snippet actions()}
      <label class="sr" for="examples">Examples</label>
      <select
        id="examples"
        class="field examples"
        value=""
        onchange={(e) => {
          const select = e.currentTarget as HTMLSelectElement;
          loadExample(select.value);
          select.value = "";
        }}
      >
        <option value="" disabled>Examples ▾</option>
        {#each EXAMPLES as ex (ex.id)}<option value={ex.id}>{ex.title}</option>{/each}
      </select>
      <button type="button" class="btn solid run" onclick={run}>{running ? "Running…" : "Run"}</button>
    {/snippet}
  </FormulaBox>

  {#if exampleShown}
    <p class="bet"><span class="k">The bet</span> {exampleShown.bet}</p>
  {/if}

  <Settings bind:lab {lastDay} />

  <div class="status" aria-live="polite">
    {#if running}<p>Running: a run takes a few seconds, up to about 10 when the lab's server is waking up. Run again to start over.</p>{/if}
    {#if runProblem}<p class="problem" role="alert">{runProblem}</p>{/if}
  </div>

  <div class="bar">
    <span class="muted">{lastDay ? `Data to ${lastDay}.` : "Data: US Treasury par yields from 1990."}</span>
    <span class="muted">
      {#if storeStatus === "unavailable"}
        This browser isn't keeping your tries (private mode, storage full or blocked, or holding something the lab can't read), so
        each run counts as your first and the deflated Sharpe counts fewer tries than you made.
      {:else if storeStatus === "ok"}
        Your tries in this browser: <span class="num">{tries}</span>.
      {/if}
    </span>
    <span class="actions">
      {#if storeStatus === "ok" && tries > 0}<button type="button" class="btn" onclick={clearAttempts}>Clear my attempts</button>{/if}
      <button type="button" class="btn" onclick={share}>Share link</button>
    </span>
  </div>
  {#if shareNote}<p class="muted share-note" role="status">{shareNote}</p>{/if}

  {#if shown}
    <Results run={shown.run} tenors={shown.tenors} {stale} />
  {:else}
    <p class="empty">
      Run the formula to see its P/L, always next to the luck tests: how it did on the years it wasn't tuned on, and how many random
      strategies with the same trading it beat.
    </p>
  {/if}

  <p class="caption">
    Backtests are run in Python by backtestlab, through the same API as the other labs. Illustrative only, not investment advice.
    <a href="/methodology">How it works</a> · <a href="/limits">Where it is wrong</a>
  </p>
</div>

<style>
  .lab {
    padding-top: 36px;
    padding-bottom: 64px;
  }
  h1 {
    margin: 0;
  }
  .lede {
    margin: 6px 0 20px;
    max-width: 72ch;
    color: var(--soft);
  }
  .note {
    margin: 0 0 16px;
    padding: 10px 14px;
    border: 1px solid var(--accent);
    border-radius: var(--radius);
    font-size: 14px;
  }
  .note p,
  .note ul {
    margin: 0 0 6px;
  }
  .examples {
    width: auto;
    flex: 0 0 auto;
  }
  .run {
    min-width: 92px;
  }
  .bet {
    margin: 10px 0 0;
    font-size: 14px;
  }
  .status p {
    margin: 12px 0 0;
    font-size: 14px;
  }
  .problem {
    padding: 10px 14px;
    border: 1px solid var(--loss);
    border-radius: var(--radius);
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 16px;
    align-items: center;
    margin-top: 16px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-left: auto;
  }
  .muted {
    color: var(--muted);
    font-size: 13px;
  }
  .share-note {
    margin: 6px 0 0;
    overflow-wrap: anywhere;
  }
  .empty {
    margin-top: 28px;
    color: var(--muted);
    max-width: 72ch;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .caption {
    margin-top: 30px;
    font: italic 400 14px/1.5 var(--serif);
    color: var(--muted);
    max-width: 78ch;
  }
  .caption a {
    font-style: normal;
    font-family: var(--sans);
    font-size: 13px;
    color: var(--soft);
  }
</style>
