import { afterEach, describe, expect, it } from "bun:test";
import { generateText } from "ai";
import { createNexusModel } from "../src/nexus-client";

const { fetch } = globalThis;
afterEach(() => {
  globalThis.fetch = fetch;
});

describe("asking Nexus for an answer", () => {
  it("sends only the headers its CORS preflight allows", async () => {
    let sent!: { url: string; headers: string[]; auth: string | null };
    globalThis.fetch = (async (url: unknown, init: RequestInit) => {
      const headers = new Headers(init.headers);
      sent = {
        url: String(url),
        headers: [...headers.keys()].sort(),
        auth: headers.get("authorization"),
      };
      return Response.json({
        id: "1",
        created: 1,
        model: "m",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "hi" },
            finish_reason: "stop",
          },
        ],
      });
    }) as unknown as typeof globalThis.fetch;
    const model = createNexusModel("sk-1", {
      baseURL: "https://nexus.example",
    });
    const { text } = await generateText({
      model: model!,
      prompt: "hello",
      headers: { "x-extra": "1", "x-request-id": "r" },
    });
    expect(text).toBe("hi");
    expect(sent).toEqual({
      url: "https://nexus.example/chat/completions",
      headers: ["authorization", "content-type", "x-request-id"],
      auth: "Bearer sk-1",
    });
  });

  it("has no model without a key", () => {
    expect(createNexusModel(null)).toBeNull();
    expect(createNexusModel("")).toBeNull();
  });
});
