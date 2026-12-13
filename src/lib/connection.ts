import { ApiRequestError } from "@/lib/api-client";

/** Waits after the first, second, ... failed try. The length is how many more tries one request gets. */
const RETRY_DELAYS_MS = [1_000, 3_000];
/** The browser can be wrong about being offline, so a request is tried anyway after this time. */
const LONGEST_OFFLINE_WAIT_MS = 10 * 60 * 1_000;

/** Resolves after the delay, or as soon as the browser is back online. */
export function waitForDelayOrOnline(milliseconds: number): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("online", done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    window.addEventListener("online", done);
  });
}

/** No answer arrived at all: the connection was lost, or it took too long. */
export function isConnectionError(cause: unknown): boolean {
  return cause instanceof ApiRequestError && cause.status === 0;
}

/** Problems that can go away by themselves: no connection, or a server that is busy or restarting. */
export function isTemporaryError(cause: unknown): boolean {
  return cause instanceof ApiRequestError && (cause.status === 0 || cause.status === 408 || cause.status >= 500);
}

/**
 * Runs a request that is safe to repeat, and repeats it a few times when it fails for a reason that
 * can go away. While the browser is offline it waits for the connection, which does not use up a try.
 */
export async function withRetries<T>(request: () => Promise<T>, canRetry: (cause: unknown) => boolean = isTemporaryError): Promise<T> {
  for (let failures = 0; ; ) {
    try {
      return await request();
    } catch (cause) {
      if (!canRetry(cause)) throw cause;
      if (!navigator.onLine) {
        await waitForDelayOrOnline(LONGEST_OFFLINE_WAIT_MS);
        continue;
      }
      const delay = RETRY_DELAYS_MS[failures++];
      if (delay === undefined) throw cause;
      await waitForDelayOrOnline(delay);
    }
  }
}
