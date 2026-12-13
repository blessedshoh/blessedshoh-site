# Backtest lab, stage 2 (luck tests and verdict) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the module `backtestlab.luck`, which tests whether a backtest's result could be luck. It runs the stationary bootstrap, random-strategy shifts, the deflated Sharpe ratio and parameter sensitivity, and gives a plain verdict. Stage 2 also adds walkthroughs 04–05 and an exercise for each.

**Architecture:** Every luck test works on the daily P/L and positions that stage 1's `run` and `pnl_parts` already produce. Nothing re-prices bonds; random strategies re-price shifted positions with `pnl_parts`, and sensitivity re-runs the formula with one number changed. One function per test lives in its own module under `src/backtestlab/luck/`, and `luck_report` runs them all for one set of settings. Stage 3's API calls only `luck_report`.

**Tech Stack:** Python ≥3.11, numpy, scipy (`scipy.stats` for the normal distribution and moments), the existing backtestlab stage 1, pytest, hypothesis, mypy --strict, ruff (ALL). The walkthroughs use the existing `walkthroughs` dependency group.

**Spec:** `site/docs/superpowers/specs/2026-12-12-backtest-lab-design.md`, sections "Goals" 5 and 7, "The luck tests", "Stages" 2 and "Testing: Luck tests".

## Global Constraints

- Repo `C:\Users\blessedshoh\code\blessedshoh\backtestlab`. Work on a new branch `stage-2` from `main` (e05270f). `CLAUDE.md` there is the engineering contract and binds every task.
- Runtime dependencies stay `numpy>=2.1`, `scipy>=1.14.1` and `bondlab` (v0.3.1 tag). Nothing else without the owner's sign-off.
- `mypy --strict` with no `# type: ignore`; frozen slotted dataclasses; `datetime.date`; actionable errors that name the values.
- Each public function's docstring states its formula and cites a source. The spec names the sources: Politis and Romano (1994) for the stationary bootstrap; Politis and White (2004), with the correction by Patton, Politis and White (2009), for its block length; Bailey and López de Prado (2014) for the deflated Sharpe.
- Tests take expected values from closed forms, hand-worked cases, published examples or properties, never from the implementation's own output.
- Randomness comes only from `numpy.random.default_rng(seed)`, with an explicit integer seed defaulting to 0. The same inputs and seed give bit-identical results.
- Compute limits (spec): at most 1,000 bootstrap paths and 1,000 random strategies. Sensitivity varies the first 3 numbers of the formula, 9 values each, one at a time.
- Annualisation uses 252 days a year (`metrics.TRADING_DAYS`). Sharpes passed in or out of `luck` are annualised unless a name says `daily`.
- Sensitivity and the deflated Sharpe use **in-sample** numbers only (spec). Random strategies report in-sample and out-of-sample shares side by side.
- The verdict never says "profitable" or "works". It reports how unlikely the result is under luck, and stops there.
- Public repo: no exports, generated SQL, the owner's email, or real firms or people.
- The owner's explicit OK before each merge or push.

## Decisions this plan makes (the spec leaves them to the builder)

1. **Live days.** A strategy's statistics start on its first *live* day: the first day with any non-zero held position. Earlier days are warm-up (for example ten years of `ts_mean(yield, 2520)`) and are dropped from `metrics` and every luck test. Flat days after that still count as zero-P/L days, because being flat is then the strategy's own choice. This changes stage 1's `metrics` (Task 1).
2. **The sensitivity grid** is geometric: the multipliers are 2^((k−4)/4) for k = 0..8, so it runs from half to double and includes the formula's own value at k = 4. A window literal is rounded half up and clipped to 1..2520. A literal of 0 can't be varied, and is reported as such.
3. **The bootstrap band** for the chart is sampled on the last live day of each month, not every day, which keeps memory small.
4. **The deflated Sharpe** is shown as two numbers: the *excess Sharpe* (the in-sample Sharpe minus the expected best of N tries, annualised) and *p = 1 − DSR*. That reads the spec's "deflated Sharpe 0.3 (p = 0.38)" literally. With fewer than 2 recorded Sharpes there is no variance across tries, so the benchmark is 0 and the report says it is not deflated.
5. **The verdict** has three labels and fixed thresholds, stated as module constants and on the methodology page in stage 3:
   - "no in-sample edge": the in-sample Sharpe is ≤ 0 or undefined.
   - "looks like luck": any one of these holds:
     - p > 0.10;
     - the strategy beat fewer than 90% of random strategies out of sample;
     - the out-of-sample Sharpe is below a third of the in-sample one.
   - "these tests don't point to luck": none of them holds.

## Review Focus

1. **A strategy with no live in-sample days** (`ts_mean(yield, 2520)` with the split in 1995): the in-sample Sharpe, the deflated Sharpe and the in-sample share come out undefined, and the verdict is "no in-sample edge", with no exception. Test in Task 6.
2. **Malformed attempt data from a browser**: a count of 0 or a negative count, a non-integer count, a non-finite Sharpe, more Sharpes than the count, or more than 1,000 of them. Each gives a `ValueError` that names the value. Test in Task 4.
3. **Literals that can't be varied cleanly**: a literal of 0, a window of 1 halved (rounds to 0, so it is clipped to 1), a window of 2,000 doubled (clipped to 2,520), and a formula with no numbers at all. The grid is still produced, with the clipping visible in the values and no `FormulaError`. Test in Task 5.
4. **A period too short to shift or bootstrap** (the split in 2026, or a strategy live for only six months): random shifts need at least 2 × 252 live days in the period, and the bootstrap needs at least 2. Otherwise the result is undefined, with a reason string, never an exception. Tests in Tasks 2 and 3.
5. **Constant or all-zero P/L** (a book that never trades, or one that trades but earns exactly 0): the block-length rule and the Sharpe statistics must not divide by zero. The block length is 1, and the Sharpe statistics are undefined (`nan`). Test in Task 2.

---

## File Structure

```
src/backtestlab/
  metrics.py                 + live_start, PnlStats, pnl_stats; metrics() uses live days
  formula/tree.py            + window_ordinals, replace_numbers
  luck/
    __init__.py              public re-exports of the luck module
    bootstrap.py             stationary_indices, optimal_block_length, bootstrap
    shifts.py                random_shifts
    deflated.py              Attempts, expected_max_sharpe, probabilistic_sharpe, deflated_sharpe
    sensitivity.py           sensitivity
    verdict.py               Verdict, verdict (thresholds as constants)
    report.py                LuckReport, luck_report
  __init__.py                + luck_report, LuckReport, Attempts
tests/
  test_metrics.py            + live-day tests
  test_tree_numbers.py       window_ordinals, replace_numbers
  test_bootstrap_core.py     stationary_indices tests (uses impl; shared with exercise 4)
  test_bootstrap.py          block length, bootstrap
  test_shifts.py
  test_deflated_core.py      expected_max_sharpe, probabilistic_sharpe (uses impl; shared with exercise 5)
  test_deflated.py           Attempts, deflated_sharpe, noise and planted-signal tests
  test_sensitivity.py
  test_verdict.py
  test_luck_report.py
walkthroughs/04_bootstrap_and_random_strategies.ipynb
walkthroughs/05_deflated_sharpe_and_sensitivity.ipynb
exercises/bootstrap.py  exercises/test_bootstrap.py
exercises/deflated.py   exercises/test_deflated.py
```

---

### Task 1: Live days and shared P/L statistics

**Files:** Modify `src/backtestlab/metrics.py` and `tests/test_metrics.py`.

**Interfaces:**
- Consumes: `BacktestResult` (stage 1).
- Produces:
  - `live_start(positions: NDArray) -> int | None`: the first row with any non-zero entry, or `None` if there is none.
  - `PnlStats(frozen)` with `annual_pnl: float`, `sharpe: float` and `max_drawdown: float`.
  - `pnl_stats(pnl: NDArray) -> PnlStats`: on a 1-D array of finite daily P/L, using stage 1's formulas (mean × 252; √252 · mean / sd with ddof=1, undefined when n < 2 or sd = 0; max drawdown of the cumulative sum from C₋₁ = 0). `metrics()` and every luck test use it, so a Sharpe is computed one way only.
  - `metrics()` keeps its signature. Its window becomes `max(start, day of live_start) <= day < end`.

- [ ] **Step 1: Failing tests.**
  - `test_live_start_skips_warm_up`: positions with rows 0–2 all zero and row 3 `[0, 5]` give 3; all zeros give `None`.
  - `test_metrics_ignore_warm_up`: a hand-built `BacktestResult` with P/L `[0, 0, 0, 1, -1, 2, nan]` and positions zero on rows 0–2. The Sharpe equals √252 · mean([1, −1, 2]) / sd([1, −1, 2], ddof=1), computed in the test.
  - `test_flat_days_after_going_live_count`: the same, but row 4 has zero positions and P/L 0. The test includes that 0 in the hand computation.
  - `test_pnl_stats_constant_series_has_no_sharpe`: `[1, 1, 1]` gives `sharpe` `nan`, `annual_pnl` 252, and drawdown 0.
  - `test_never_live_metrics_are_undefined`: all-zero positions give `sharpe` `nan` and `annual_pnl` `nan`.
- [ ] **Step 2: Run** `.venv/Scripts/python -m pytest tests/test_metrics.py -q`. **Expected:** the new tests fail.
- [ ] **Step 3: Implement.** Refactor `metrics()` onto `pnl_stats`; the existing metrics tests must pass unchanged. Say in the docstring that warm-up days are excluded and why.
- [ ] **Step 4: Run** the full default suite, `mypy` and `ruff check .`. **Expected:** all pass. The end-to-end test still has a finite Sharpe.
- [ ] **Step 5: Commit:** "Statistics start on the first live day; one P/L statistics function".

### Task 2: The stationary bootstrap

**Files:** Create `src/backtestlab/luck/__init__.py`, `luck/bootstrap.py`, `tests/test_bootstrap_core.py` and `tests/test_bootstrap.py`. Add `"test_bootstrap_core": luck.bootstrap` to `ENGINE` in `tests/conftest.py`.

**Interfaces:**
- Consumes: `pnl_stats` (Task 1).
- Produces:
  - `stationary_indices(n: int, mean_block: float, n_paths: int, rng: np.random.Generator) -> NDArray[np.int64]` of shape `n_paths × n`. Each path starts at a uniform index. Each next index is the previous + 1 (mod n) with probability 1 − 1/`mean_block`, or a fresh uniform index otherwise (Politis and Romano 1994).
  - `optimal_block_length(x: NDArray) -> float`: the stationary-bootstrap rule of Politis and White (2004), as corrected by Patton, Politis and White (2009). The algorithm is below.
  - `Percentiles(frozen)` with `p5`, `p50` and `p95` (floats).
  - `BootstrapResult(frozen)` with:
    - `n_paths: int`, `mean_block: float`;
    - `sharpe`, `annual_pnl` and `max_drawdown`, each a `Percentiles`;
    - `band_days: tuple[date, ...]` and `band: NDArray` (`len(band_days) × 3`: the 5th, 50th and 95th percentiles of cumulative P/L on those days);
    - `reason: str` (empty when defined).
  - `bootstrap(pnl: NDArray, days: tuple[date, ...], n_paths: int = 1000, seed: int = 0, mean_block: float | None = None) -> BootstrapResult`. Here `pnl` is the finite live P/L of one period and `days` are its dates. With fewer than 2 days, every number is `nan` and `reason` says why.

**Algorithm for `optimal_block_length`** (n = len(x), R̂(k) the sample autocovariance and ρ̂(k) the autocorrelation):
- K = max(5, ⌈√(log₁₀ n)⌉) and c = 2.
- m̂ is the smallest m ≥ 1 such that |ρ̂(m + j)| < c·√(log₁₀ n / n) for every j = 1..K.
- M = min(2m̂, ⌊n/2⌋).
- The flat-top window is λ(t) = 1 for |t| ≤ ½, 2(1 − |t|) for ½ < |t| ≤ 1, and 0 beyond.
- Ĝ = Σ_{|k|≤M} λ(k/M)·|k|·R̂(k), ĝ = Σ_{|k|≤M} λ(k/M)·R̂(k), and D̂ = 2ĝ².
- b = (2Ĝ²/D̂)^{1/3}·n^{1/3}, clipped to [1, min(3√n, n/3)].
- A series with zero variance gives 1.

Paths are processed in chunks of 100, so peak memory stays near 100 × n floats.

- [ ] **Step 1: Failing tests.**
  - In `test_bootstrap_core.py`, using `impl`:
    - `test_indices_in_range_and_shape`.
    - `test_mean_block_one_is_iid`: with `mean_block=1`, consecutive indices are independent. Over 20,000 draws, the share of steps that equal the previous index + 1 is about 1/n (within 4 standard errors).
    - `test_block_continuation_rate`: with `mean_block=10`, the share of steps that continue (index = previous + 1 mod n) is 0.9 + 0.1/n, within 4 standard errors, over 200 paths of n = 500.
    - `test_wraps_around`: some continuation step goes from n − 1 to 0.
  - `test_block_length_ar1_matches_theory`: an AR(1) with φ = 0.5, n = 20,000 and seed 0. Theory: G = 2φ/((1−φ)²(1−φ²)), g = 1/(1−φ)², D = 2g², so b = (2G²/D)^{1/3}·n^{1/3} ≈ 32.9. The estimate must be within 30% of that.
  - `test_block_length_white_noise_is_small` (below 3).
  - `test_block_length_constant_is_one`.
  - `test_bootstrap_mean_is_unbiased`: over 2,000 paths, the average of the resampled annual P/L is within 4 Monte Carlo standard errors of 252 × the sample mean.
  - `test_iid_bootstrap_variance_of_mean`: with `mean_block=1`, the variance of the path means is within 10% of s²(n−1)/n²; s² is the ddof=1 sample variance, so this is the population variance over n.
  - `test_same_seed_same_result` (bit-identical) and `test_band_is_on_month_ends` (each band day is the last live day of its month).
  - `test_too_short_is_undefined_not_an_error` (n = 1; Review Focus 4).
  - `test_zero_pnl_has_undefined_sharpe` (Review Focus 5).
- [ ] **Step 2: Run** `.venv/Scripts/python -m pytest tests/test_bootstrap_core.py tests/test_bootstrap.py -q`. **Expected:** fail.
- [ ] **Step 3: Implement** in `luck/bootstrap.py`. Each docstring cites Politis and Romano (1994), *JASA* 89(428), 1303–1313; Politis and White (2004), *Econometric Reviews* 23(1), 53–70; and Patton, Politis and White (2009), *Econometric Reviews* 28(4), 372–375.
- [ ] **Step 4: Run** the step 2 tests, `mypy` and `ruff`. **Expected:** pass.
- [ ] **Step 5: Commit:** "Stationary bootstrap with the Politis-White block length".

### Task 3: Random strategies by circular shift

**Files:** Create `src/backtestlab/luck/shifts.py` and `tests/test_shifts.py`.

**Interfaces:**
- Consumes: `pnl_parts` and `BacktestResult` (stage 1); `live_start` and `pnl_stats` (Task 1).
- Produces:
  - `ShiftResult(frozen)` with:
    - `n_shifts: int`;
    - `share_in_sample: float` and `share_out_of_sample: float`;
    - `sharpes_in_sample: NDArray` and `sharpes_out_of_sample: NDArray` (one per shift);
    - `reason: str`.
  - `random_shifts(result: BacktestResult, market: MarketHistory, n_shifts: int = 1000, seed: int = 0, min_offset: int = 252) -> ShiftResult`.
- Method:
  - The live segment is `positions[live_start : D−1]`; it ends before the `nan` last day.
  - Each shift rolls that segment circularly by an offset drawn uniformly from `[min_offset, L − min_offset]`, where L is the segment's length.
  - It puts the shifted segment back in place (warm-up rows stay zero) and re-prices with `pnl_parts(…, cost_bp)`.
  - It then takes each period's Sharpe on the same days as the real strategy.
  - share = (number of shifts with a lower Sharpe + ½ × the number equal) / (number of defined shifts). Shifts with an undefined Sharpe are left out.
  - A period with fewer than 2 × `min_offset` live days, or a real Sharpe that is undefined, gives share `nan` with a reason.

- [ ] **Step 1: Failing tests.** All of them run on the bundled history, because shifts need years of live days. Each uses 100 shifts.
  - `test_constant_positions_tie_every_shift`: the formula `"1"` on the 10 Yr, no hedge, cost 0. Every shifted segment equals the original, so both shares are exactly 0.5.
  - `test_offsets_respect_the_minimum`: a property over seeds. Every offset lies in `[min_offset, L − min_offset]`. This needs the offsets exposed through a private helper the test may import.
  - `test_planted_timing_beats_shifts`: on the 10 Yr, hand-build a `BacktestResult` through `pnl_parts`, with held[d] = $10,000 × sign(`market.rates[d]`). That is perfect foresight: the position knows the very return it is held over. Its in-sample share is above 0.99.
  - `test_short_period_is_undefined`: with the split one month before the end, the out-of-sample share is `nan`, with a reason (Review Focus 4).
  - `test_costs_follow_shifted_positions`: with cost 0.5, a shifted strategy's costs equal `cost_bp × Σ|Δheld|` of its own shifted positions, computed in the test.
- [ ] **Step 2–4:** fail, implement, pass; `mypy` and `ruff` clean. The docstring cites the circular-shift test as a permutation test on time order (Good, *Permutation, Parametric and Bootstrap Tests of Hypotheses*, 3rd ed., ch. 3) and states the tie rule.
- [ ] **Step 5: Commit:** "Random strategies: the strategy's own positions, circularly shifted".

### Task 4: The deflated Sharpe ratio

**Files:** Create `src/backtestlab/luck/deflated.py`, `tests/test_deflated_core.py` and `tests/test_deflated.py`. Add `"test_deflated_core": luck.deflated` to `ENGINE`.

**Interfaces:**
- Produces:
  - `Attempts(frozen)` with `count: int` (the earlier distinct runs) and `sharpes: tuple[float, ...]` (their annualised in-sample Sharpes, most recent last; possibly fewer than `count`).
    - `__post_init__` rejects each of the following with a message naming the value:
      - a non-int or bool `count`;
      - `count < 0`;
      - a non-finite Sharpe;
      - `len(sharpes) > count`;
      - `len(sharpes) > 1000`.
  - `expected_max_sharpe(trials: int, variance: float) -> float` (daily units): SR₀ = √V·((1−γ)Φ⁻¹(1 − 1/N) + γΦ⁻¹(1 − 1/(N·e))), with γ the Euler–Mascheroni constant. It is 0 when N = 1 or V = 0.
  - `probabilistic_sharpe(sharpe: float, benchmark: float, n: int, skew: float, kurtosis: float) -> float` (daily units, `kurtosis` non-excess): Φ((SR − SR*)·√(n−1) / √(1 − γ₃·SR + (γ₄−1)/4·SR²)).
  - `DeflatedSharpe(frozen)` with:
    - `trials: int`, `sharpe: float` (in-sample, annualised) and `benchmark: float` (SR₀, annualised);
    - `excess_sharpe: float` (= `sharpe − benchmark`), `probability: float` (DSR) and `p_value: float` (1 − DSR);
    - `deflated: bool` (False when fewer than 2 Sharpes were available) and `reason: str`.
  - `deflated_sharpe(pnl: NDArray, attempts: Attempts) -> DeflatedSharpe`:
    - `pnl` is the finite live in-sample P/L.
    - N = `attempts.count + 1`. V is the ddof=1 variance of `attempts.sharpes + (this run's Sharpe,)`, converted to daily units (÷ 252).
    - The skew and non-excess kurtosis are `scipy.stats.skew(pnl)` and `scipy.stats.kurtosis(pnl, fisher=False)`.
    - If the in-sample Sharpe is undefined, every field is `nan`, with a reason.

- [ ] **Step 1: Failing tests.**
  - In `test_deflated_core.py`, using `impl`:
    - `test_paper_example`: Bailey and López de Prado (2014), section 4. Annual SR = 2.5, T = 1,250, N = 100, annual V = 0.5, skew −3, kurtosis 10, 250 days a year. The expected SR₀ is about 0.1132 daily and the DSR about 0.9004.
      - Compute both with 250 days in the test, not 252.
      - Use `abs=1e-3` for the DSR.
      - Check both numbers against the published paper and cite the page in the docstring. If they differ, use the paper's, and say so in the task report.
    - `test_one_trial_has_zero_benchmark`.
    - `test_normal_returns_psr_closed_form`: with skew 0 and kurtosis 3, PSR = Φ((SR−SR*)·√(n−1)/√(1 + SR²/2)), computed in the test.
  - In `test_deflated.py`:
    - `test_attempts_validation`: one case for each rejection (Review Focus 2).
    - `test_fewer_than_two_sharpes_is_not_deflated`: with `Attempts(0, ())`, `deflated` is False and `benchmark` is 0.
    - `test_noise_rejects_at_the_stated_rate`: 1,000 experiments with seed 0. Each takes N = 10 i.i.d. N(0, 1) daily series of T = 1,000. Pick the one with the best Sharpe, compute its DSR with V from those 10, and reject when DSR > 0.95. The rejection rate must lie in [0.02, 0.09]. If it falls outside, report the measured rate; don't widen the bounds.
    - `test_planted_signal_is_detected`: 20 years of i.i.d. daily P/L with an annual Sharpe of 2, and 10 attempts with Sharpes N(0, 0.5²). The DSR is above 0.99.
- [ ] **Step 2–4:** fail, implement, pass; `mypy` and `ruff` clean. Cite Bailey and López de Prado (2014), *Journal of Portfolio Management* 40(5), 94–107, and Bailey and López de Prado (2012), *Journal of Risk* 15(2), 3–44, for the PSR.
- [ ] **Step 5: Commit:** "Deflated Sharpe ratio for the visitor's number of tries".

### Task 5: Parameter sensitivity

**Files:** Modify `src/backtestlab/formula/tree.py` (and `formula/__init__.py` exports). Create `tests/test_tree_numbers.py`, `src/backtestlab/luck/sensitivity.py` and `tests/test_sensitivity.py`.

**Interfaces:**
- Consumes: `parse`, `to_text`, `numbers`, `Number.ordinal`, `OPERATORS` (argument kinds), `run` and `split_metrics` (stage 1).
- Produces:
  - `window_ordinals(tree: Node) -> frozenset[int]`: the ordinals of the `Number` nodes that sit directly in a `"window"` argument slot.
  - `replace_numbers(tree: Node, values: Mapping[int, float]) -> Node`: a new tree with those ordinals' values replaced; everything else is unchanged.
  - `SensitivityLine(frozen)` with:
    - `ordinal: int`, `base: float`, `is_window: bool`;
    - `values: tuple[float, ...]` (9) and `sharpes: tuple[float, ...]` (9, in-sample);
    - `reason: str` ("0 can't be varied by a multiple" when base is 0).
  - `Sensitivity(frozen)` with `lines: tuple[SensitivityLine, ...]` (at most 3).
  - `sensitivity(market: MarketHistory, settings: BacktestSettings) -> Sensitivity`.
- Method:
  - Take the first 3 numbers by ordinal.
  - For multiplier 2^((k−4)/4), k = 0..8, the value is `base × multiplier`. A window value is `floor(x + 0.5)`, clipped to [1, 2520].
  - Rebuild the formula text with `to_text(replace_numbers(...))` and call `parse` on it again, so every variant goes through the parser's checks.
  - Run it with the same settings, and keep the in-sample Sharpe. A variant raising `FormulaError` gives `nan` at that point.
  - The k = 4 point equals the original run's in-sample Sharpe.

- [ ] **Step 1: Failing tests.**
  - `test_window_ordinals`:
    - for `ts_mean(yield, 20) > 5`, the result is {0};
    - for `delta(yield, 5) * 2`, it is {0};
    - for `if(yield > 3, 1, -1)`, it is ∅.
  - `test_replace_numbers_round_trips`: replace and print, and the text matches a hand-written string.
  - `test_window_grid_by_hand`: for `-delta(yield, 20)`, ordinal 0 gives `(10, 12, 14, 17, 20, 24, 28, 34, 40)`, worked out in the test.
  - `test_constant_grid_is_exact`: for `yield > 5`, ordinal 0 gives `5 × 2^((k−4)/4)`.
  - `test_middle_point_is_the_run`: the k = 4 Sharpe equals `split_metrics(run(...)).in_sample.sharpe` exactly.
  - Edge cases (Review Focus 3):
    - `test_zero_literal_reported`;
    - `test_window_clipped_to_limits`, for `ts_mean(yield, 1)` and `ts_mean(yield, 2000)`;
    - `test_no_numbers_no_lines`, for the formula `yield`;
    - `test_only_first_three_numbers`, for a formula with 4 literals.
  - `test_uses_in_sample_only`: changing data after the split doesn't change any Sharpe in the grid.
- [ ] **Step 2–4:** fail, implement, pass; `mypy` and `ruff` clean. The docstring cites the spec's rule (vary one at a time, a plateau is robust and a spike is a fit) and Bailey, Borwein, López de Prado and Zhu (2014), *Notices of the AMS* 61(5), 458–471, on backtest overfitting.
- [ ] **Step 5: Commit:** "Parameter sensitivity: each of the first three numbers, half to double".

### Task 6: The verdict and the report

**Files:** Create `src/backtestlab/luck/verdict.py`, `luck/report.py`, `tests/test_verdict.py` and `tests/test_luck_report.py`. Modify `luck/__init__.py` and `src/backtestlab/__init__.py` (export `Attempts`, `LuckReport`, `luck_report`), plus `tests/test_public_api.py`.

**Interfaces:**
- Consumes: everything from Tasks 1–5.
- Produces:
  - Constants: `P_VALUE_MAX = 0.10`, `RANDOM_SHARE_MIN = 0.90` and `OUT_OF_SAMPLE_RATIO_MIN = 1/3`.
  - `Verdict(frozen)` with `label: Literal["no in-sample edge", "looks like luck", "these tests don't point to luck"]`, `reasons: tuple[str, ...]` (one per failed check, with its numbers) and `sentence: str`.
  - `verdict(in_sample_sharpe: float, out_of_sample_sharpe: float, share_out_of_sample: float, deflated: DeflatedSharpe) -> Verdict`.
    - An undefined input is a failed check, with a reason saying so. The exception is an undefined in-sample Sharpe, which gives "no in-sample edge".
    - The sentence follows the spec's example: "beat 71% of random strategies; after your 14 tries the deflated Sharpe is 0.30 (p = 0.38); fell from 0.90 to 0.20 out of sample, so this looks like luck."
  - `LuckReport(frozen)` with:
    - `result: BacktestResult` and `metrics: SplitMetrics`;
    - `bootstrap: tuple[BootstrapResult, BootstrapResult, BootstrapResult]` (in-sample, out-of-sample, full);
    - `random: ShiftResult`, `deflated: DeflatedSharpe` and `sensitivity: Sensitivity`;
    - `verdict: Verdict` and `seed: int`.
  - `luck_report(market: MarketHistory, settings: BacktestSettings, attempts: Attempts, n_bootstrap: int = 1000, n_random: int = 1000, seed: int = 0) -> LuckReport`.
    - It rejects `n_bootstrap` and `n_random` outside 1..1000, and anything that isn't an int, or is a bool, naming the value.
    - Bootstrap and shifts get seeds derived from `seed` by `numpy.random.SeedSequence(seed).spawn`, so they never share a stream.

- [ ] **Step 1: Failing tests.**
  - `test_verdict_labels`, built by hand:
    - all checks pass gives "these tests don't point to luck";
    - each single failure gives "looks like luck", with that reason;
    - an in-sample Sharpe ≤ 0 gives "no in-sample edge".
  - `test_verdict_never_overclaims`: no label, reason or sentence, over a grid of inputs, contains "profit", "works", "proven" or "guarantee".
  - `test_sentence_matches_spec_example`: the inputs from the spec's example give that sentence.
  - `test_report_on_bundled_history`: `-delta(yield, 20)` on 2/5/10 Yr, parallel, 0.5 bp, split 2010-01-01, `Attempts(3, (0.4, -0.1, 0.2))`, 200 paths and 200 shifts.
    - Every field is filled and the three bootstrap periods are defined.
    - The deflated count is 4.
    - The report is bit-identical when run twice with the same seed.
  - `test_never_live_in_sample` (Review Focus 1): `ts_mean(yield, 2520)` with the split at 1995-01-01 gives the label "no in-sample edge", with no exception.
  - `test_limits`: 0, 1001, 2.0 and `True` for each count raise `ValueError`.
- [ ] **Step 2–4:** fail, implement, pass. Then the full default suite, `mypy` and `ruff`. Record in the task report how long `luck_report` takes, with defaults (1,000 and 1,000), on the bundled history for the example above; stage 3 sets the time limit from it. No wall-clock assertion goes in the suite.
- [ ] **Step 5: Commit:** "The verdict and luck_report".

### Task 7: Walkthroughs 04–05 and exercises 4–5

**Files:**
- Create `walkthroughs/04_bootstrap_and_random_strategies.ipynb` and `walkthroughs/05_deflated_sharpe_and_sensitivity.ipynb`.
- Create `exercises/bootstrap.py`, `exercises/test_bootstrap.py`, `exercises/deflated.py` and `exercises/test_deflated.py`.
- Modify `exercises/conftest.py` (`YOURS` gains `test_bootstrap_core` and `test_deflated_core`), `tests/test_walkthroughs.py` (the new notebooks) and `README.md` (the walkthrough and exercise table, and the luck module in the module table).

**Interfaces:**
- Consumes: everything above.
- Exercises follow stage 1's pattern.
  - `exercises/test_bootstrap.py` does `from tests.test_bootstrap_core import *`. Its blank is `stationary_indices`.
  - `exercises/test_deflated.py` does `from tests.test_deflated_core import *`. Its blanks are `expected_max_sharpe` and `probabilistic_sharpe`.
  - Each blank raises `NotImplementedError("your turn: ...")`, and its docstring alone is enough to solve it.
- Notebooks: maths first, then code, then checks, in plain language. No data-derived numbers in the prose; print them from the data. Outputs cleared.
  - **04:**
    - why one backtest line is one draw from many possible histories;
    - why resampling single days understates the spread for a strategy whose P/L is autocorrelated, shown with a trend formula: i.i.d. bootstrap against the stationary bootstrap;
    - the block-length rule;
    - the random-shift test on a real formula, with the in-sample and out-of-sample shares;
    - the bootstrap band drawn on the cumulative P/L.
  - **05:**
    - the best-of-N trap, shown with N pure-noise P/L series: the best one's Sharpe, its naive p-value, then its deflated Sharpe;
    - how skew and kurtosis enter;
    - sensitivity of a real formula shown as a line, with a plateau and a spike explained;
    - the verdict rules, run on two contrasting formulas.

- [ ] **Step 1:** Add the two notebooks to `tests/test_walkthroughs.py` (marked `walkthroughs`, as before).
- [ ] **Step 2:** Write the notebooks and the exercise blanks. Show that each exercise's tests:
  - fail on the blank;
  - pass when pointed at the engine;
  - pass on a scratch solution written outside the repo from the docstring alone.
- [ ] **Step 3:** Update the README.
- [ ] **Step 4:** Run the full suite, `pytest -m walkthroughs` (all five notebooks on the bundled history), `mypy` and `ruff`. **Expected:** everything passes.
- [ ] **Step 5: Commit:** "Walkthroughs 04–05 and exercises 4–5". Then stop and report to the owner. Merging into main and pushing each need their OK.
