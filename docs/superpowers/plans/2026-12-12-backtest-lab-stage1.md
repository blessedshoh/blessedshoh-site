# Backtest lab, stage 1 (library core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new public library, `backtestlab`, that turns a formula into positions in eight
constant-maturity Treasuries and reports daily P/L and metrics since 1990, with no
lookahead. It ships with walkthroughs 01–03 and an exercise for each.

**Architecture:** The data comes from a returns matrix built once from the Treasury's daily
par curves with bondlab, stored as a compressed `.npz` file inside the package and topped
up a day at a time. A hand-written parser turns formula text into an immutable tree, and
an evaluator turns the tree into a days × maturities array. Hedging, sizing and the
backtest loop are plain numpy on that array. The luck tests (stage 2) and the API and
site (stage 3) get separate plans.

**Tech Stack:** Python ≥3.11, numpy, scipy, bondlab v0.3.1 (pinned by tag), hatchling,
pytest, hypothesis, mypy --strict, ruff (ALL). Walkthroughs use nbclient, nbformat,
ipykernel and matplotlib.

**Spec:** `site/docs/superpowers/specs/2026-12-12-backtest-lab-design.md`

## Global Constraints

- New repo at `C:\Users\blessedshoh\code\blessedshoh\backtestlab`, MIT, Copyright (c) 2026 Shohruh, the same text as `bondlab/LICENSE`.
- Runtime dependencies are `numpy>=2.1`, `scipy>=1.14.1` and `bondlab @ https://github.com/blessedshoh/bondlab/archive/refs/tags/v0.3.1.tar.gz`. Nothing else without the owner's sign-off.
- Follow `bondlab/CLAUDE.md` where it applies:
  - `mypy --strict` with no `# type: ignore` and no overrides
  - `@dataclass(frozen=True, slots=True)` value objects, `datetime.date` for dates
  - no `utils.py`, `helpers.py`, `misc.py` or `common.py`
  - actionable errors that name the values
  - each public function's docstring states its formula and cites a source
  - tests take expected values from closed forms, hand-worked cases or properties, never from the implementation's own output
- Copy bondlab's `[tool.mypy]` and `[tool.ruff]` sections verbatim, changing only the package name.
- No network access inside `src/backtestlab/`. Only `scripts/build_history.py` downloads anything.
- Never `eval`, `exec` or `compile` formula text.
- Formula limits: 500 characters, 200 nodes, nesting depth 50. Window arguments are integer literals from 1 to 2520.
- Universe: `("3 Mo", "6 Mo", "1 Yr", "2 Yr", "3 Yr", "5 Yr", "7 Yr", "10 Yr")`, the bondlab `TENORS` labels. The optional 20 Yr and 30 Yr are not part of stage 1.
- Curves use bondlab's `MonotoneConvex`.
- Book: total absolute DV01 of $10,000 per bp. Delay is 1 by default.
- P/L day indexing (spec, "Timing"):
  - *r(d)* is the return from the close of *d* to the close of *d+1*.
  - The `returns` field on day *t* is *r(t−1)*.
  - With delay *k*, the position from day *t*'s formula earns *r(t+k)*.
- The roll is not charged. Costs are `cost_bp × Σ|ΔDV01|` on the day the position changes.
- Hedges use the selected maturities only:
  - `parallel` needs at least 2.
  - `parallel_slope` needs at least 3, with PCA on a trailing 250-day window refitted on the first stored day of each month.
- Public repo: no exports, generated SQL, the owner's email, or real firms or people. The generated history file is public-domain Treasury data and is allowed.
- The owner's explicit OK before creating the GitHub repo, and before each push or merge.

## Review Focus

1. **Formulas that divide by zero or overflow** (`yield / (y2 - y2)`): positions must come out flat for that cell, never `inf` or `NaN` in the P/L. The test is in Task 6.
2. **Days where one maturity wasn't published:** only that maturity is flat that day, and the rest of the book still trades. The test is in Task 3.
3. **Pathological text** (`((((…))))` 10,000 deep, a 2,000-character formula, an empty string): a `FormulaError` with a position, never `RecursionError` or a hang. The test is in Task 4.
4. **A window longer than the history before a date** (`ts_mean(yield, 2520)` in 1990): `NaN` until enough days exist, so positions are flat, not an error. The test is in Task 6.
5. **A hedge the selection can't support** (`parallel` with only `10 Yr` selected): an actionable `ValueError` naming the mode and the count, not a silently flat book. The test is in Task 7.

---

## File Structure

```
backtestlab/
  LICENSE  README.md  CLAUDE.md  pyproject.toml  .gitignore
  scripts/build_history.py            download yearly CSVs, build, save (the only network code)
  src/backtestlab/
    __init__.py                        public re-exports
    universe.py                        the eight tenors, selection by label
    market.py                          MarketHistory, one-day returns, build and extend
    storage.py                         save_history / load_history (.npz + JSON header)
    data/history.npz                   generated; committed
    formula/
      __init__.py
      language.py                      FIELDS, OPERATORS: the single source of truth
      tree.py                          node classes, to_text, node_count, numbers
      parser.py                        FormulaError, parse
      evaluate.py                      evaluate(tree, market, columns) -> array
      words.py                         in_words(tree) -> str
    factors.py                         trailing PCA loadings and factor scores
    hedge.py                           HedgeMode, hedge(...)
    sizing.py                          size(...)
    backtest.py                        BacktestSettings, BacktestResult, run(...)
    metrics.py                         Metrics, SplitMetrics, metrics(...), split_metrics(...)
  tests/  conftest.py (impl fixture + small synthetic market)  test_*.py  property/
  walkthroughs/ 01_data_and_returns.ipynb  02_formula_parser.ipynb  03_backtest_and_traps.ipynb
  exercises/ conftest.py  returns.py  parser.py  backtest.py  test_returns.py  test_parser.py  test_backtest.py
```

---

### Task 1: Repository skeleton

**Files:** Create `LICENSE`, `README.md`, `CLAUDE.md`, `pyproject.toml`, `.gitignore`, `src/backtestlab/__init__.py`, `src/backtestlab/py.typed`, `src/backtestlab/universe.py`, `tests/test_universe.py`.

**Interfaces:**
- Produces:
  - `UNIVERSE: tuple[Tenor, ...]`, the eight tenors in maturity order.
  - `select(labels: Sequence[str]) -> tuple[int, ...]`, which returns column indices in maturity order. It raises `ValueError` naming an unknown label and listing the valid ones, and also raises on an empty or repeated selection.

- [ ] **Step 1: Ask the owner** whether to create the GitHub repo `blessedshoh/backtestlab`, public, now or at the end of the stage. Work locally either way.
- [ ] **Step 2: Write the config files.**
  - `pyproject.toml` follows bondlab's: hatchling, `license = "MIT"`, `license-files = ["LICENSE"]`, and the dependencies from Global Constraints.
  - Dev group: `pytest>=8.3`, `hypothesis>=6.115`, `mypy>=1.13`, `ruff>=0.8`, `scipy-stubs>=1.14`.
  - Group `walkthroughs`: `nbclient>=0.10`, `nbformat>=5.10`, `ipykernel>=6.29`, `matplotlib>=3.9`.
  - Ship `src/backtestlab/data/*.npz` in the wheel.
  - `CLAUDE.md` restates the Global Constraints as this repo's contract, pointing to `bondlab/CLAUDE.md` for the shared invariants.
- [ ] **Step 3: Failing tests.**
  - `test_universe_is_the_eight_tenors_in_order`: the labels equal the Global Constraints tuple.
  - `test_select_returns_maturity_order`: `select(["10 Yr", "2 Yr"]) == (3, 7)`.
  - `test_select_rejects_unknown_label`: `select(["4 Yr"])` raises with `"4 Yr"` and `"10 Yr"` in the message.
  - `test_select_rejects_empty_and_repeats`.
- [ ] **Step 4: Implement, then check.** Run `.venv/Scripts/python -m pytest`, `mypy` and `ruff check .`. All pass.
- [ ] **Step 5: Commit:** "Skeleton: licence, contract, universe".

### Task 2: One day's returns

**Files:** Create `src/backtestlab/market.py` (first half) and `tests/test_market_day.py`.

**Interfaces:**
- Consumes: `bondlab.data.treasury` (`TreasuryDay`, `treasury_curve`, `Tenor`), `bondlab.curves.interpolation.MonotoneConvex`, `FixedRateBond.us_treasury`, `treasury_bill`, `dirty_price_from_curve`, `curve_dv01` and `bond_curve_pricer`.
- Produces:
  - `DayReturns(frozen)` with fields `total: tuple[float, ...]`, `carry_roll: tuple[float, ...]`, `rates: tuple[float, ...]`, `funding: float` and `dv01: tuple[float, ...]`, all per universe column. A missing tenor is `nan`.
  - `day_returns(today: TreasuryDay, tomorrow: TreasuryDay) -> DayReturns`.

The algorithm is fixed here, because the tests alone don't pin it. For each universe tenor present on both days:
- The bond is `treasury_bill(issue_date=t, maturity_date=tenor.maturity_from(t))` if `tenor.is_bill`, else `us_treasury(issue_date=t, maturity_date=…, coupon_rate=yield_t)`.
- `P0 = dirty_price_from_curve(bond, curve_t, t)`.
- `P1 = dirty_price_from_curve(bond, curve_{t+1}, t+1)`.
- `P_roll = dirty_price_from_curve(bond, curve_same, t+1)`, where `curve_same` is built from `TreasuryDay(day=t+1, yields=today.yields)`. That's the unchanged curve, one day older.
- `total = P1/P0 − 1`, `carry_roll = P_roll/P0 − 1`, `rates = total − carry_roll`.
- `funding = y3m_t × (t+1 − t).days / 365`, matching bondlab's bill reading.
- `dv01 = curve_dv01(bond_curve_pricer(bond, t), curve_t) / P0`, the return per 1 bp. It is positive.

- [ ] **Step 1: Failing tests.** They use hand-built `TreasuryDay`s, with no files.
  - `test_unchanged_curve_has_no_rate_return`: tomorrow's yields equal today's, so every `rates` entry is exactly `0.0`.
  - `test_parts_add_up`: `total == carry_roll + rates` to 1e-15 on a random shift.
  - `test_parallel_rise_loses_about_dv01_per_bp`: a +1 bp shift on all tenors gives `rates[i] ≈ -dv01[i]` within 2% for every coupon tenor.
  - `test_par_bond_carries_its_coupon_over_a_weekend`: on a flat 5% curve from Friday to Monday, the 10 Yr `carry_roll ≈ 0.05 × 3/365` within 5e-6. On a flat curve, roll-down is zero.
  - `test_missing_tenor_is_nan_and_others_are_not`.
- [ ] **Step 2:** Run the tests and see them fail. **Step 3:** Implement. **Step 4:** Tests, mypy and ruff pass.
- [ ] **Step 5: Commit:** "One day's constant-maturity returns, split into carry and rates".

### Task 3: The returns matrix, storage and the build script

**Files:** Modify `market.py`. Create `src/backtestlab/storage.py`, `scripts/build_history.py`, `tests/test_market_history.py` and `tests/test_storage.py`.

**Interfaces:**
- Produces:
  - `MarketHistory(frozen)` with:
    - `days: tuple[date, ...]`
    - `yields: NDArray` (D×8, percent; `nan` where not published)
    - `total`, `carry_roll`, `rates` and `dv01`: NDArray (D×8), where row *d* is *r(d)*, and the last row is `nan` because tomorrow is unknown
    - `funding: NDArray (D,)`
    - `method: str`
  - `build_history(days: Sequence[TreasuryDay]) -> MarketHistory`
  - `extend_history(history: MarketHistory, newer: Sequence[TreasuryDay]) -> MarketHistory`: rebuilds the old last row and appends. It raises if `newer` overlaps or goes back in time.
  - `save_history(history, path: Path) -> None`, which writes `np.savez_compressed` with a `header` JSON string: `source`, `method`, `first`, `last`, `format: 1`.
  - `load_history(path: Path) -> MarketHistory`, which rejects an unknown `format`, naming it.
  - `bundled_history() -> MarketHistory` loads `backtestlab/data/history.npz` through `importlib.resources`.

- [ ] **Step 1: Failing tests.**
  - `test_last_row_is_unknown`.
  - `test_extend_equals_build`: `extend_history(build(days[:k]), days[k:])` equals `build(days)` exactly, for k in {2, 5}.
  - `test_extend_rejects_overlap`.
  - `test_round_trip`: save then load is equal, and the header is kept.
  - `test_one_missing_tenor_leaves_other_columns_finite` (Review Focus 2).
- [ ] **Step 2–4:** Fail, implement, pass. Use a 6-day synthetic history in `tests/conftest.py` as `small_market`.
- [ ] **Step 5: Build script.** `scripts/build_history.py [--from 1990] [--to YEAR] [--out PATH]`:
  - It downloads each year from the Treasury's yearly CSV URL. That's `treasuryUrl` in `site/data/src/treasury.ts`; copy the pattern.
  - It parses with `parse_treasury_csv` and calls `build_history`, printing a progress line per year.
  - It then calls `save_history`, writing source "U.S. Department of the Treasury, Daily Treasury Par Yield Curve Rates" and method "MonotoneConvex".
  - With an existing `--out`, it extends instead of rebuilding.
- [ ] **Step 6: Run the full build in the background** (about 90 minutes: two curves a day). Check the result:
  - first day 1990-01-02
  - last day equals the latest published day
  - no row except the last is all `nan`
  - the 10 Yr `total` mean is between −0.001 and 0.001
  - the file is under 5 MB
- [ ] **Step 7: Commit:** "Returns matrix, storage, build script and the history since 1990".

### Task 4: The language and the parser

**Files:** Create `formula/language.py`, `formula/tree.py`, `formula/parser.py`, `tests/test_parser.py` and `tests/property/test_parser_roundtrip.py`.

**Interfaces:**
- Produces:
  - `Field(name, description, example, unit)`.
  - `Operator(name, args: tuple[Literal["series", "window"], ...], kind: Literal["elementwise", "time", "cross"], description, example, words: str)`. `words` is a template such as `"the {0}-day average of {1}"`.
  - `FIELDS`, the spec's fields in order: `yield returns carry rolldown maturity y3m y2 y5 y10 level slope curvature`.
  - `OPERATORS`:
    - elementwise: `abs sign log min max if`
    - time: `delay delta ts_mean ts_std ts_zscore ts_rank ts_sum`
    - cross: `rank zscore demean`
  - Nodes: `Number(value: float, start: int, ordinal: int)`, `Ref(name, start)`, `Call(name, args, start)`, `Neg(operand, start)` and `BinOp(op: Literal["+", "-", "*", "/", "<", ">", "<=", ">=", "==", "!="], left, right, start)`.
  - `to_text(node) -> str`, with minimal parentheses.
  - `node_count(node) -> int`.
  - `numbers(node) -> tuple[Number, ...]`, in ordinal order, for stage 2's sensitivity check.
  - `FormulaError(ValueError)` with `.position: int`, `.message: str` and `.suggestion: str | None`. `str()` reads like ``unknown field `yeild` at 9; did you mean `yield`?``.
  - `parse(text: str) -> Node`.
- Grammar, lowest precedence first: comparison, then `+ -`, then `* /`, then unary `-`, then primary. A primary is a number, a name, a call, or a parenthesised expression.
- Window arguments must be integer literals from 1 to 2520.
- Suggestions use `difflib.get_close_matches(cutoff=0.6)` over names of the same kind.

- [ ] **Step 1: Failing tests.**
  - Precedence: `1 + 2 * 3` parses as `BinOp("+", 1, BinOp("*", 2, 3))`.
  - Ordinals: `delta(yield, 20) / ts_std(yield, 60)` gives numbers `[20, 60]`.
  - One error test for each kind, each checking its position:
    - unknown name, with a suggestion
    - wrong argument count
    - non-integer window `ts_mean(yield, 2.5)`
    - window 0 and window 2521
    - unclosed parenthesis
    - a stray token
    - empty text
    - over 500 characters
    - over 200 nodes
    - depth over 50: a `"(" * 10_000` text raises `FormulaError`, not `RecursionError` (Review Focus 3)
  - Property (hypothesis, random trees from `FIELDS` and `OPERATORS`): `parse(to_text(t)) == t`, ignoring `start`.
  - Property (hypothesis, random text up to 600 characters from the grammar's characters plus letters): `parse` either returns a tree or raises `FormulaError`, never anything else, and each call takes under 50 ms.
- [ ] **Step 2–4:** Fail, implement (recursive descent with an explicit depth counter), pass.
- [ ] **Step 5: Commit:** "Formula language: one list of fields and operators, and a parser that explains its errors".

### Task 5: Factor scores and trailing PCA

**Files:** Create `src/backtestlab/factors.py` and `tests/test_factors.py`.

**Interfaces:**
- Consumes: `bondlab.risk.factors.YieldHistory` and `curve_pca`.
- Produces:
  - `TrailingFactors(frozen)` with `loadings: NDArray (D×3×M)` and `scores: NDArray (D×3)`, both `nan` before the first fit.
  - `trailing_factors(market: MarketHistory, columns: tuple[int, ...], window: int = 250) -> TrailingFactors`.
- Refits happen on the first stored day of each month, using the `window` days ending on that day, inclusive. Days whose window has any `nan` in the selected columns are skipped, and the previous fit is kept.
- `scores[t, k] = loadings[t, k] · (yields_t − mean of the fitting window)`, in bp.
- When fewer than 3 columns are selected, `curvature` is `nan`, and `slope` is `nan` with only 1 column.

- [ ] **Step 1: Failing tests.**
  - `test_no_lookahead`: changing yields after day *t* leaves `loadings[:t+1]` and `scores[:t+1]` unchanged.
  - `test_loadings_constant_within_a_month`.
  - `test_level_of_a_parallel_world`: in a synthetic history where only parallel shifts happen, the level loading is proportional to all-ones within 1e-8.
- [ ] **Step 2–5:** Fail, implement, pass. Commit: "Trailing PCA factors, refitted monthly, with no lookahead".

### Task 6: Evaluating formulas

**Files:** Create `formula/evaluate.py` and `tests/test_evaluate.py`.

**Interfaces:**
- Consumes: `MarketHistory`, `TrailingFactors`, `parse`.
- Produces: `evaluate(tree: Node, market: MarketHistory, columns: tuple[int, ...]) -> NDArray (D×len(columns))`. Row *t* uses data up to day *t* only.
- Fields, per column:
  - `yield`: percent.
  - `returns`: *r(t−1)*, so `total` shifted down one row.
  - `carry`: `yield − y3m`.
  - `rolldown`: the yield minus the par yield one month shorter, interpolated linearly in maturity across that day's published tenors.
  - `maturity`: in years.
  - `y3m`, `y2`, `y5`, `y10`: broadcast to every column.
  - `level`, `slope`, `curvature`: from `trailing_factors` on the selected columns, broadcast.
- Time operators work down each column. Their output is `nan` until `window` days exist, and any `nan` input inside the window gives `nan`.
- `ts_rank` is the percentile in 0..1. `ts_zscore` uses the sample standard deviation (ddof=1).
- Cross operators work along each row over finite values:
  - `rank` gives 0..1 with average ranks for ties, and 0.5 if there's only one finite value.
  - `zscore` gives 0 when the standard deviation is 0.
- Division by zero and any non-finite result become `nan`.

- [ ] **Step 1: Failing tests.**
  - Hand-computed values on `small_market`:
    - `delta(yield, 1)` equals the yield differences
    - `ts_mean(yield, 2)`
    - `rank(maturity)` equals `[0, 1/7, …, 1]`
    - `if(yield > 5, 1, -1)`
  - `test_no_lookahead_property` (hypothesis, random trees): positions in rows ≤ *t* don't change when every input after *t* is replaced by random numbers.
  - `test_division_by_zero_is_nan_not_inf` (Review Focus 1).
  - `test_long_window_is_nan_early_then_finite` with `ts_mean(yield, 4)` on the 6-day market (Review Focus 4).
- [ ] **Step 2–5:** Fail, implement, pass. Commit: "Formula evaluation per maturity per day".

### Task 7: Hedging and sizing

**Files:** Create `hedge.py`, `sizing.py`, `tests/test_hedge.py` and `tests/test_sizing.py`.

**Interfaces:**
- Produces:
  - `HedgeMode = Literal["none", "parallel", "parallel_slope"]`.
  - `hedge(raw: NDArray, mode: HedgeMode, factors: TrailingFactors | None) -> NDArray`.
    - `nan` becomes 0 first.
    - `parallel` removes the mean of the row.
    - `parallel_slope` projects out the row's PC1 and PC2 loadings: `w − B(BᵀB)⁻¹Bᵀw`. A row is flat before the first fit.
    - It raises ``ValueError("hedge 'parallel' needs at least 2 maturities; 1 selected: 10 Yr")`` style errors (Review Focus 5).
  - `size(hedged: NDArray, book_dv01: float = 10_000.0) -> NDArray`. It scales each row so `Σ|w| = book_dv01`. A row with `Σ|w| < 1e-12` stays zero.
- The order is hedge, then size, so the gross is exactly $10k.

- [ ] **Step 1: Failing tests.**
  - `test_parallel_rows_sum_to_zero` (1e-10).
  - `test_parallel_slope_has_no_pc1_pc2_exposure` (1e-10).
  - `test_hedge_needs_enough_maturities`.
  - `test_size_gross_is_book`.
  - `test_flat_rows_stay_flat`.
- [ ] **Step 2–5:** Fail, implement, pass. Commit: "Hedging on trailing factors, then sizing to the book".

### Task 8: The backtest loop, metrics and "in words"

**Files:** Create `backtest.py`, `metrics.py`, `formula/words.py`, `tests/test_backtest.py`, `tests/test_metrics.py` and `tests/test_words.py`. Modify `__init__.py` to re-export the public names.

**Interfaces:**
- Produces:
  - `BacktestSettings(frozen)` with `formula: str`, `tenors: tuple[str, ...]`, `hedge: HedgeMode`, `cost_bp: float` (≥0), `delay: Literal[0, 1]` and `split: date`.
  - `BacktestResult(frozen)` with:
    - `days`
    - `positions: NDArray (D×M, $ per bp, the position held over r(d))`
    - `pnl`, `carry_roll`, `rates`, `funding` and `costs`: NDArray (D,) in $, where `pnl = carry_roll + rates − funding − costs`
    - `settings`
  - `run(market: MarketHistory, settings: BacktestSettings) -> BacktestResult`.
    - `held[d] = target[d − delay]`.
    - The P/L in each part for day *d* is `Σᵢ held[d,i] × part[d,i] / dv01[d,i]`.
    - `funding[d] = Σᵢ held[d,i] / dv01[d,i] × funding[d]`.
    - `costs[d] = cost_bp × Σᵢ |held[d,i] − held[d−1,i]|`.
    - The last day is `nan` and excluded downstream.
  - `Metrics(frozen)` with:
    - `annual_pnl`, `annual_vol`, `sharpe` (mean/sd × √252)
    - `max_drawdown` ($) and `max_drawdown_days`
    - `turnover` (annual Σ|Δheld| / book)
    - `avg_abs_dv01: tuple[float, ...]`
    - `pnl_by_year: tuple[tuple[int, float], ...]`
    - `parts: tuple[tuple[str, float], ...]` (the carry_roll, rates, funding and costs totals)
  - `metrics(result, start: date | None, end: date | None) -> Metrics`.
  - `SplitMetrics(in_sample, out_of_sample, full)` and `split_metrics(result) -> SplitMetrics`. In-sample is days before `settings.split`.
  - `in_words(tree: Node) -> str`, built from each operator's `words` template and each field's description.

- [ ] **Step 1: Failing tests.**
  - `test_delay_one_earns_the_day_after_next`: on `small_market`, with a formula that is 1 only on day 2, P/L appears only at row 3.
  - `test_delay_zero_earns_the_next_day` (row 2).
  - `test_parts_add_to_pnl` (1e-9).
  - `test_costs_only_when_positions_change`: a constant formula `1` costs only on its first day.
  - `test_sharpe_of_known_series`: a hand-made P/L of `[1, -1, 1, -1, …]` plus a mean of 0.1 has its Sharpe computed by hand.
  - `test_drawdown_of_known_series`.
  - `test_in_words_examples`: `-delta(yield, 20)` reads exactly "minus the change in the yield over the last 20 days". Two more hand-written sentences: one for `rank(carry + rolldown)` and one for `if(...)`.
  - **End to end on the bundled history:** the 10 Yr, `"1"`, none, cost 0, delay 1, split 2010-01-01 run has a positive full-period `carry_roll` total and a finite Sharpe. A long-only 10-year earned carry over 1990–today.
- [ ] **Step 2–5:** Fail, implement, pass. Commit: "Backtest loop, metrics, and formulas read back in words".

### Task 9: Walkthroughs and exercises 01–03

**Files:**
- Create `walkthroughs/01_data_and_returns.ipynb`, `02_formula_parser.ipynb`, `03_backtest_and_traps.ipynb`.
- Create `exercises/conftest.py`, `exercises/returns.py`, `parser.py`, `backtest.py` and their `test_*.py`.
- Create `tests/test_walkthroughs.py`.

**Interfaces:**
- Consumes: everything above.
- Exercises follow quant-core's pattern:
  - The tests an exercise reuses take an `impl` fixture, defined in `tests/conftest.py` as the real module. Convert `tests/test_market_day.py` and the `run` P/L tests in `tests/test_backtest.py` to use `impl`.
  - Move the parser tests that exercise 2's reduced grammar can pass into `tests/test_parser_core.py`, also using `impl`.
  - `exercises/conftest.py` overrides it with the learner's file.
  - Each `exercises/test_*.py` does `from tests.test_X import *` (`test_market_day`, `test_parser_core`, `test_backtest`).
  - The blanks are `day_returns` (exercise 1), a reduced `parse` covering numbers, names, `+ - * /` and parentheses (exercise 2), and `run`'s P/L indexing (exercise 3).
- Notebooks: maths first, then code, then checks, in plain language. 03 shows a lookahead bug on purpose (delay 0 and a full-history PCA hedge) next to the honest run, with the gap in Sharpe printed.

- [ ] **Step 1:** `test_walkthroughs.py`, marked `walkthroughs` and skipped when nbclient is missing, executes each notebook and fails on any cell error.
- [ ] **Step 2:** Write the notebooks and exercise blanks (`raise NotImplementedError("your turn: ...")`). Check that the exercise tests fail on the blanks and pass when pointed at the engine.
- [ ] **Step 3:** Update the README with:
  - what this is and the spec's "why", without job-search details
  - install, `pytest`, `mypy` and `ruff` commands
  - folder and module tables like quant-core's
  - the walkthrough and exercise table
  - "Licence: MIT."
- [ ] **Step 4:** Run the full suite, `mypy`, `ruff` and the walkthroughs. Everything passes.
- [ ] **Step 5: Commit:** "Walkthroughs 01–03 and exercises". Then stop. Report to the owner, and ask before creating the GitHub repo (if not done in Task 1) and before pushing.
