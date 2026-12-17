// Calls to the API's /backtest routes. Every number comes back from backtestlab; the site
// never evaluates a formula itself. Whatever goes wrong, the caller gets an Error whose
// message is a sentence it can show, except a cancelled call, which rejects with a quiet
// AbortError (a newer Run replaced it; there is nothing to tell the visitor).

export const NETWORK_MESSAGE = "The lab's server is waking up or unreachable. Try again in a few seconds.";
const UNREADABLE_MESSAGE = "The lab's server sent an answer the lab could not read. Try again in a few seconds.";

import type { Check } from "./results.ts";

export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** A failed call: `message` is in words; `status` and `retryAfter` (seconds) when the API answered. */
export class ApiError extends Error {
  status: number | undefined;
  retryAfter: number | null;
  constructor(message: string, status?: number, retryAfter: number | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export interface FormulaProblem {
  message: string;
  position: number | null;
  suggestion: string | null;
  name: string | null;
}

/**
 * The check route's answer: the canonical formula in words, or the first problem with it.
 * The same type the shape guards in results.ts check (`numbers` holds objects, not numbers).
 */
export type CheckResponse = Check;

/** The run route's body (Decision 5 for attempts). */
export interface RunBody {
  formula: string;
  tenors: string[];
  hedge: string;
  costBp: number;
  delay: 0 | 1;
  split: string;
  attempts: { count: number; sharpes: (number | null)[] };
}

/** A rejection for a cancelled call, with no message for the visitor. */
function aborted(): Error {
  return new DOMException("", "AbortError");
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (error instanceof Error && error.name === "AbortError") || (error as { name?: unknown } | null)?.name === "AbortError";
}

/** The API's `detail` in words: a string as it is, FastAPI's list form joined, else "". */
function detailOf(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  const detail = (body as { detail?: unknown }).detail;
  if (typeof detail === "string") return detail.trim();
  if (Array.isArray(detail)) {
    return detail
      .map((item) => (typeof item === "object" && item !== null && typeof (item as { msg?: unknown }).msg === "string" ? (item as { msg: string }).msg : ""))
      .filter((msg) => msg !== "")
      .join("; ");
  }
  return "";
}

/** A sentence for a status that came without a readable detail. */
function statusMessage(status: number): string {
  if (status === 413) return "The request was too large for the lab's server: a formula has at most 500 characters.";
  if (status === 404) return "The lab's server does not know this request; reload the page to get the current lab.";
  if (status === 502 || status === 503 || status === 504) return NETWORK_MESSAGE;
  return `The lab's server answered with status ${status}. Try again in a few seconds.`;
}

function retryAfterOf(response: Response): number | null {
  const header = response.headers?.get?.("retry-after");
  const seconds = header == null ? Number.NaN : Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

async function request<T>(url: string, init: RequestInit, signal: AbortSignal | undefined, fetchImpl: Fetch | undefined): Promise<T> {
  if (signal?.aborted) throw aborted();
  const send: Fetch = fetchImpl ?? ((input, options) => fetch(input, options));
  let response: Response;
  try {
    response = await send(url, { ...init, signal });
  } catch (error) {
    throw isAbort(error, signal) ? aborted() : new ApiError(NETWORK_MESSAGE);
  }
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw isAbort(error, signal) ? aborted() : new ApiError(response.ok ? NETWORK_MESSAGE : statusMessage(response.status), response.ok ? undefined : response.status);
  }
  if (signal?.aborted) throw aborted();
  let body: unknown;
  let parsed = true;
  try {
    body = JSON.parse(text);
  } catch {
    parsed = false;
  }
  if (!response.ok) {
    const detail = parsed ? detailOf(body) : "";
    throw new ApiError(detail || statusMessage(response.status), response.status, retryAfterOf(response));
  }
  if (!parsed) throw new ApiError(UNREADABLE_MESSAGE, response.status);
  return body as T;
}

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** POST /backtest/check with {formula}: the canonical formula and its words, or its first problem. */
export function checkFormula(apiBase: string, formula: string, signal?: AbortSignal, fetchImpl?: Fetch): Promise<CheckResponse> {
  return request<CheckResponse>(`${apiBase}/backtest/check`, post({ formula }), signal, fetchImpl);
}

/** POST /backtest/run: the luck report. The result's shape is the service's; the lab reads it. */
export function runLab<T = Record<string, unknown>>(apiBase: string, body: RunBody, signal?: AbortSignal, fetchImpl?: Fetch): Promise<T> {
  return request<T>(`${apiBase}/backtest/run`, post(body), signal, fetchImpl);
}

/** GET /backtest/language: the snapshot scripts/language.mjs writes to src/data/language.json. */
export function loadLanguage<T = Record<string, unknown>>(apiBase: string, fetchImpl?: Fetch): Promise<T> {
  return request<T>(`${apiBase}/backtest/language`, { method: "GET" }, undefined, fetchImpl);
}
