// Calls to the API's /backtest routes (Review Focus 1): asleep, slow, busy or timing out,
// the lab gets a sentence it can show, and a cancelled run rejects quietly.
import assert from "node:assert/strict";
import { test } from "node:test";

import { NETWORK_MESSAGE, checkFormula, loadLanguage, runLab } from "../src/lib/api.ts";

const BASE = "https://api.example.test";

/** A fetch that records its calls and answers with `respond(url, init)`. */
function fake(respond) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    return respond(url, init);
  };
  f.calls = calls;
  return f;
}
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

test("the network failure text is the one the lab shows", () => {
  assert.equal(NETWORK_MESSAGE, "The lab's server is waking up or unreachable. Try again in a few seconds.");
});

test("check POSTs {formula} to /backtest/check and returns the answer", async () => {
  const answer = { formula: "-delta(yield, 20)", words: "…", numbers: [20], lastDay: "2026-12-16" };
  const f = fake(() => json(200, answer));
  assert.deepEqual(await checkFormula(BASE, "-delta(yield,20)", undefined, f), answer);
  assert.equal(f.calls[0].url, `${BASE}/backtest/check`);
  assert.equal(f.calls[0].init.method, "POST");
  assert.equal(f.calls[0].init.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { formula: "-delta(yield,20)" });
});

test("a formula error is an answer, not a failure", async () => {
  const answer = { error: { message: "unknown word 'yeild'", position: 7, suggestion: "yield", name: "yeild" }, lastDay: "2026-12-16" };
  assert.deepEqual(await checkFormula(BASE, "-delta(yeild, 20)", undefined, fake(() => json(200, answer))), answer);
});

test("run POSTs the body as given to /backtest/run", async () => {
  const body = {
    formula: "-delta(yield, 60)",
    tenors: ["10 Yr"],
    hedge: "none",
    costBp: 0.5,
    delay: 1,
    split: "2010-01-01",
    attempts: { count: 2, sharpes: [0.4, null] },
  };
  const f = fake(() => json(200, { verdict: "x" }));
  assert.deepEqual(await runLab(BASE, body, undefined, f), { verdict: "x" });
  assert.equal(f.calls[0].url, `${BASE}/backtest/run`);
  assert.deepEqual(JSON.parse(f.calls[0].init.body), body);
});

test("language is a GET of /backtest/language", async () => {
  const f = fake(() => json(200, { words: [] }));
  assert.deepEqual(await loadLanguage(BASE, f), { words: [] });
  assert.equal(f.calls[0].url, `${BASE}/backtest/language`);
  assert.equal(f.calls[0].init.method, "GET");
  assert.equal(f.calls[0].init.body, undefined);
});

test("a 422 becomes an Error carrying the API's detail", async () => {
  const detail = "field 'costBp' must be from 0 to 10; received 99";
  const f = fake(() => json(422, { detail }));
  await assert.rejects(runLab(BASE, {}, undefined, f), (e) => e instanceof Error && e.message === detail && e.status === 422);
});

test("a 422 in FastAPI's list form is put in words", async () => {
  const f = fake(() => json(422, { detail: [{ loc: ["body"], msg: "Field required" }, { loc: ["body", "x"], msg: "Input should be a number" }] }));
  await assert.rejects(runLab(BASE, {}, undefined, f), { message: "Field required; Input should be a number" });
});

test("a 503 keeps the API's text and its Retry-After", async () => {
  for (const detail of ["another run is in progress; try again in a few seconds", "the run took longer than 40 s"]) {
    const f = fake(() => json(503, { detail }, { "retry-after": "5" }));
    await assert.rejects(runLab(BASE, {}, undefined, f), (e) => e.message === detail && e.status === 503 && e.retryAfter === 5);
  }
});

test("an HTML 502 page (the server asleep behind its proxy) reads as waking up", async () => {
  const page = "<!DOCTYPE html><html><body><h1>502 Bad Gateway</h1></body></html>";
  const f = fake(() => new Response(page, { status: 502, headers: { "content-type": "text/html" } }));
  await assert.rejects(runLab(BASE, {}, undefined, f), (e) => e.message === NETWORK_MESSAGE && e.status === 502 && !e.message.includes("<"));
});

test("413 and 404 without a readable detail still read as sentences", async () => {
  for (const status of [413, 404, 500]) {
    const f = fake(() => new Response("", { status }));
    await assert.rejects(runLab(BASE, {}, undefined, f), (e) => e.status === status && /^[A-Z].*\.$/.test(e.message), String(status));
  }
  const f = fake(() => json(413, { detail: "request body over 64,000 bytes" }));
  await assert.rejects(runLab(BASE, {}, undefined, f), { message: "request body over 64,000 bytes" });
});

test("a rejected fetch (no network, DNS, CORS) reads as waking up or unreachable", async () => {
  const f = fake(() => Promise.reject(new TypeError("fetch failed")));
  await assert.rejects(checkFormula(BASE, "1", undefined, f), (e) => e.message === NETWORK_MESSAGE && e.status === undefined);
});

test("a 200 that is not JSON is a failure in words", async () => {
  const f = fake(() => new Response("<html>hello</html>", { status: 200 }));
  await assert.rejects(runLab(BASE, {}, undefined, f), (e) => e instanceof Error && /^[A-Z].*\.$/.test(e.message) && !e.message.includes("<"));
});

test("an aborted signal rejects with an AbortError and no message", async () => {
  const controller = new AbortController();
  // A fetch that waits for the abort, as the real one does.
  const f = fake(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "AbortError")));
      }),
  );
  const pending = runLab(BASE, {}, controller.signal, f);
  controller.abort();
  await assert.rejects(pending, (e) => e.name === "AbortError" && e.message === "");
  assert.equal(f.calls[0].init.signal, controller.signal, "the signal reaches fetch");
});

test("a signal aborted before the call rejects with AbortError without fetching", async () => {
  const controller = new AbortController();
  controller.abort();
  const f = fake(() => json(200, {}));
  await assert.rejects(checkFormula(BASE, "1", controller.signal, f), (e) => e.name === "AbortError" && e.message === "");
  assert.equal(f.calls.length, 0);
});

test("an abort while the body is read also rejects quietly", async () => {
  const controller = new AbortController();
  const f = fake(() => {
    const body = new ReadableStream({ start() {} }); // never ends
    return new Response(body, { status: 200 });
  });
  const realFetchAbort = async (url, init) => {
    const response = await f(url, init);
    // As in browsers: aborting the signal errors the body being read.
    return {
      ok: true,
      status: 200,
      headers: response.headers,
      text: () =>
        new Promise((_r, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
      json: () =>
        new Promise((_r, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
    };
  };
  const pending = runLab(BASE, {}, controller.signal, realFetchAbort);
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(pending, (e) => e.name === "AbortError" && e.message === "");
});
