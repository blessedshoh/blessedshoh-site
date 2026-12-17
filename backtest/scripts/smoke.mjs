// Smoke run against a local API (never point it at production without the owner's OK).
//
//   pnpm --filter backtest smoke        (API env var, default http://127.0.0.1:8000)
//
// 1. The live `language` route must equal src/data/language.json once `lastDay` is dropped
//    (ruling R12; compared as parsed JSON, not text).
// 2. Every example and tutorial step runs through /backtest/run with empty attempts.
// 3. A bad formula gives a check error with a position.
// Runs are sequential: the API allows one at a time.
import { readFileSync } from 'node:fs';

const API = (process.env.API ?? 'http://127.0.0.1:8000').replace(/\/$/, '');
const failures = [];
const fail = (msg) => {
  failures.push(msg);
  console.log(`FAIL  ${msg}`);
};

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}

async function post(path, body) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(API + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 503 && attempt === 0) {
      const wait = Number(res.headers.get('retry-after')) || 5;
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    return { status: res.status, body: await res.json().catch(() => null) };
  }
}

async function main() {
  const res = await fetch(`${API}/backtest/language`);
  if (!res.ok) throw new Error(`GET /backtest/language answered ${res.status}`);
  const live = await res.json();
  const { lastDay, ...liveRest } = live;
  const snapshot = JSON.parse(
    readFileSync(new URL('../src/data/language.json', import.meta.url), 'utf8'),
  );
  if (deepEqual(liveRest, snapshot)) console.log(`ok    language snapshot matches (live lastDay ${lastDay})`);
  else fail('src/data/language.json differs from the live language route (run: pnpm --filter backtest language)');

  const jobs = [
    ...live.examples.map((e) => ({ ...e, delay: 1 })),
    ...live.tutorial,
  ];
  for (const j of jobs) {
    const t0 = performance.now();
    const r = await post('/backtest/run', {
      formula: j.formula,
      tenors: j.tenors,
      hedge: j.hedge,
      costBp: 0.5,
      delay: j.delay,
      split: '2010-01-01',
      attempts: { count: 0, sharpes: [] },
    });
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    const label = r.body?.verdict?.label;
    console.log(`${r.status === 200 && label ? 'ok  ' : 'FAIL'}  ${j.id.padEnd(12)} ${String(label ?? '-').padEnd(24)} ${secs}s`);
    if (r.status !== 200) fail(`${j.id}: status ${r.status} ${JSON.stringify(r.body?.error ?? r.body)}`);
    else if (!label) fail(`${j.id}: response has no verdict.label`);
  }

  const bad = await post('/backtest/check', { formula: 'delta(yield,' });
  const err = bad.body?.error;
  if (err && Number.isInteger(err.position) && err.message) {
    console.log(`ok    bad formula: position ${err.position}, "${err.message}"`);
  } else fail(`bad formula gave no check error with a position: ${JSON.stringify(bad.body)}`);
}

try {
  await main();
} catch (e) {
  fail(String(e?.message ?? e));
}
if (failures.length) {
  console.log(`\n${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nsmoke passed');
