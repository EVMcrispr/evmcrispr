import { defineHelper, ErrorException, text as evmlText } from "@evmcrispr/sdk";
import type Http from "..";

const METHODS_WITH_BODY = new Set(["POST", "PUT", "PATCH"]);

export default defineHelper({
  name: "fetch",
  description:
    "Fetch an HTTP(S) URL or return explicitly supplied stdin: text.",
  returnType: "string",
  args: [
    {
      name: "url",
      type: "string",
      description: "HTTP(S) URL, or stdin: for host-supplied input",
    },
    {
      name: "method",
      type: "string",
      description: "HTTP method (`GET`, `POST`, etc.)",
      optional: true,
    },
    {
      name: "body",
      type: "string",
      description: "Request body (JSON string)",
      optional: true,
    },
    {
      name: "auth",
      type: "string",
      description: "Authorization header value",
      optional: true,
    },
  ],
  async run(
    module: Http,
    { url: { value: url }, method: methodArg, body: bodyArg, auth: authArg },
    { interpreters },
  ) {
    const method = methodArg?.value;
    const body = bodyArg?.value;
    const auth = authArg?.value;

    if (url === "stdin:") {
      if (method !== undefined || body !== undefined || auth !== undefined)
        throw new ErrorException(
          "@fetch(stdin:) does not accept method, body, or auth arguments",
        );
      const input = module.context.stdin;
      if (input === undefined)
        throw new ErrorException(
          "No script input supplied: pipe text into evmcrispr run <script.evml>, or choose an input file in the terminal. With run -, stdin is used for the script itself.",
        );
      return evmlText(input);
    }
    let parsed: URL;
    try {
      parsed = new URL(String(url));
    } catch {
      throw new ErrorException(
        "@fetch expects an HTTP(S) URL; supply local data through stdin instead",
      );
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      throw new ErrorException(
        "@fetch expects an HTTP(S) URL; supply local data through stdin instead",
      );
    const httpMethod = method ? String(method).toUpperCase() : "GET";

    const read = httpMethod === "GET" || httpMethod === "HEAD";
    if (module.context.preview && (!read || auth))
      throw new ErrorException(
        "@fetch: only unauthenticated reads are available while editing",
      );
    if (interpreters.simulation && !read)
      throw new ErrorException(
        `@fetch: ${httpMethod} would send a real request during simulation. Use GET, HEAD or stdin: instead.`,
      );
    if (module.context.dryRun && !read)
      throw new ErrorException(
        `@fetch: ${httpMethod} cannot run during a dry run. Supply the response through stdin: or execute the script.`,
      );

    const headers: Record<string, string> = {
      Accept: "application/json",
    };

    if (auth) headers.Authorization = String(auth);

    if (body !== undefined && METHODS_WITH_BODY.has(httpMethod)) {
      headers["Content-Type"] = "application/json";
    }

    const { signal } = module.context;
    signal?.throwIfAborted();
    let res: Response;
    try {
      res = await fetch(String(url), {
        method: httpMethod,
        ...(signal ? { signal } : {}),
        headers,
        body: body !== undefined ? String(body) : undefined,
      });
    } catch (err: unknown) {
      signal?.throwIfAborted();
      throw new ErrorException(
        `@fetch: network error – ${err instanceof Error ? err.message : err}`,
      );
    }

    signal?.throwIfAborted();
    if (!res.ok) {
      throw new ErrorException(`@fetch: ${res.status} ${res.statusText}`);
    }

    const result = await res.text();
    signal?.throwIfAborted();
    return evmlText(result);
  },
});
