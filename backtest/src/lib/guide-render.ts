// The guide's body as HTML, built from the language snapshot. guide.astro inserts it; the
// tests read it. Every formula, name, number and link comes from the snapshot or from
// guide-text.ts, and every string is escaped here, in one place.
import { mistakes, tutorialText } from "../data/guide-text.ts";
import { money, signedMoney, signedNumber } from "./format.ts";
import { HEDGE_MIN_TENORS } from "./state.ts";
import { EXAMPLES, FIELDS, LIMITS, OPERATORS, TUTORIAL, WORKED, anchor, lookback, tryLink, type Example, type Field, type Operator, type TutorialStep } from "./language.ts";

/** The sections the page's "On this page" list names. */
export const GUIDE_SECTIONS = [
  { id: "from-formula-to-trade", title: "How a formula becomes a trade" },
  { id: "tutorial", title: "A short tutorial" },
  { id: "reference", title: "Reference" },
  { id: "mistakes", title: "Common mistakes" },
];

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const e = escapeHtml;
const code = (text: string) => `<code>${e(text)}</code>`;
const paragraphs = (texts: string[]) => texts.map((t) => `<p>${e(t)}</p>`).join("\n");
const hedgeWords = (hedge: string) => (hedge === "none" ? "no hedge" : hedge === "parallel" ? "parallel hedge" : "parallel-and-slope hedge");
const tryIt = (step: { formula: string; tenors: readonly string[]; hedge: string; delay?: number }) =>
  `<p><a class="try" href="${e(tryLink(step))}">Try it in the lab</a></p>`;

function settings(step: { tenors: readonly string[]; hedge: string; delay?: number }): string {
  const delay = step.delay === undefined ? "" : `, delay ${step.delay}`;
  return `<p class="where">${e(step.tenors.join(", "))}; ${e(hedgeWords(step.hedge))}${delay}.</p>`;
}

function worked(): string {
  const { day, formula, tenors, hedge, rows } = WORKED;
  const abs = (key: "sized" | "held") => rows.reduce((total, r) => total + Math.abs(r[key]), 0);
  const sum = (key: "sized" | "held") => rows.reduce((total, r) => total + r[key], 0);
  const body = rows
    .map((r) => `<tr><td>${e(r.tenor)}</td><td>${e(signedNumber(r.value, 2))}</td><td>${e(signedMoney(r.sized))}</td><td>${e(signedMoney(r.held))}</td></tr>`)
    .join("\n");
  return `
<p>Here is one day, followed all the way through. The formula is ${code(formula)}, on ${e(tenors.join(", "))}, with a ${e(hedgeWords(hedge))}, on ${e(day)}. The numbers come from the library, not from this page.</p>
<table>
<thead><tr><th>Maturity</th><th>Formula value</th><th>Unhedged position (scaled to the book)</th><th>Held position (hedged, scaled to the book)</th></tr></thead>
<tbody>
${body}
<tr><td>Sum of sizes, ignoring signs</td><td></td><td>${e(money(abs("sized")))}</td><td>${e(money(abs("held")))}</td></tr>
<tr><td>Sum</td><td></td><td>${e(signedMoney(sum("sized")))}</td><td>${e(signedMoney(sum("held")))}</td></tr>
</tbody>
</table>
<p class="where">Positions are DV01 in dollars per basis point: how many dollars the position gains or loses for a one basis point fall in that yield. Plus is long, minus is short.</p>
<ol>
<li><strong>The formula gives a value for each maturity.</strong> That is the second column. A positive value means long. A negative value means short.</li>
<li><strong>The hedge is applied to those values.</strong> It changes them so the book has no first-order exposure to what it hedges against. A hedge needs at least ${HEDGE_MIN_TENORS.parallel} maturities selected.</li>
<li><strong>The result is scaled to the book.</strong> The book has a total size of $10,000 of DV01 per basis point, ignoring signs. The hedged values are scaled so their sizes add up to that. This is the last column, and it is the position the lab holds. Added up with their signs, its sizes come to ${e(signedMoney(sum("held")))}.</li>
<li><strong>The third column is for comparison.</strong> It is what the same values would give with no hedge, scaled to the same total. The lab does not hold it in this run.</li>
<li><strong>The held position starts at the next close.</strong> It is set by ${e(day)}'s formula value and held from the next close, a delay of 1 day. It earns what the market does from then on, until the next day's formula replaces it. Each change of position costs the cost you set in the lab.</li>
</ol>`;
}

function stepHtml(step: TutorialStep): string {
  const text = tutorialText[step.id];
  return `
<h3 id="step-${e(step.id)}">${e(text.title)}</h3>
${paragraphs(text.text)}
<pre>${e(step.formula)}</pre>
${settings(step)}
${tryIt(step)}`;
}

function exampleHtml(example: Example): string {
  return `
<h3 id="example-${e(example.id)}">${e(example.title)}</h3>
<p>${e(example.bet)}</p>
<pre>${e(example.formula)}</pre>
${settings(example)}
${tryIt(example)}`;
}

function entryHtml(item: Field | Operator): string {
  const isOperator = "args" in item;
  const signature = isOperator ? `${item.name}(${item.args.join(", ")})` : item.name;
  const unit = isOperator ? `Kind: ${item.kind}.` : `Unit: ${item.unit}.`;
  return `
<h3 id="${e(anchor(item.name))}">${code(signature)}</h3>
<p>${e(item.description)}</p>
<p class="where">${e(unit)} Lookback: ${e(lookback(item.name))}. Example: ${code(item.example)}</p>`;
}

function reference(): string {
  return `
<p>Every name the formula language accepts is listed here, built from the same list the parser reads. A formula has at most ${e(String(LIMITS.characters))} characters and ${e(String(LIMITS.nodes))} nodes, and a window is a whole number from 1 to ${e(String(LIMITS.window))}.</p>
<h3 id="reference-fields">Fields</h3>
<p>A field has a value for every maturity on every day.</p>
${FIELDS.map(entryHtml).join("\n")}
<h3 id="reference-operators">Operators</h3>
<p>An operator takes series and, for the time operators, a window in days. Elementwise operators work on one value at a time. Time operators look back along each maturity's own history. Cross operators compare the maturities on the same day.</p>
${OPERATORS.map(entryHtml).join("\n")}`;
}

function mistakesHtml(): string {
  return mistakes
    .map((m) => `<div class="limit" id="${e(m.id)}"><h3>${e(m.title)}</h3>\n${paragraphs(m.text)}\n<p class="fix"><strong>What to do:</strong> ${e(m.fix)}</p></div>`)
    .join("\n");
}

/** The whole guide, section by section. */
export function renderGuide(): string {
  return `
<h2 id="from-formula-to-trade">How a formula becomes a trade</h2>
<p>You write one formula. The lab calculates it for every maturity you choose, on every day. The result is a position.</p>
${worked()}
<h2 id="tutorial">A short tutorial</h2>
<p>Each step builds on the one before. Press Try it to load a step into the lab, run it, and see what changes.</p>
${TUTORIAL.map(stepHtml).join("\n")}
<h3 id="examples">Four ideas to start from</h3>
<p>Each one is a bet in a single sentence. None of them is a recommendation: the lab will show you how much of the result could be luck.</p>
${EXAMPLES.map(exampleHtml).join("\n")}
<h2 id="reference">Reference</h2>
${reference()}
<h2 id="mistakes">Common mistakes</h2>
${mistakesHtml()}`;
}
