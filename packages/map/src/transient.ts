/**
 * A service failing for a moment, asked once more. Found live: a development service failed about one request in five
 * with a 500, whatever the query, and the same query a moment later answered.
 */

/** How long to wait before asking once more what the service failed to answer for a moment. */
export const RETRY_AFTER = 500;

/**
 * Whether asking again may meet what failed: the service failing for a moment (a 5xx, too busy, too slow) or no answer
 * at all (the network, a timeout). A query the service refuses (a 4xx) is refused again, and one stopped stays stopped.
 */
export function mayPassAgain(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message, details } = error as { name?: unknown; message?: unknown; details?: { httpStatus?: unknown } };
  if (name === "AbortError") return false;
  if (name === "timeout" || name === "request:timeout") return true;
  const text = typeof message === "string" ? message : "";
  if (error instanceof TypeError) return /fetch|network|load failed/i.test(text);
  const status = typeof details?.httpStatus === "number" ? details.httpStatus : Number(/status:? (\d{3})/i.exec(text)?.[1]);
  return status >= 500 || status === 408 || status === 429;
}

/** `ask`, asked once more after a moment where it failed for a moment (`mayPassAgain`). */
export async function askedTwiceIfTransient<T>(ask: () => Promise<T>, wait = RETRY_AFTER): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (!mayPassAgain(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, wait));
    return ask();
  }
}
