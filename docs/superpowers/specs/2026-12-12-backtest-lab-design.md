# Backtest lab: design

A third lab for blessedshoh.dev. Visitors write a trading rule for US Treasuries as a short
formula, or pick an example, and the lab tests it on every trading day since 1990. Then it
tests whether the result could be luck. That second part is the point of the project.

## Why

- **A project the owner can defend in depth.** A backtest is easy to build and easy to fake.
  What earns respect is showing why most good-looking backtests are wrong, and having the
  tool catch it. The lab should let the owner explain every number on the screen.
- **Luck must not look like skill.** If a rule worked in 1 history out of 100, or was the
  best of 200 tries, the lab says so plainly. One lucky line is never shown as a result on
  its own.
- **Learning while building.** The owner is new to strategy research. Each idea gets a
  walkthrough notebook and an exercise, the way quant-core and bondlab already do.
- **Rates first, because the data is clean, free and already loaded.** The Treasury's daily
  par curve is public domain and already sits in the hub database since 1990. Stock data
  usually can't be republished.

## Goals

1. **Formulas, like WorldQuant BRAIN, for the Treasury curve.** A small, safe formula
   language evaluated per maturity per day, for example `-delta(yield, 20)` or
   `rank(carry + rolldown)`. Formulas cannot see the future: every operator looks back
   only.
2. **Example strategies** that load into the formula box: trend in the 10-year, carry and
   roll-down, 2s10s mean reversion, and a PCA butterfly.
3. **Exact, explainable P/L.** Positions are held in constant-maturity par bonds. Each
   day's return comes from pricing the bond on day *t* and repricing it on day *t+1*'s
   curve with bondlab, so carry and roll-down are in it, not approximated. Funding is at
   the 3-month bill rate.
4. **A hedge setting**, the rates version of BRAIN's neutralization:
   - none: an outright view on rates
   - parallel: DV01-neutral
   - parallel and slope: hedged against the first two curve factors
5. **The luck tests**, shown together on every run:
   - **Out-of-sample split:** tuned on 1990–2009, tested on 2010 to today. The boundary
     can be moved.
   - **Re-run history many times:** a block bootstrap of the daily P/L, 1,000 resampled
     histories, showing the range of Sharpe, return and drawdown, not one line.
   - **Random-strategy comparison:** 1,000 strategies with the same trading frequency and
     exposure but no information. The result is the share of them the rule beat.
   - **Counting attempts:** the lab remembers how many versions this visitor has run and
     reports the deflated Sharpe ratio for that many tries.
   - **Parameter sensitivity:** every number in the formula is varied (for example 20 to
     10..40), and the in-sample Sharpe across those values is shown. A plateau is robust;
     a spike is a fit.
6. **Honest costs:** a bid-ask cost in basis points on every change in position, with a
   slider.
7. **A plain verdict** in words, derived from the tests and shown with the numbers behind
   it. For example: "beat 71% of random strategies; after your 14 tries the deflated Sharpe
   is 0.3 (p = 0.38); fell from 0.9 to 0.2 out of sample, so this looks like luck."
8. **Walkthroughs and exercises** that teach each piece as it is built (see Stages).
   Separately, a **formula guide** on the site teaches visitors the language itself:
   a tutorial, a full reference, and help inside the lab (see The site).
9. **Methodology and "where this is wrong" pages**, like the other two labs.

## Non-goals (later, or never)

- Stocks, futures, FX or any data that can't be republished. The formula language is
  designed so another data set can plug in later, but only rates ship.
- Accounts, saved strategies on a server, leaderboards, or sharing links that store
  anything server-side. A strategy can be shared as a URL that holds only the formula and
  settings.
- Intraday data, order books, execution simulation beyond a flat bid-ask cost.
- Real CUSIPs, repo specials, futures and cheapest-to-deliver. Positions are
  constant-maturity par bonds.
- Optimisers that search for the best formula. The lab tests the visitor's ideas; it
  does not mine for them.

## Anti-goals (failure even if it works)

- **A headline number without its luck tests.** No screen shows a Sharpe or a P/L curve
  without the out-of-sample split and the random-strategy share next to it.
- **Lookahead anywhere.** A formula that peeks at the future, or a hedge built from
  factors fitted on the whole history, is a bug, however good the result looks.
- **Running visitors' code.** Formulas are parsed into a tree and evaluated by the
  library. Nothing is `eval`ed or `exec`ed, ever.
- **A black box.** Every number must be explainable on the methodology page and
  reproducible from the library in a notebook.
- **Overclaiming.** The verdict never says "profitable" or "works". It reports how
  unlikely the result is under luck, and stops there.

## Constraints

- **New library, public, MIT:** `backtestlab`, in its own repo next to bondlab. It
  follows bondlab's engineering contract (`bondlab/CLAUDE.md`) where it applies:
  - Runtime dependencies are `numpy`, `scipy` and `bondlab`, pinned to a release tag.
    Nothing else without the owner's sign-off.
  - `mypy --strict`, frozen dataclasses, no network access in the library.
  - Every public function's docstring states its formula and cites a source.
  - Tests never use the implementation's own output as the expected value. Expected
    values come from closed forms, hand-worked cases, or published examples (Bailey and
    López de Prado for the deflated Sharpe, Politis and Romano for the stationary
    bootstrap).
- **The API is the existing Fly app** (`api.blessedshoh.dev`, the quant-core repo's
  `api/`). A new router `backtest.py` wraps `backtestlab`'s service the way
  `fixed_income.py` wraps bondlab's: it checks size and shape, runs off the event loop,
  and maps named errors to 422. The API computes nothing itself.
- **Bounded compute on a shared, small machine:**
  - formulas up to 500 characters and 200 nodes, with a fixed operator list
  - at most 1,000 bootstrap and 1,000 random-strategy runs
  - a hard time limit per request
  - parameter sensitivity limited to the first 3 numbers in the formula, 9 values each
- **D1 free tier:** 5,000,000 row reads a day for the whole account. The history must
  never be read from D1 per run. It is served from the year-block cache the bonds site
  already uses (`bonds/src/lib/history-data.ts`), extended to cover all years.
- **Privacy:** no cookies, no identifiers, nothing sent to an outside tracker. The attempt
  counter lives in the visitor's browser (localStorage) and is sent with each run as a
  bare number. The methodology page says so.
- **Public repos:** no exports, generated SQL, the owner's email, or real firms or people
  in code, tests or docs.
- **The owner's explicit OK before each merge, push, deploy or remote migration.**
- **The frozen CFA site is untouched.**

## Approaches considered

1. **A new project: its own library and site (chosen).** `backtestlab` holds the formula
   language, the backtest loop and the luck tests, and uses bondlab for bond maths. It runs
   on the existing API, gets its own subdomain, homepage card and pages. Each library does
   one job, other data can plug in later without moving anything, and it is a third
   project in its own right. The cost is more setup: a new site and deploy.
2. **Inside bondlab, as a tab in the bond lab.** Quicker to start. Rejected: a formula
   language and overfitting tests aren't bond maths and would clutter a pricing library,
   and adding other markets later would mean moving it all out.
3. **Everything in the visitor's browser.** Rejected: it would mean rewriting bondlab's
   pricing in JavaScript, and thousands of resampled backtests are too heavy for a phone.

The owner chose 1.

## Design

### Data and the tradable instruments

- **Universe:** the eight maturities published every day since 1990: 3M, 6M, 1Y, 2Y, 3Y,
  5Y, 7Y and 10Y. 20Y and 30Y have gaps (20Y before 1993, 30Y from 2002 to 2006). They can
  be added with "no position where no data", but they are off by default.
- **Daily excess returns, computed once per data version:** for each maturity and day,
  the return of holding that day's par bond until the next business day, repriced on the
  next day's bootstrapped curve, minus funding at the 3-month rate. Each maturity's daily
  DV01 comes from the same bonds. Any strategy is then a weights matrix times this returns
  matrix, so the thousands of resampled and random runs are cheap.
- **Curve method:** monotone convex, the Treasury's own method and bondlab's default.
  Measured on bondlab v0.3.1, it takes about 300 ms per day, so the full history
  (about 9,200 curves) takes about 45 minutes. It can't be built per request or at API
  start-up (Fly's shared-cpu-1x, 512 MB, which suspends when idle and loses memory on
  every deploy).
- **Built ahead of time and stored (owner's call to check):**
  - A script in `backtestlab` builds the returns and DV01 matrix from the Treasury's
    yearly CSVs. That's a one-off run of about 45 minutes.
  - It writes a versioned file (about 1–2 MB) that is committed to the `backtestlab` repo
    and baked into the API image. This is derived public-domain market data, not a
    private export, so the public-repo rule doesn't forbid it. The file's header records
    its source, curve method and last day.
  - At start-up and on a run naming a newer day, the API tops up only the missing days.
    It fetches them from the site's year-block history cache and builds one curve per
    new day (about 0.3 s each). A few months behind is under 30 seconds, once.
  - Regenerating and committing the file now and then keeps start-up top-ups short.
  - No bondlab release, no move of the API's bondlab pin, no Fly volume and no bigger VM
    are needed.
- **Daily roll:** a constant-maturity position is, on paper, sold and rebought every day
  as the bond ages. The roll itself is **not** charged. Costs are charged only on changes
  in each maturity's DV01 position (see Costs). The limits page says a real book holds
  actual issues and rolls them now and then at a cost the lab leaves out.

### The formula language

- **Evaluated per maturity per day**, like a BRAIN alpha per stock per day. The result at
  day *t* is the desired position in that maturity, before sizing and hedging.
- **Data fields** (all known at the close of day *t*):
  - `yield`: that maturity's par yield
  - `returns`: its daily excess return
  - `carry`: its yield minus the funding rate
  - `rolldown`: the yield change from rolling down the curve over a month
  - `maturity`: in years
  - `y3m`, `y2`, `y5`, `y10`: named yields, the same on every maturity
  - `level`, `slope`, `curvature`: factor scores from trailing-window PCA (see Hedging)
- **Operators:**
  - arithmetic, comparison, `abs`, `sign`, `log`, `min`, `max`, `if(cond, a, b)`
  - time series: `delay`, `delta`, `ts_mean`, `ts_std`, `ts_zscore`, `ts_rank`, `ts_sum`
  - across maturities: `rank`, `zscore`, `demean`
- **Timing, by day index:**
  - Write *r(d)* for the return from the close of day *d* to the close of day *d+1*.
  - The `returns` field on day *t* is *r(t−1)*, which is known at the close of *t*.
  - The formula on day *t* sees only data up to and including day *t*. The Treasury
    publishes after the close, so the first close you can trade at is *t+1*.
  - **Delay 1 (the default):** the position from day *t*'s formula is put on at the close
    of *t+1* and earns *r(t+1)*.
  - **Delay 0** earns *r(t)*, meaning trading at a close whose yields weren't published
    yet. It's allowed only as a teaching switch and labelled as lookahead.
  - The no-lookahead test is written against exactly these indices.
- **Parsing:** a hand-written recursive-descent parser into an immutable tree, with
  errors that point at the character ("unknown field `yeild` at 9; did you mean `yield`?").
  No `eval`. Walkthrough 02 builds it.

### Sizing and hedging

- **Sizing:** each day, the formula's values are scaled so the book's total absolute DV01
  is $10,000 per basis point. A day with no valid values is flat.
- **Hedging:** the position vector, in DV01 terms, is projected to remove exposure to the
  chosen factors.
  - Parallel: the sum of DV01s is zero.
  - Parallel and slope: no exposure to the first two PCA factors.
  - The factors are fitted on a **trailing** window (250 days, refitted monthly), never on
    the whole history. A full-history fit is the classic hidden lookahead, and the
    methodology page shows the difference.
  - **Hedges trade only the maturities the visitor selected.** What you pick is what you
    trade. A parallel hedge needs at least 2 maturities, and parallel plus slope needs at
    least 3. The site disables a hedge the selection can't support, and says why.
  - The PCA is fitted on the selected maturities. Each example sets its own maturities
    and hedge; the 10-year trend is unhedged.
- **Costs:** the bid-ask cost in basis points times the absolute change in each
  maturity's DV01 position, summed over maturities, charged on the day of the change.

### The luck tests (library module `luck`, one function each, all on the daily P/L)

- **Out-of-sample:** every metric is reported for in-sample, out-of-sample and both.
- **Stationary bootstrap** (Politis and Romano 1994) of the daily P/L, with the mean block
  length chosen by the Politis and White rule. Reports 5th, 50th and 95th percentiles of
  Sharpe, annual return and max drawdown.
- **Random strategies:** the strategy's own position series, circularly shifted by random
  offsets of at least one year. This keeps the trading frequency and exposure and breaks
  the timing. The lab reports the share of 1,000 shifts the real strategy beat.
- **Deflated Sharpe ratio** (Bailey and López de Prado 2014). It uses the visitor's
  attempt count N, the variance of the Sharpes of their attempts (sent from the browser
  as a short list of numbers), and the skew and kurtosis of the P/L.
- **What counts as an attempt (owner's call to check):**
  - Every Run with a combination of formula, maturities, hedge, cost, delay and
    out-of-sample boundary that this browser hasn't run before counts as one attempt.
  - Re-running the same combination doesn't count. Loading an example doesn't count
    until it's run.
  - Sensitivity variants don't count, because they are shown in-sample only (below).
  - The Sharpe recorded for each attempt is the **in-sample** one, the figure you tune
    on. The deflated Sharpe is computed on the in-sample Sharpe.
  - "Clear my attempts" is allowed but labelled for what it is.
- **Random strategies** report the share beaten in sample and out of sample, side by side.
- **Parameter sensitivity:**
  - The parser marks each numeric literal. The first three are varied **one at a time**
    over 9 points from half to double, which is 27 runs, cheap because each is a matrix
    product.
  - Each is shown as a line of the **in-sample** Sharpe. Showing out-of-sample numbers
    across the grid would let a visitor tune on the test years.
- **Verdict:** fixed rules over these numbers, written on the methodology page. For
  example "looks like luck" if the deflated-Sharpe p-value is above 0.1, or it beat fewer
  than 90% of random strategies, or the out-of-sample Sharpe fell below a third of the
  in-sample one. The wording reports, never promises.

### Metrics

Annualised return, volatility, Sharpe, max drawdown and its length, turnover, average
DV01 by maturity, P/L by year, and P/L split into carry and roll-down versus yield changes.
The split comes from the same repricing, so it adds up exactly.

### The site (`backtest.blessedshoh.dev`, Astro on Workers like the other labs)

```
[ formula box: -delta(yield, 20)              ] [ Examples ▾ ]  [ Run ]
Maturities: 3M 6M 1Y [2Y] 3Y [5Y] 7Y [10Y]   Hedge: (none) (parallel) (parallel+slope)
Cost: 0.5bp ──●──   Delay: 1   Out-of-sample from: 2010
┌ Cumulative P/L ($ per $10k DV01), bootstrap 5–95% band shaded ─────────┐
│ in-sample ─────╱╲──╱ ┆ out-of-sample ──╲─╱──                         │
└────────────────────────────────────────────────────────────────────────┘
Verdict: looks like luck. Beat 71% of random strategies · deflated Sharpe 0.3
  after your 14 tries (p = 0.38) · Sharpe 0.9 in sample, 0.2 out of sample
[ Sensitivity: Sharpe as 20 → 10..40 ]  [ P/L by year ]  [ Carry vs rate moves ]
```

- **Formula guide page (`/guide`)**, so a visitor who has never written one can learn:
  - **How a formula becomes a trade.** The formula is worked out for every maturity every
    day. A positive value means long and negative means short. The size is scaled to the
    book, then the hedge is applied. One small worked example is followed through with
    real numbers.
  - **A short tutorial that builds up step by step.**
    - `1` (always long everything) and `-1`
    - `-delta(yield, 20)`, a trend
    - `ts_zscore(...)`, mean reversion
    - `rank(carry + rolldown)`, comparing maturities
    - adding a hedge
    - why delay matters

    Each step has a "Try it" button that loads it into the lab.
  - **A reference** for every field and operator: what it means, its arguments, a
    one-line example, and the lookback it needs. It is generated from the same list the
    parser uses, so the guide can never drift from the language.
  - **Common mistakes:** formulas that are almost always zero, windows longer than the
    data, and forgetting that a high yield means a low price.
- **Help inside the lab:**
  - suggestions as you type, for field and operator names
  - a short description when you hover over a name in the formula
  - each example annotated with what it bets on, in one sentence
  - error messages that point at the character and link to that entry in the guide
- **"In words" line:** under the formula box, the parsed formula read back in plain
  English, for example "short each maturity by how much its yield rose over the last 20
  days". It's produced from the parsed tree, so it always matches what will run.
- Methodology and limits pages, plus a homepage card in the hub.
- Shareable URL holding the formula and settings only.
- Analytics through the existing counted-by-the-site hits, as on the other labs.

### Stages (each merged separately, with the owner's OK)

1. **Library core:** the returns matrix, formula parser and evaluator, sizing, hedging,
   backtest loop and metrics.
   - The language's single source of truth: each field and operator has its name,
     arguments, lookback, a one-line description and an example. The parser, the site's
     reference and the autocomplete all read it.
   - The "in words" renderer from the parsed tree.
   - Walkthrough 01: the data and constant-maturity returns
   - Walkthrough 02: writing the formula parser
   - Walkthrough 03: a backtest and its traps, with a lookahead bug shown on purpose
   - an exercise with tests for each
2. **The luck tests and the verdict.**
   - Walkthrough 04: bootstrap and random strategies
   - Walkthrough 05: deflated Sharpe and parameter sensitivity
   - exercises
3. **API route, site, formula guide and in-lab help, methodology and limits pages,
   homepage card,** then a release tag of `backtestlab` and the API's pin to it.

### Testing

- **Parser:** a property test that every formula prints and parses back to the same tree,
  plus an error-message test for each failure kind. Fuzzing must never hang or blow the
  stack.
- **Guide:**
  - every tutorial step and every reference example parses and runs
  - every name the parser accepts has a reference entry, and every entry is a name the
    parser accepts
  - the "in words" line for each example matches a hand-written expected sentence
- **No-lookahead test:** changing any data after day *t* never changes positions up to
  day *t*. This is a property test over random formulas.
- **Returns:** a known parallel shift and an unchanged curve give hand-derived P/L, and
  carry plus roll-down plus rate moves add up to the total.
- **Hedging:** hedged books have zero factor exposure to 1e-10, using only the trailing
  window.
- **Luck tests:**
  - on pure noise, the deflated Sharpe rejects at the stated rate
  - a planted signal is detected
  - the bootstrap reproduces known moments
  - the deflated Sharpe matches the worked example in Bailey and López de Prado
- **Site:** unit tests in the style of `bonds/tests`, and a smoke run against a local API.

## Left to the builder

- Library module layout, names and the walkthrough and exercise wording, following
  bondlab's conventions.
- Exact formulas for the four example strategies, within their stated intent.
- How the API gets and refreshes history, within the D1 and payload constraints.
- Chart library choices and visual details, matching the bonds site's look.
- Exact verdict thresholds, provided they are stated on the methodology page and tested.
