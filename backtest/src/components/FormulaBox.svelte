<script lang="ts">
  // The formula box: suggestions as you type, a description of the name under the pointer,
  // and, 300 ms after the last keystroke, the API's check: the formula read back in words, or
  // its first problem pointing at the character with a link to that entry in the guide.
  // Nothing here parses the formula; the library does, through the check route.
  import { onDestroy, tick, type Snippet } from "svelte";
  import { checkFormula } from "../lib/api.ts";
  import { createFlight, TIMEOUT_MESSAGE } from "../lib/flight.ts";
  import { applySuggestion, describe, guideHref, nameUnder, pointAt, suggestions, typingAt } from "../lib/formula-help.ts";
  import { names, operator } from "../lib/language.ts";
  import { readCheck, type Checked } from "../lib/results.ts";

  interface Props {
    formula: string;
    apiBase: string;
    oncheck: (checked: Checked) => void;
    /** A check the lab made itself (Run checks before it runs), shown here at once. */
    latest?: Checked | null;
    onrun: () => void;
    actions?: Snippet;
  }

  let { formula = $bindable(), apiBase, oncheck, latest = null, onrun, actions }: Props = $props();

  const ALL = names();
  let input = $state<HTMLInputElement | null>(null);
  let measure = $state<HTMLSpanElement | null>(null);
  let caret = $state(0);
  let open = $state(false);
  let active = $state(0);
  let checked = $state.raw<Checked | null>(null);
  let checking = $state(false);

  // Run's own check answers before this box's debounced one; show it without waiting.
  $effect(() => {
    if (latest && latest.source === formula && latest !== checked) {
      checked = latest;
      checking = false;
    }
  });
  let hover = $state<{ x: number; name: string } | null>(null);

  const typing = $derived(typingAt(formula, caret));
  const offered = $derived(typing ? suggestions(typing.prefix, ALL) : []);
  const showList = $derived(open && offered.length > 0);
  // The help line follows the caret, so keyboard users get the hover's description too.
  const atCaret = $derived(nameUnder(formula, caret) ?? nameUnder(formula, caret - 1));
  const help = $derived(atCaret ? describe(atCaret) : null);
  const hoverHelp = $derived(hover ? describe(hover.name) : null);

  const problem = $derived(checked && checked.source === formula && "check" in checked && "error" in checked.check ? checked.check.error : null);
  const pointer = $derived(problem ? pointAt(formula, problem.position) : null);
  const words = $derived(checked && checked.source === formula && "check" in checked && "words" in checked.check ? checked.check.words : null);
  const failure = $derived(checked && checked.source === formula && "problem" in checked ? checked.problem : null);

  // ----- the check, 300 ms after the last change -----
  const flight = createFlight();
  let timer = 0;
  $effect(() => {
    const text = formula;
    window.clearTimeout(timer);
    if (text.trim() === "") {
      flight.cancel();
      checking = false;
      return;
    }
    timer = window.setTimeout(() => check(text), 300);
  });
  onDestroy(() => {
    clearTimeout(timer); // onDestroy also runs on the server, where there is no window
    flight.cancel();
  });

  async function check(text: string) {
    const call = flight.start();
    checking = true;
    let result: Checked;
    try {
      const read = readCheck(await checkFormula(apiBase, text, call.signal));
      result = "check" in read ? { source: text, check: read.check } : { source: text, problem: read.problem };
    } catch (error) {
      if ((error as Error).name === "AbortError" && !call.timedOut()) return; // a newer keystroke replaced it
      result = { source: text, problem: call.timedOut() ? TIMEOUT_MESSAGE : (error as Error).message };
    } finally {
      call.finish();
    }
    checking = false;
    checked = result;
    oncheck(result);
  }

  // ----- suggestions -----
  function syncCaret() {
    caret = input?.selectionStart ?? formula.length;
  }

  function oninput() {
    syncCaret();
    open = true;
    active = 0;
  }

  async function choose(name: string) {
    if (!typing) return;
    const next = applySuggestion(formula, typing, name, operator(name) !== undefined);
    formula = next.text;
    open = false;
    await tick();
    input?.focus();
    input?.setSelectionRange(next.caret, next.caret);
    caret = next.caret;
  }

  function onkeydown(event: KeyboardEvent) {
    if (showList) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        active = (active + step + offered.length) % offered.length;
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        choose(offered[active]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        open = false;
        return;
      }
    }
    if (event.key === "Enter") {
      event.preventDefault();
      onrun();
    }
  }

  // ----- the description of the name under the pointer -----
  function onpointermove(event: PointerEvent) {
    if (!input || !measure) return;
    const style = getComputedStyle(input);
    const charWidth = measure.getBoundingClientRect().width / 10;
    if (!(charWidth > 0)) return;
    const box = input.getBoundingClientRect();
    const x = event.clientX - box.left - parseFloat(style.paddingLeft) - parseFloat(style.borderLeftWidth) + input.scrollLeft;
    const name = nameUnder(formula, Math.floor(x / charWidth));
    hover = name ? { x: event.clientX - box.left, name } : null;
  }
</script>

<div class="box">
  <label class="k" for="formula">Formula</label>
  <div class="row">
    <div class="combo">
      <input
        id="formula"
        class="field formula"
        type="text"
        bind:this={input}
        bind:value={formula}
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls="formula-names"
        aria-activedescendant={showList ? `formula-name-${active}` : undefined}
        aria-describedby="formula-words formula-help"
        {oninput}
        {onkeydown}
        onkeyup={syncCaret}
        onclick={syncCaret}
        onblur={() => window.setTimeout(() => (open = false), 120)}
        {onpointermove}
        onpointerleave={() => (hover = null)}
      />
      <span class="measure" aria-hidden="true" bind:this={measure}>0000000000</span>
      {#if showList}
        <ul class="names" id="formula-names" role="listbox" aria-label="Names">
          {#each offered as name, i (name)}
            <li
              id="formula-name-{i}"
              role="option"
              aria-selected={i === active}
              onpointerdown={(e) => {
                e.preventDefault();
                choose(name);
              }}
            >
              <code>{describe(name)?.signature ?? name}</code>
            </li>
          {/each}
        </ul>
      {/if}
      {#if hover && hoverHelp}
        <div class="tip" role="tooltip" style="left: {Math.max(0, hover.x - 20)}px">
          <code>{hoverHelp.signature}</code>
          <span>{hoverHelp.text}</span>
        </div>
      {/if}
    </div>
    {@render actions?.()}
  </div>

  <p class="help" id="formula-help">
    {#if help}<code>{help.signature}</code>: {help.text}{:else}Type a name for suggestions; point at one for what it means. <a
        href="/guide">The formula guide</a
      >{/if}
  </p>

  <div class="words" id="formula-words" aria-live="polite">
    {#if formula.trim() === ""}
      <p class="problem">Write a formula, or pick one from the examples.</p>
    {:else if problem}
      <p class="problem">
        {problem.message}{#if problem.suggestion}; did you mean <code>{problem.suggestion}</code>?{/if}
        <a href={guideHref(problem.name)}>{problem.name ? `${problem.name} in the guide` : "The reference"}</a>
      </p>
      {#if pointer}
        <p class="pointer num" aria-hidden="true">{pointer.before}<mark>{pointer.at || " "}</mark>{pointer.after}</p>
      {/if}
    {:else if failure}
      <p class="problem">{failure}</p>
    {:else if words}
      <p><span class="k">In words</span> {words}</p>
    {:else if checking}
      <p class="muted">Reading the formula…</p>
    {/if}
  </div>
</div>

<style>
  .box {
    display: grid;
    gap: 6px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: stretch;
  }
  .combo {
    position: relative;
    flex: 1 1 360px;
    min-width: 0;
  }
  .formula {
    font-size: 15px;
    padding: 10px 10px;
  }
  .measure {
    /* Pinned inside the box: at its default place, after the input, it widened phone pages. */
    position: absolute;
    left: 0;
    top: 0;
    visibility: hidden;
    white-space: pre;
    font: 400 15px/1.2 var(--mono);
    font-variant-numeric: tabular-nums;
  }
  .names {
    position: absolute;
    z-index: 5;
    left: 0;
    top: calc(100% + 2px);
    min-width: 240px;
    margin: 0;
    padding: 4px 0;
    list-style: none;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: var(--radius);
  }
  .names li {
    padding: 5px 10px;
    cursor: pointer;
    font-size: 13px;
  }
  .names li[aria-selected="true"] {
    background: var(--panel);
    color: var(--accent);
  }
  .tip {
    position: absolute;
    z-index: 4;
    top: calc(100% + 4px);
    max-width: 340px;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--bg);
    font-size: 12.5px;
    display: grid;
    gap: 3px;
    pointer-events: none;
  }
  .help {
    margin: 0;
    font-size: 13px;
    color: var(--muted);
  }
  .words p {
    margin: 2px 0;
    font-size: 14px;
  }
  .problem {
    color: var(--loss);
  }
  .problem a {
    margin-left: 6px;
  }
  .pointer {
    white-space: pre;
    overflow-x: auto;
    font-size: 13.5px;
    color: var(--soft);
  }
  .pointer mark {
    background: var(--loss);
    color: var(--bg);
  }
  .muted {
    color: var(--muted);
  }
</style>
