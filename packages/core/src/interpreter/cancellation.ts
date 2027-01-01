import { ErrorException } from "@evmcrispr/sdk";

/** Register before starting work. A host may cancel synchronously while
 * opening a wallet prompt, or leave its answer pending indefinitely. */
export function untilCancelled<T>(
  signal: AbortSignal | undefined,
  start: () => Promise<T>,
): Promise<T> {
  if (!signal) return start();
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new ErrorException("Execution cancelled"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    const cleanup = () => signal.removeEventListener("abort", stop);
    try {
      Promise.resolve(start()).then(
        (value) => {
          cleanup();
          resolve(value);
        },
        (err) => {
          cleanup();
          reject(err);
        },
      );
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}
