export class SourceHttpError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(message: string, status: number, url: string) {
    super(message);
    this.name = "SourceHttpError";
    this.status = status;
    this.url = url;
  }
}

export interface RequestOptions {
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  fetchImpl?: typeof fetch;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

/** Fetches with timeout and bounded retries for rate limits and transient server failures. */
export async function requestWithRetry(url: string | URL, init: RequestInit = {}, options: RequestOptions = {}): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const retries = options.retries ?? 2;
  const retryDelayMs = options.retryDelayMs ?? 600;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal });
      clearTimeout(timer);
      if (!isRetryableStatus(response.status) || attempt === retries) {
        return response;
      }
      // Drain the body so the connection can be reused before retrying.
      await response.arrayBuffer().catch(() => undefined);
      const retryAfterSeconds = Number(response.headers.get("retry-after"));
      const delay = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? Math.min(retryAfterSeconds * 1000, 2_000)
        : retryDelayMs * (attempt + 1);
      await sleep(delay);
    } catch (error) {
      clearTimeout(timer);
      lastError = error;
      if (attempt === retries) break;
      await sleep(retryDelayMs * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Request failed");
}

export async function requestJson<T>(url: string | URL, init: RequestInit = {}, options: RequestOptions = {}): Promise<T> {
  const response = await requestWithRetry(url, init, options);
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new SourceHttpError(`Request failed with HTTP ${response.status}: ${body.slice(0, 200)}`, response.status, String(url));
  }
  return (await response.json()) as T;
}

export async function requestText(url: string | URL, init: RequestInit = {}, options: RequestOptions = {}): Promise<string> {
  const response = await requestWithRetry(url, init, options);
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new SourceHttpError(`Request failed with HTTP ${response.status}: ${body.slice(0, 200)}`, response.status, String(url));
  }
  return await response.text();
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
