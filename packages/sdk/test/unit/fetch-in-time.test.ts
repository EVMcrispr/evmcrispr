import { expect, it } from "bun:test";
import { fetchInTime } from "../../src/utils/fetchInTime";

it("gives up on a service that takes the request and does not answer", async () => {
  const service = Bun.serve({
    port: 0,
    fetch: ({ url }) =>
      url.endsWith("/up")
        ? new Response("ok")
        : new Promise<Response>(() => {}),
  });
  try {
    expect(await (await fetchInTime(`${service.url}up`, 2_000)).text()).toBe(
      "ok",
    );
    await expect(fetchInTime(`${service.url}down`, 30)).rejects.toThrow(
      "timed out",
    );
  } finally {
    void service.stop(true);
  }
});
