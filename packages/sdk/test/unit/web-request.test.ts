import { afterAll, describe, expect, it } from "bun:test";
import { fetchTokenList } from "../../src/utils/tokenlist";
import { fetchGraphql, fetchJson } from "../../src/utils/webRequest";

let answer: (request: Request) => Response | Promise<Response>;
const server = Bun.serve({ port: 0, fetch: (request) => answer(request) });
const url = server.url.href;
afterAll(() => server.stop(true));
const service = "Circle";

describe("a request to a web service", () => {
  it("gives the JSON it answers, and sends what it is given", async () => {
    answer = async (request) =>
      Response.json({
        method: request.method,
        key: request.headers.get("x-api-key"),
        body: await request.text(),
      });
    expect(await fetchJson<unknown>(url, { service })).toEqual({
      method: "GET",
      key: null,
      body: "",
    });
    expect(
      await fetchJson<unknown>(url, {
        service,
        headers: { "x-api-key": "k" },
        json: { a: 1 },
      }),
    ).toEqual({ method: "POST", key: "k", body: '{"a":1}' });
  });

  it("sends a form as one", async () => {
    answer = async (request) =>
      Response.json({
        method: request.method,
        type: request.headers.get("content-type")?.split(";")[0],
        body: await request.text(),
      });
    const form = new URLSearchParams({ a: "1 2" });
    expect(await fetchJson<unknown>(url, { service, form })).toEqual({
      method: "POST",
      type: "application/x-www-form-urlencoded",
      body: "a=1+2",
    });
  });

  it("names the service that refuses, with what it says", async () => {
    answer = () => Response.json({ message: "no such lane" }, { status: 400 });
    const failed = await fetchJson(url, { service }).catch((err) => err);
    expect(failed.status).toBe(400);
    expect(failed.message).toContain(
      "Circle answered with an error (HTTP 400): no such lane",
    );
  });

  it("leaves an error page out", async () => {
    answer = () => new Response("<html>Bad gateway</html>", { status: 502 });
    const failed = await fetchJson(url, { service }).catch((err) => err);
    expect(failed.message).toContain("(HTTP 502)");
    expect(failed.message).not.toContain("html");
    answer = () => new Response("<html></html>");
    await expect(fetchJson(url, { service })).rejects.toThrow(
      "Circle answered with something that is not JSON",
    );
  });

  it("gives up on one that does not answer, its body included", async () => {
    answer = () => new Promise(() => {});
    await expect(fetchJson(url, { service, timeout: 50 })).rejects.toThrow(
      "Circle did not answer in 0.05 seconds",
    );
    answer = () =>
      new Response(
        new ReadableStream({
          start: (body) => body.enqueue(new TextEncoder().encode("{")),
        }),
      );
    await expect(fetchJson(url, { service, timeout: 50 })).rejects.toThrow(
      "did not answer",
    );
  });

  it("preserves cancellation before and during a request", async () => {
    const stop = new Error("cancelled the run");
    const controller = new AbortController();
    let calls = 0;
    answer = () => {
      calls++;
      controller.abort(stop);
      return new Promise(() => {});
    };
    for (let i = 0; i < 2; i++) {
      const request = fetchJson(url, {
        service,
        signal: controller.signal,
        timeout: 500,
      });
      await expect(request).rejects.toBe(stop);
    }
    expect(calls).toBe(1);
  });

  it("says what a GraphQL service refuses, which it answers with 200", async () => {
    answer = () => Response.json({ errors: [{ message: "bad field" }] });
    await expect(
      fetchGraphql(url, { query: "{ a }" }, { service }),
    ).rejects.toThrow("Circle answered with an error: bad field");
    answer = () => Response.json({ data: { a: 1 } });
    expect(
      await fetchGraphql<unknown>(url, { query: "{ a }" }, { service }),
    ).toEqual({
      a: 1,
    });
  });

  it("tells a token list from something else", async () => {
    answer = () => Response.json({ name: "not a list" });
    await expect(fetchTokenList(url)).rejects.toThrow("is not a token list");
    answer = () => Response.json({ tokens: [] });
    expect(await fetchTokenList(url)).toEqual([]);
  });
});
