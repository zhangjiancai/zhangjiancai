/** Abort-aware retry/deadline helpers used by the TTS layer (kept dependency-free for tests). */

function defaultAbortError() {
  const error = new Error('Operation aborted');
  error.name = 'AbortError';
  error.code = 'ABORT_ERR';
  return error;
}

/**
 * Sleep that rejects promptly if the optional AbortSignal is aborted.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @param {() => Error} [createAbortError]
 */
export function delay(ms, signal, createAbortError = defaultAbortError) {
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Run one operation with bounded retries, exponential backoff and a shared deadline.
 * The operation receives { attempt, remainingMs, signal } and owns its per-attempt timer.
 * On failure the thrown error gets an `attempts` property describing how many were started.
 *
 * @template T
 * @param {(context: {attempt:number, remainingMs:number, signal?: AbortSignal}) => Promise<T>} operation
 * @param {{retries?: number, retryDelayMs?: number, deadline?: number, signal?: AbortSignal,
 *   createAbortError?: () => Error}} [options]
 * @returns {Promise<{value:T, attempts:number}>}
 */
export async function runWithRetries(operation, options = {}) {
  const {
    retries = 1,
    retryDelayMs = 250,
    deadline = Number.POSITIVE_INFINITY,
    signal,
    createAbortError = defaultAbortError,
  } = options;
  if (!Number.isInteger(retries) || retries < 0 || retries > 10) throw new RangeError('retries must be an integer between 0 and 10');
  if (!Number.isFinite(retryDelayMs) || retryDelayMs < 0) throw new RangeError('retryDelayMs must be a finite non-negative number');
  let attempts = 0;
  let lastError = null;

  const aborted = () => {
    const error = createAbortError();
    try { error.attempts = attempts; } catch { /* non-extensible custom error */ }
    return error;
  };

  for (let index = 0; index <= retries; index++) {
    if (signal?.aborted) throw aborted();
    const remainingMs = deadline - Date.now();
    if (index > 0 && remainingMs <= 20) break; // not enough budget to make another network attempt useful
    attempts += 1;
    try {
      const value = await operation({ attempt: attempts, remainingMs: Number.isFinite(remainingMs) ? Math.max(1, remainingMs) : remainingMs, signal });
      return { value, attempts };
    } catch (error) {
      if (signal?.aborted || error?.code === 'TTS_ABORTED') {
        if (signal?.aborted) throw aborted();
        try { error.attempts = attempts; } catch { /* ignore */ }
        throw error;
      }
      lastError = error;
      if (index >= retries) break;
      const remainingAfterFailure = deadline - Date.now();
      // Reserve a small slice for the next attempt; don't sleep into a timeout then start anyway.
      const backoff = Math.round(retryDelayMs * (2 ** index));
      const wait = Math.min(backoff, Math.max(0, remainingAfterFailure - 50));
      if (remainingAfterFailure <= 50) break;
      try {
        await delay(wait, signal, createAbortError);
      } catch (abortError) {
        try { abortError.attempts = attempts; } catch { /* ignore */ }
        throw abortError;
      }
    }
  }
  if (lastError) {
    try { lastError.attempts = attempts; } catch { /* frozen/non-extensible */ }
    throw lastError;
  }
  const error = new Error('No attempt could be started');
  error.attempts = attempts;
  throw error;
}
