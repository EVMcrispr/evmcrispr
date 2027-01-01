/** Longest a service that says what is known of a contract may take. */
const LOOKUP_TIMEOUT = 10_000;

/** GET `url`, giving up on a service that takes the request and does not
 *  answer: its callers have another to ask, or can do without. */
export const fetchInTime = (
  url: string,
  timeout = LOOKUP_TIMEOUT,
  signal?: AbortSignal,
): Promise<Response> => {
  signal?.throwIfAborted();
  const deadline = AbortSignal.timeout(timeout);
  return fetch(url, {
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
};
