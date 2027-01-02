import { ErrorException } from "../errors";

/** Longest a service asked for something may take to answer. */
const ANSWER_TIMEOUT = 30_000;
const MAX_DETAIL = 200;

export interface WebRequest {
  /** What the service is called in an error: "Circle", "the subgraph". */
  service: string;
  method?: string;
  headers?: Record<string, string>;
  /** Sent as JSON, with POST unless `method` says otherwise. */
  json?: unknown;
  /** Sent as a form, with POST unless `method` says otherwise. */
  form?: URLSearchParams;
  timeout?: number;
  signal?: AbortSignal;
}

/** A service answered with an error, or with something that is not JSON. */
export class WebRequestError extends ErrorException {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** What a service says went wrong, in the field it says it in. */
function detailOf(body: string): string {
  let said: unknown = body;
  try {
    const { detail, message, description, error } = JSON.parse(body) ?? {};
    said = [detail, message, description, error].find(
      (text) => typeof text === "string" && text,
    );
  } catch {
    // An error page is not for reading in a console.
    if (/^\s*</.test(body)) return "";
  }
  const text = String(said ?? body)
    .replace(/\s+/g, " ")
    .trim();
  return text ? `: ${text.slice(0, MAX_DETAIL)}` : "";
}

/** The JSON a web service answers with. A service that does not answer, or
 *  answers with an error, is an error that names it. */
export async function fetchJson<T = any>(
  url: string,
  {
    service,
    method,
    headers,
    json,
    form,
    timeout = ANSWER_TIMEOUT,
    signal,
  }: WebRequest,
): Promise<T> {
  signal?.throwIfAborted();
  const sent = json === undefined ? form : JSON.stringify(json);
  let response: Response;
  let body: string;
  try {
    const deadline = AbortSignal.timeout(timeout);
    response = await fetch(url, {
      method: method ?? (sent === undefined ? "GET" : "POST"),
      headers: {
        Accept: "application/json",
        ...(json === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      ...(sent === undefined ? {} : { body: sent }),
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    body = await response.text();
  } catch (err) {
    signal?.throwIfAborted();
    throw new ErrorException(
      (err as Error)?.name === "TimeoutError"
        ? `${service} did not answer in ${timeout / 1000} seconds`
        : `${service} could not be reached: ${err instanceof Error ? err.message : err}`,
    );
  }
  signal?.throwIfAborted();
  if (!response.ok)
    throw new WebRequestError(
      `${service} answered with an error (HTTP ${response.status})${detailOf(body)}`,
      response.status,
    );
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new WebRequestError(
      `${service} answered with something that is not JSON`,
      response.status,
    );
  }
}

/** What a GraphQL service answers a query with. */
export async function fetchGraphql<T = any>(
  url: string,
  query: { query: string; variables?: Record<string, unknown> },
  request: Pick<WebRequest, "service" | "headers" | "timeout" | "signal">,
): Promise<T> {
  const answer = await fetchJson<{
    data: T;
    errors?: { message?: string }[];
  } | null>(url, { ...request, json: query });
  if (answer?.errors?.length)
    throw new ErrorException(
      `${request.service} answered with an error: ${answer.errors[0]?.message ?? JSON.stringify(answer.errors[0])}`,
    );
  return answer?.data as T;
}
