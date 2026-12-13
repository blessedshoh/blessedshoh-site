# Backtest lab, stage 3 (API route, site, guide, release) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put the backtest lab in front of visitors at `backtest.blessedshoh.dev`. That means:
- a JSON service in `backtestlab`;
- a `/backtest` router on the existing Fly API, which tops up the history;
- an Astro site with the lab, the formula guide, in-lab help, and the methodology and limits pages;
- a release tag that the API pins.

**Architecture:** The work is in three parts, one per repository, each on its own branch and merged separately.
- **Part A, `backtestlab`:** adds `backtestlab.service`. It turns a JSON payload into `BacktestSettings` and `Attempts`, and turns a `LuckReport` back into JSON. It computes nothing, exactly like `bondlab.ui.service`.
- **Part B, `quant-core/api`:** a router that checks size and shape, runs the service off the event loop with a hard time limit, and holds the history in memory. At start-up it tops up the history from the bonds site's cached `/history.json`.
- **Part C, a new `backtest` package in the site monorepo:** it calls the API and keeps the visitor's attempt count in localStorage.

**Tech Stack:**
- Part A: Python 3.14 dev (≥3.11 runtime), numpy, scipy, bondlab v0.3.1.
- Part B: FastAPI on Fly (python:3.13-slim image).
- Part C: Astro 7, Svelte 5, `@astrojs/cloudflare`, wrangler, D1 (the hub database, header and hit counts only), and `node --test`, all copied from `bonds/`.

**Spec:** `site/docs/superpowers/specs/2026-12-12-backtest-lab-design.md`: Constraints; "The formula language" (errors); "The luck tests" (attempts); "The site"; "Stages" 3; "Testing" (Guide, Site).

## Global Constraints

- Three repos, each on a new branch:
  - **Part A:** `backtestlab`, branch `stage-3` from `main` (fca3f32).
  - **Part B:** `quant-core`, branch `backtest-api` from `main`.
  - **Part C:** `site`, branch `backtest-site` from `main`.
- Each repo's `CLAUDE.md` or existing conventions bind its part. The owner's explicit OK is needed before each merge, push, tag push, deploy, remote migration or production dashboard change.
- **Dependencies:**
  - `backtestlab` runtime dependencies stay `numpy`, `scipy` and `bondlab`.
  - The API adds only `backtestlab`, pinned to a release tag in `api/Dockerfile`, as bondlab is.
  - The site adds no npm dependency that `bonds/` doesn't already use.
- **Spec limits, enforced in the library and checked again at the API:**
  - formulas of at most 500 characters and 200 nodes;
  - at most 1,000 bootstrap paths and 1,000 random strategies;
  - sensitivity on the first 3 numbers, 9 values each;
  - a hard time limit per request.
- **No `eval` or `exec` anywhere:** formulas are parsed by the library only. The site never evaluates a formula itself.
- **D1:** the history is never read from D1 per run. The API tops up from the bonds site's year-block cache (`bonds/src/lib/history-data.ts`, served at `https://bonds.blessedshoh.dev/history.json`).
- **Privacy:** no cookies, no identifiers, no outside tracker. Attempts live in localStorage and go out only as a count and a list of in-sample Sharpes. The methodology page says so.
- **Anti-goals:**
  - No screen shows a Sharpe or a P/L curve without the out-of-sample split and the random-strategy share next to it.
  - The verdict text comes from the library unchanged and never says "profitable" or "works".
- **Public repos:** no exports, generated SQL, the owner's email, or real firms or people.
- **The frozen CFA site is untouched.**

## Decisions this plan makes (the spec leaves them to the builder)

1. **Order and merges.** Part A is merged and tagged `v0.1.0`; the tag push needs the owner's OK. Then Part B pins `v0.1.0`, then Part C. Parts B and C develop and test against an editable local install (`pip install -e ../backtestlab`) and a local API, so nothing is deployed until the last step.
2. **Visitors don't set compute size or seed:** `n_bootstrap = n_random = 1000` and `seed = 0`, fixed in the service. Ruling R17 deferred seed validation on exactly this.
3. **History top-up:**
   - **When:** the API's history starts as `bundled_history()`. At start-up, and at most once every 6 hours when a `run` arrives, a background task tops it up. It never blocks a request.
   - **Where from:** it fetches `https://bonds.blessedshoh.dev/history.json?years=Y`, with Y the smallest of 1, 2, 5, 10 whose window reaches back past the stored last day.
   - **How:** it passes the body to `backtestlab.service.top_up`, then swaps the module-level reference.
   - **Failure:** a failure or a gap over 10 years is logged, and the stored history stays.
   - **What visitors see:** every response carries `lastDay`.
4. **Time limit:**
   - One `run` at a time (`asyncio.Semaphore(1)`). A request waits at most 10 s for the slot, then gets 503 "busy".
   - A run gets `RUN_SECONDS = 40`, then 503 "took longer than 40 s". The thread finishes in the background, and the slot frees only when it does.
   - `check` and `language` are cheap and skip the semaphore.
   - The worst case measured locally is 7–8 s. Part B's last step measures it on Fly.
5. **Attempts in the browser:**
   - **Storage:** key `backtest.attempts.v1`, holding `{ "runs": [[key, insampleSharpe], ...], "evicted": n }`. The runs are in insertion order, at most 1,000 (oldest evicted, and `evicted` counts them).
   - **What counts as one attempt:** `key` is `JSON.stringify([canonicalFormula, sortedTenors, hedge, costBp, delay, split])`. `canonicalFormula` is the service's `formula` field from `check`, so spacing doesn't make a new attempt.
   - **What a run sends:** the *earlier* tries. `count` is `evicted` plus the number of stored keys other than this run's key, capped at 1,000,000. `sharpes` holds the finite in-sample Sharpes of those keys, the most recent 1,000.
   - **Recording:** after a successful run, the key is stored only if it is new, and a nan Sharpe is stored as `null`.
   - **"Clear my attempts"** empties the store, behind a confirm whose text says the deflated Sharpe will then count fewer tries than were really made.
6. **The language reaches the site as a committed snapshot.**
   - `backtest/src/data/language.json` is the `language` route's response from a local API.
   - It is written by `pnpm --filter backtest language` (`scripts/language.mjs`).
   - The guide, the autocomplete and the hover help read only this file.
   - Part C's smoke step fails if the snapshot differs from the live local route.
7. **Examples and tutorial steps live in the library** (`backtestlab/guide.py`), so the library's tests run every one on the bundled history. The site holds only their prose, keyed by `id`.

   | id | formula | tenors | hedge |
   |---|---|---|---|
   | `trend-10y` | `-delta(yield, 60)` | 10 Yr | none |
   | `carry-roll` | `rank(carry + rolldown)` | 2 Yr, 5 Yr, 10 Yr | parallel |
   | `curve-2s10s` | `if(maturity > 5, 1, -1) * ts_zscore(y10 - y2, 250)` | 2 Yr, 10 Yr | parallel |
   | `butterfly` | `-ts_zscore(curvature, 250) * if(maturity == 5, 2, -1)` | 2 Yr, 5 Yr, 10 Yr | parallel_slope |

   - **One-sentence bets:**
     - `trend-10y`: "Long the 10-year after its yield has fallen over the last three months, short after it has risen."
     - `carry-roll`: "Long the maturities that earn the most from carry and roll-down, short those that earn the least, DV01-neutral."
     - `curve-2s10s`: "When the 2s10s spread is wide against its last year, a DV01-neutral flattener betting it narrows; the reverse when it is narrow."
     - `butterfly`: "When curvature is high against its last year, a belly-against-wings butterfly, hedged against level and slope, betting it falls back."
   - **Butterfly sign:** the implementer checks the sign of the 5-year loading in `factors.py`. If the trade as written would profit when curvature *rises*, they flip the outer sign and say so in the report.
   - **Tutorial steps** (id, formula, tenors, hedge, delay):

     | id | formula | tenors | hedge | delay |
     |---|---|---|---|---|
     | `long` | `1` | 2 Yr, 5 Yr, 10 Yr | none | 1 |
     | `short` | `-1` | 2 Yr, 5 Yr, 10 Yr | none | 1 |
     | `trend` | `-delta(yield, 20)` | 10 Yr | none | 1 |
     | `revert` | `ts_zscore(yield, 250)` | 10 Yr | none | 1 |
     | `compare` | `rank(carry + rolldown)` | 2 Yr, 5 Yr, 10 Yr | none | 1 |
     | `hedge` | `rank(carry + rolldown)` | 2 Yr, 5 Yr, 10 Yr | parallel | 1 |
     | `delay` | `-delta(yield, 20)` | 10 Yr | none | 0 |
8. **The guide's worked example** has real numbers produced by the library, not typed into the page:
   - The formula is `-delta(yield, 20)` on 2 Yr, 5 Yr and 10 Yr, parallel hedge, on the stored day 2024-03-01.
   - The `language` route carries, for each tenor: the formula's value, the sized position, and the hedged position held from that day.
9. **Homepage card:** the owner adds the `backtest` row from the hub dashboard after deploy. That is a production edit, so there is no migration. The plan only adds the tool's labels to `hub/src/lib/labels.ts`.
10. **The full-history-PCA comparison** that the spec puts on the methodology page links to walkthrough 03's trap 2. It doesn't copy numbers into the page.

## Review Focus

1. **The API is asleep, slow, busy or timing out.**
   - The lab keeps the form and shows the API's message in words. A Run while one is in flight cancels the first one (AbortController).
   - Test: Task C3, `api.test.mjs`.
2. **localStorage is missing, full or corrupt** (private mode, or another tab wrote junk).
   - Attempts fall back to count 0 with a visible note, and the store never throws.
   - Test: Task C3, `attempts.test.mjs`.
3. **A shared URL with hostile or stale parameters:**
   - an over-long formula, an unknown tenor, or a hedge the selection can't support;
   - a cost outside the slider, a delay of 2, a split outside the data.
   - The lab loads the valid parts and says what it dropped.
   - Test: Task C3, `state.test.mjs`.
4. **The bonds site is down, or answers junk, when the API starts.**
   - The API serves the bundled history, start-up succeeds, and `lastDay` tells the truth.
   - Test: Task B2.
5. **Two visitors run at once on the 512 MB machine.**
   - The second waits up to 10 s, then gets 503 with a message that says try again. It never hangs or runs both at once.
   - Test: Task B1.

---

## Part A: `backtestlab` (branch `stage-3`)

### Task A1: Examples, tutorial steps and lookbacks for the guide

**Files:**
- Create `src/backtestlab/guide.py` and `tests/test_guide.py`.
- Modify `src/backtestlab/formula/language.py`: add `lookback: str` to `Field`.
- Export `EXAMPLES`, `TUTORIAL`, `Example` and `TutorialStep` from `backtestlab/__init__.py`, and update `tests/test_public_api.py`.

**Interfaces:**
- **Produces:**
  - `Example(frozen)`: `id`, `title`, `formula`, `tenors: tuple[str, ...]`, `hedge: HedgeMode`, `bet: str`.
  - `TutorialStep(frozen)`: `id`, `formula`, `tenors`, `hedge`, `delay: Literal[0, 1]`.
  - `EXAMPLES: tuple[Example, ...]` and `TUTORIAL: tuple[TutorialStep, ...]`, with the values of Decision 7.
  - `Field.lookback` is the history a field needs before its first value:
    - `"none"` for `yield`, `carry`, `maturity`, `y3m`, `y2`, `y5`, `y10` and `rolldown`;
    - `"1 day"` for `returns`;
    - `"250 days (the factor fit)"` for `level`, `slope` and `curvature`.
  - An operator's lookback is derived, not stored: its window for `"time"` operators, none otherwise.

- [ ] **Step 1: Failing tests** in `tests/test_guide.py`:
  - `test_every_example_and_step_runs`: each `EXAMPLES` and `TUTORIAL` entry runs with `run(bundled_history(), BacktestSettings(...))`, split 2010-01-01, cost 0.5. Its full-period Sharpe is finite.
  - `test_every_reference_example_runs`: each `FIELDS` and `OPERATORS` `.example` parses and runs on 2 Yr, 5 Yr and 10 Yr with no hedge.
  - `test_examples_read_back_in_words`: `in_words(parse(e.formula))` equals a hand-written sentence per example. Write the expected sentences by reading the `words` templates, not by printing the output.
  - `test_ids_are_unique_and_tenors_support_the_hedge`: a parallel hedge has ≥ 2 tenors and `parallel_slope` has ≥ 3.
  - `test_every_field_has_a_lookback`.
- [ ] **Step 2–4:** fail, implement, pass. Then the full suite, `mypy` and `ruff`.
- [ ] **Step 5: Commit:** "Examples, tutorial steps and lookbacks for the formula guide".

### Task A2: The JSON service

**Files:**
- Create `src/backtestlab/service.py`, `tests/test_service.py` and `tests/test_wheel.py`.
- Modify `README.md` (a "Service" section).

**Interfaces:**
- **Consumes:**
  - `parse`, `to_text`, `numbers`, `in_words`, `FormulaError` (`.message`, `.position`, `.suggestion`);
  - `run`, `BacktestSettings`, `UNIVERSE`, `luck_report`, `Attempts`, `LuckReport`;
  - `FIELDS`, `OPERATORS`, `EXAMPLES`, `TUTORIAL`;
  - `MAX_CHARACTERS`, `MAX_NODES` and `MAX_WINDOW` from the parser.
- **Produces:**
  - `PayloadError(ValueError)`.
  - `handle(route: str, payload: Mapping[str, object], market: MarketHistory) -> dict[str, object]`, with routes `"language"`, `"check"` and `"run"`.
  - `ROUTES = ("language", "check", "run")`.
  - It computes nothing: every number comes from a library call. Responses are strict JSON: `nan` and `inf` become `null`, dates become ISO strings, and keys are camelCase.
  - **`check` payload:** `{formula}`. **Response:**
    - `{formula: to_text(tree), words, numbers: [{ordinal, value, start, isWindow}]}`.
    - Or `{error: {message, position, suggestion, name}}`, where `name` is the field or operator the error is about, or `null`. Parse errors are *not* 422; the box shows them.
  - **`run` payload:**
    - `formula`, `tenors` (labels), `hedge` (`"none" | "parallel" | "parallel_slope"`), `costBp` (0–10), `delay` (0 | 1), `split` (`YYYY-MM-DD`);
    - `attempts`: `{count: int, sharpes: (number | null)[]}`. The `null`s are dropped before `Attempts` is built.
    - Any other key, a wrong type or a value out of range raises `PayloadError`, naming the key and the value. A formula that doesn't parse raises `PayloadError` carrying the `FormulaError` text.
  - **`run` response:**
    - `{formula, words, lastDay, split, days, pnl, metrics: {inSample, outOfSample, full}, bootstrap: {inSample, outOfSample, full}, random, deflated, sensitivity, verdict}`.
    - `days` and `pnl` are the result's days and daily P/L, with `null` for warm-up days and the last day. The site cumulates them.
    - Every other block is the library dataclass's fields in camelCase, nested as they are.
  - **`language` response:**
    - `{fields, operators, examples, tutorial, tenors, limits: {characters, nodes, window, bootstrap, random}, lastDay, worked}`.
    - `worked` is Decision 8: `{day, formula, tenors, hedge, rows: [{tenor, value, sized, held}]}`, read from `run(...)`'s positions.
  - `top_up(market: MarketHistory, body: Mapping[str, object]) -> MarketHistory`:
    - It reads a bonds `/history.json` body (`tenors`, `days`, percent `yields` with `null`s).
    - It builds a `TreasuryDay` (decimal yields; a `null` tenor is absent) for each day after `market.days[-1]`, and returns `extend_history(market, those)`.
    - A malformed body raises `PayloadError`.

- [ ] **Step 1: Failing tests** in `tests/test_service.py`:
  - `test_check_reads_back`: `-delta( yield ,20)` gives `formula == "-delta(yield, 20)"` and `numbers == [{ordinal: 0, value: 20, isWindow: True, ...}]`.
  - `test_check_error_points_at_the_character`: `-delta(yeild, 20)` gives `position == 7`, `suggestion == "yield"`, `name == None`.
  - `test_run_matches_the_library`:
    - Run the `carry-roll` example through `handle("run", …)` with `attempts {count: 3, sharpes: [0.4, -0.1, 0.2]}`.
    - Its `metrics.inSample.sharpe` and `verdict.label` equal `luck_report(...)` called directly with the same settings, n = 1000 and seed 0.
  - `test_run_rejects` (one case each, each `PayloadError` naming the value):
    - an unknown key; `costBp` −1 or 11; `delay` 2; `tenors` empty or with an unknown label;
    - a parallel hedge on 1 tenor; `split` not a date; `attempts.count` `True`; a 501-character formula.
  - `test_json_is_strict`: `json.dumps(handle("run", …), allow_nan=False)` succeeds for a never-live formula (`ts_mean(yield, 2520)`, split 1995-01-01).
  - `test_language_lists_every_name`: the `fields` and `operators` names equal `FIELDS` and `OPERATORS`. The `worked` rows on 2024-03-01 equal the positions read from `run(...)` directly.
  - `test_top_up`:
    - Take the bundled history truncated to its first 300 days (via `load_history` of a temp `save_history`), and a hand-built body for the next 3 stored days, with percent yields copied from the bundled `yields` rows.
    - `top_up` equals the bundled history's first 303 days, to 1e-12, on `total` and `dv01`.
    - A body whose days all lie on or before the last day returns the history unchanged.
  - `tests/test_wheel.py::test_wheel_ships_the_history`: `pip wheel . --no-deps -w <tmp>` gives a wheel whose zip listing has `backtestlab/data/history.npz`. Mark it `slow`, deselected by default like the walkthroughs, and run it in this task.
- [ ] **Step 2–4:** fail, implement, pass. Then the full suite, `mypy` and `ruff`. Record in the report the size of a `run` response as JSON, raw and gzipped.
- [ ] **Step 5: Commit:** "A JSON service for the API: language, check and run".
- [ ] **Step 6:** Stop. Report to the owner. Merging `stage-3`, pushing `main` and pushing tag `v0.1.0` each need their OK.

## Part B: `quant-core` API (branch `backtest-api`)

### Task B1: The `/backtest` router

**Files:**
- Create `api/backtest.py` and `tests/test_backtest_api.py`.
- Modify `api/main.py` (include the router; `/health` unchanged) and `api/Dockerfile`: `ARG BACKTESTLAB_VERSION=v0.1.0` and a `pip install` from the tag tarball, after bondlab's line.

**Interfaces:**
- **Consumes:** `backtestlab.service.handle`, `ROUTES` and `PayloadError`; `api.backtest_history.current()` (Task B2).
- **Produces:**
  - `GET /backtest/language`, `POST /backtest/check` and `POST /backtest/run`.
  - Body cap 64,000 bytes, with `_capped_body` copied from `fixed_income.py` (413 over the cap).
  - Non-JSON, or not an object: 422.
  - `PayloadError` or `ValueError`: 422 with the message.
  - Unknown route: 404.
  - `run` holds `asyncio.Semaphore(1)`, waits at most `SLOT_SECONDS = 10` (then 503 "another run is in progress; try again in a few seconds"), and runs under `asyncio.wait_for(…, RUN_SECONDS = 40)` (then 503 "the run took longer than 40 s").

- [ ] **Step 1: Failing tests** (`pytest.importorskip("backtestlab")`):
  - `test_routes_answer_with_the_service_values`: each route's JSON equals `json.loads(json.dumps(handle(route, payload, current())))`, as in the fixed income tests.
  - `test_bad_payload_is_422_with_the_service_message`.
  - `test_unknown_route_is_404` and `test_body_over_the_cap_is_413`.
  - `test_second_run_waits_then_is_busy` (Review Focus 5): monkeypatch `handle` to sleep, `SLOT_SECONDS` to 0.2 and `RUN_SECONDS` to 5. Two concurrent requests give one 200 and one 503 whose detail says "try again".
  - `test_slow_run_is_503`: `RUN_SECONDS` 0.1 and a sleeping `handle`.
- [ ] **Step 2–4:** fail, implement, pass. Then the full `pytest` and `ruff`, with `pip install -e ../backtestlab` in the venv.
- [ ] **Step 5: Commit:** "Backtest lab routes: language, check and run, one run at a time".

### Task B2: The history in memory and its top-up

**Files:** Create `api/backtest_history.py` and `tests/test_backtest_history.py`. Modify `api/main.py` to start the top-up from the app's lifespan.

**Interfaces:**
- **Produces:**
  - `current() -> MarketHistory`.
  - `async def refresh(fetch: Callable[[str], bytes] = _fetch, today: date | None = None) -> None`:
    - It picks Y per Decision 3, fetches `BONDS_HISTORY_URL?years=Y` in a thread with a 20 s timeout, calls `top_up`, and swaps the reference.
    - It logs and keeps the old history on any error.
  - `maybe_refresh()`: called by `run`. It starts `refresh` in the background when the last refresh began more than 6 hours ago, and never awaits it.

- [ ] **Step 1: Failing tests** with an injected `fetch`:
  - `test_start_up_survives_a_dead_source` (Review Focus 4): `fetch` raises `URLError`, junk bytes, or JSON without `days`. `current()` is still the bundled history, and the app's `/health` answers 200.
  - `test_top_up_appends_new_days`: a body built from the bundled history's own last rows, after truncating `current()` to 300 days in the test, extends it to 303 days.
  - `test_window_choice`: gaps of 10 days, 400 days and 3 years give years 1, 2 and 5. A gap of 11 years fetches nothing and logs.
  - `test_refresh_is_throttled`: two `maybe_refresh()` calls within 6 hours start one refresh.
- [ ] **Step 2–4:** fail, implement, pass. Then the full `pytest` and `ruff`.
- [ ] **Step 5: Commit:** "Top up the backtest history from the bonds site's cache".
- [ ] **Step 6:** Stop. Report to the owner. Merging, pushing and `fly deploy` each need their OK.
  - After the deploy, time three `run`s of the `butterfly` example and the worst case (8 tenors, `parallel_slope`, `rank(carry + rolldown) * ts_zscore(level, 60) * sign(slope)`) on Fly.
  - Report the times next to `RUN_SECONDS`.

## Part C: site (branch `backtest-site`)

### Task C1: The `backtest` package

**Files:**
- Create `backtest/` by copying the shape of `bonds/`:
  - `package.json` (name `backtest`, port 4324);
  - `astro.config.mjs` (`site: "https://backtest.blessedshoh.dev"`);
  - `wrangler.jsonc` (name `blessedshoh-backtest`, the hub D1 binding, custom domain `backtest.blessedshoh.dev`);
  - `tsconfig.json`, `src/env.d.ts`, `src/layouts/Base.astro`, `src/layouts/Doc.astro`, `src/middleware.ts`;
  - `src/pages/hit.ts`, `robots.txt.ts`, `sitemap.xml.ts`;
  - `src/lib/track.ts`, with `EVENTS = ["run", "example", "guide_try", "shared", "link_opened", "attempts_cleared"]`;
  - `tests/seo.test.mjs`.
- Modify:
  - `pnpm-workspace.yaml`, and the root `package.json` scripts (`dev:backtest`, `build:backtest`);
  - `hub/src/lib/labels.ts`: tool name "Backtest lab", plus one label per event.

**Interfaces:** `track(event)`, as in bonds. Headers, feature banner and project links come from the hub database, as in bonds.

- [ ] **Step 1:** `seo.test.mjs` asserts the canonical URLs and the sitemap's pages: `/`, `/guide`, `/methodology` and `/limits`.
- [ ] **Step 2–4:** fail, scaffold with placeholder pages, pass. `pnpm --filter backtest build` and `check` are clean.
- [ ] **Step 5: Commit:** "Backtest lab site: package, layouts and usage counting".

### Task C2: The language snapshot and the formula guide

**Files:**
- Create `backtest/scripts/language.mjs`, `backtest/src/data/language.json`, `backtest/src/lib/language.ts` and `backtest/src/pages/guide.astro`.
- Create `backtest/src/data/guide-text.ts` (tutorial prose and common mistakes, keyed by step id) and `backtest/tests/guide.test.mjs`.

**Interfaces:**
- **Produces:**
  - `language.ts` exports the snapshot typed: `names()`, `field(name)`, `operator(name)`, `lookback(name)`, `anchor(name) => "ref-" + name`.
  - `tryLink(step)` builds a lab URL for a step, using `state.ts`'s `encode` (Task C3; define `encode` there first if C2 runs before it).
  - The guide sections are the spec's four:
    - how a formula becomes a trade, using `worked`;
    - the tutorial, each step with "Try it";
    - the reference, one entry per field and operator: meaning, arguments, one-line example, lookback;
    - common mistakes: almost-always-zero formulas, windows longer than the data, and a high yield meaning a low price.

- [ ] **Step 1: Failing tests** in `guide.test.mjs`:
  - every snapshot name has a rendered reference entry, and every entry is a snapshot name (read from the built HTML of `/guide`);
  - every `tutorial` id has prose in `guide-text.ts`, and `guide-text.ts` has no other ids;
  - every "Try it" link decodes back, through `state.ts`, to that step's settings.
- [ ] **Step 2–4:** start the local API (`python api/dev.py` in quant-core with the editable backtestlab) and write the snapshot with `pnpm --filter backtest language`. Then fail, implement, pass.
- [ ] **Step 5: Commit:** "Formula guide: worked example, tutorial, reference and common mistakes".

### Task C3: Lab state, attempts and API calls

**Files:**
- Create in `backtest/src/lib/`: `state.ts`, `attempts.ts`, `api.ts`, `format.ts`.
- Create in `backtest/tests/`: `state.test.mjs`, `attempts.test.mjs`, `api.test.mjs`.

**Interfaces:**
- **Produces:**
  - `state.ts`:
    - `LabState {formula, tenors, hedge, costBp, delay, split}` and `DEFAULTS` (the `trend-10y` example, cost 0.5, delay 1, split 2010-01-01).
    - `encode(s) => URLSearchParams string`, with keys `f`, `t` (comma labels), `h`, `c`, `d`, `s`.
    - `decode(query) => {state, dropped: string[]}`: invalid parts fall back to `DEFAULTS` and are named in `dropped`.
    - `hedgeAllowed(tenors, hedge) => {ok, reason}`.
  - `attempts.ts`, with an injectable `Storage`:
    - `keyOf(canonicalFormula, state)`;
    - `earlier(store, key) => {count, sharpes}`;
    - `record(store, key, sharpe)`;
    - `clear(store)`;
    - `status(store) => "ok" | "unavailable"`.
    - All per Decision 5. They never throw.
  - `api.ts`:
    - `checkFormula(apiBase, formula, signal)`, `runLab(apiBase, body, signal)` and `loadLanguage(apiBase)` (used by `scripts/language.mjs`).
    - Errors become `Error(detail in words)`. A 503 keeps the API's text. A network failure reads "The lab's server is waking up or unreachable. Try again in a few seconds."

- [ ] **Step 1: Failing tests:**
  - `state.test.mjs` (Review Focus 3):
    - a round trip of every tutorial step;
    - `decode` of a 600-character formula, tenor `"4 Yr"`, `h=parallel` with one tenor, `c=99`, `d=2` and `s=1980-01-01`. Each is dropped and named, and the rest kept.
  - `attempts.test.mjs` (Review Focus 2):
    - a storage whose `getItem` throws, and one holding `"{junk"`. Both give `status "unavailable"` or a reset, and `count 0`, with no throw.
    - Re-recording a key doesn't count twice.
    - The run's own key is excluded from `earlier`.
    - The 1,001st key evicts the oldest and increments `evicted`.
    - `count` is capped at 1,000,000.
  - `api.test.mjs` (Review Focus 1), with an injected `fetch`:
    - 422 with `detail`; 503 "busy"; an HTML 502 page; a rejected fetch;
    - an aborted signal rejects with `AbortError` and no message.
- [ ] **Step 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit:** "Lab state in the URL, attempts in localStorage, and API calls".

### Task C4: The lab page

**Files:**
- Create in `backtest/src/components/`:
  - `LabApp.svelte`, `FormulaBox.svelte`, `Settings.svelte`;
  - `Results.svelte`, `PnlChart.svelte`, `Verdict.svelte`;
  - `SensitivityChart.svelte`, `YearBars.svelte`, `CarryVsRates.svelte`.
  - Charts follow `bonds/src/components/LineChart.svelte`.
- Modify `backtest/src/pages/index.astro`.

**Interfaces:**
- **Consumes:** Tasks C2 and C3, plus the `run` and `check` responses (Task A2).
- **Behaviour:**
  - **The formula box:**
    - autocomplete of snapshot names as you type;
    - a hover description on a name;
    - after a 300 ms debounce, a `check` call that updates the "In words" line, or shows the error with a link to `/guide#ref-<name>` (to `/guide#reference` when `name` is null).
  - **Examples ▾:** loads an example and shows its one-sentence bet. Loading counts nothing.
  - **Settings:**
    - maturity toggles;
    - hedge radios, each disabled with its `hedgeAllowed` reason;
    - a cost slider from 0 to 5 bp in steps of 0.1;
    - delay 1, or 0 labelled "lookahead: trades at a close whose yields weren't published yet";
    - the out-of-sample year.
  - **Run:**
    - sends `earlier(...)` as `attempts`, records the in-sample Sharpe on success, tracks `run`, and aborts an earlier in-flight run;
    - shows "data to `lastDay`".
  - **Results are one component.** `Results.svelte` renders the P/L chart only together with the verdict, the out-of-sample split and the random-strategy share; there is no other path to the chart (anti-goal).
  - **The P/L chart:**
    - cumulative P/L from the first live day, with the in-sample and out-of-sample bootstrap 5–95% bands;
    - the out-of-sample band is offset to the real cumulative P/L at the split;
    - a split marker.
  - **The verdict:** the label, the sentence and the reasons, verbatim from the API.
  - **Tabs:** sensitivity lines (a note for a 0 literal), P/L by year, and carry-and-roll against rate moves.
  - **Other controls:**
    - a share button, which copies `encode(state)` and tracks `shared`;
    - a visit with a query decodes it, shows `dropped` and tracks `link_opened`;
    - "Clear my attempts", per Decision 5, tracks `attempts_cleared`;
    - a note when attempts are `unavailable`.
- [ ] **Step 1:** Unit-test any pure helper you add (for example cumulating `pnl` with `null`s, or offsetting the band) in `backtest/tests/results.test.mjs`. Expected values are worked by hand.
- [ ] **Step 2:** Build. Then check by hand against the local API:
  - each example runs;
  - a parse error links to the right guide entry;
  - a parallel hedge with one maturity is disabled with its reason;
  - a reload of a shared link restores the state.
- [ ] **Step 3: Commit:** "The lab page: formula box with help, settings, results and verdict".

### Task C5: Methodology and limits pages, README

**Files:** Create `backtest/src/pages/methodology.astro` and `backtest/src/pages/limits.astro`. Modify the root `README.md` (the new package).

- [ ] **Step 1: The methodology page states:**
  - **Data and P/L:** the data source, and constant-maturity par bonds repriced on the next day's curve, with funding at the 3-month rate.
  - **Timing and hedging:**
    - the timing rule (delay 1 earns r(t+1); delay 0 is lookahead);
    - sizing to $10,000 per bp;
    - the trailing 250-day factor hedge, linking walkthrough 03's trap 2 for the full-history difference (Decision 10).
  - **Costs** on changes in DV01.
  - **The luck tests:** each test, with its source and the library constants it uses:
    - 1,000 paths, 5/50/95 percentiles;
    - shifts of at least 252 days;
    - sensitivity from half to double, in-sample only.
  - **The verdict:**
    - its three labels, with `P_VALUE_MAX = 0.10`, `RANDOM_SHARE_MIN = 0.90` and `OUT_OF_SAMPLE_RATIO_MIN = 1/3`;
    - an undefined number fails its check;
    - live days only (warm-up dropped).
  - **The deflated Sharpe:**
    - what counts as an attempt (spec list);
    - with no earlier tries it isn't deflated;
    - with tries but fewer than 2 recorded Sharpes, the variance assumed from noise (ruling R16);
    - the limits of 1,000,000 tries and |Sharpe| ≤ 100.
  - **Privacy:** what localStorage holds, and that only a count and a list of numbers leave the browser.
  - **Where to reproduce it:** links to the library, the walkthroughs and the exercises.
- [ ] **Step 2: The limits page states:**
  - constant-maturity bonds, not real issues, with the roll not charged;
  - a flat bid-ask cost;
  - no 20- or 30-year bonds;
  - a few days' lag behind the Treasury (`lastDay`);
  - attempts are per browser and can be cleared;
  - a lucky-looking result can still pass, because the tests bound luck and prove nothing.
- [ ] **Step 3:** `seo.test.mjs` passes. Build. **Commit:** "Methodology and limits pages for the backtest lab".

### Task C6: Smoke run against the local API, then stop

**Files:** Create `backtest/scripts/smoke.mjs`. Modify `backtest/package.json` (`"smoke": "node scripts/smoke.mjs"`).

- [ ] **Step 1: `smoke.mjs`** (`API` defaults to `http://127.0.0.1:8000`):
  - fails if `GET /backtest/language` differs from `src/data/language.json` (Decision 6);
  - runs each example and tutorial step through `/backtest/run` with empty attempts, and checks every response has a `verdict.label`;
  - checks a bad formula gives a `check` error with a position.
- [ ] **Step 2:** With the local API and `pnpm --filter backtest dev` both running, `pnpm --filter backtest smoke` and `pnpm --filter backtest test` pass. `pnpm --filter bonds test` still passes. `pnpm --filter hub test` passes, if the hub has tests.
- [ ] **Step 3: Commit:** "Backtest lab smoke run against the local API".
- [ ] **Step 4:** Stop and report to the owner. Each of these needs their OK, in this order:
  1. merge and push `backtest-site`;
  2. `pnpm --filter backtest run deploy`;
  3. the owner adds the hub project row (slug `backtest`, URL `https://backtest.blessedshoh.dev`, tag "Rates", status live) from the dashboard;
  4. a production smoke run with `API=https://api.blessedshoh.dev`.
