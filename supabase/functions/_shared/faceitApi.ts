const FACEIT_API_BASE = "https://open.faceit.com/data/v4";
const MIN_REQUEST_INTERVAL_MS = 500;

let nextRequestAt = 0;
let rateLimitUntil = 0;
let requestQueue = Promise.resolve();

export class FaceitApiError extends Error {
  status: number;
  retryAfterMs: number | null;

  constructor(status: number, retryAfterMs: number | null = null) {
    super(`FACEIT API request failed with status ${status}`);
    this.name = "FaceitApiError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;

  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);

  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? null : Math.max(0, timestamp - Date.now());
}

async function waitForRequestSlot(): Promise<void> {
  let releaseQueue: () => void = () => {};
  const previousRequest = requestQueue;
  requestQueue = new Promise((resolve) => {
    releaseQueue = resolve;
  });

  await previousRequest;
  try {
    if (rateLimitUntil > Date.now()) {
      throw new FaceitApiError(429, rateLimitUntil - Date.now());
    }

    const delay = Math.max(0, nextRequestAt - Date.now());
    if (delay > 15_000) throw new FaceitApiError(429, delay);
    if (delay > 0) await sleep(delay);
    nextRequestAt = Date.now() + MIN_REQUEST_INTERVAL_MS;
  } finally {
    releaseQueue();
  }
}

export async function faceitRequest<T>(
  path: string,
  apiKey: string,
): Promise<T> {
  await waitForRequestSlot();
  const response = await fetch(`${FACEIT_API_BASE}${path}`, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    },
  });

  if (response.ok) return response.json();

  const retryAfterMs = response.status === 429
    ? parseRetryAfter(response.headers.get("Retry-After")) ?? 5000
    : null;

  if (response.status === 429) {
    rateLimitUntil = Math.max(rateLimitUntil, Date.now() + retryAfterMs);
    nextRequestAt = Math.max(nextRequestAt, rateLimitUntil);
  }

  throw new FaceitApiError(response.status, retryAfterMs);
}
