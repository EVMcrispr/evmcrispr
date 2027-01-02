import { describe, expect, it, spyOn } from "bun:test";
import { createEvml, Interpreter, parseScript } from "@evmcrispr/core";
import { custom } from "viem";
import Http from "../../src";

const tag = createEvml({
  transports: {
    1: custom({
      request: async () => {
        throw new Error("RPC forbidden");
      },
    }),
  },
}).use(Http);
const source = "load http [@fetch]\nprint @fetch(stdin:)";

describe("explicit stdin input", () => {
  it("returns exact supplied text repeatedly, including empty input, without host actions or network", async () => {
    const network = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("Network forbidden"),
    );
    try {
      for (const stdin of ["", "café 🚀\n", '{"nonce":"9007199254740993"}']) {
        const output: string[] = [];
        await tag
          .with({ stdin, onOutput: (text) => output.push(text) })
          .script(`${source}\nprint @fetch(stdin:)`)
          .execute(undefined, {
            handlers: {
              terminal: async () => {
                throw new Error("Host actions forbidden");
              },
            },
          });
        expect(output).toEqual([stdin, stdin]);
      }
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  });

  it("rejects missing input and HTTP options", async () => {
    await expect(tag.script(source).execute(undefined)).rejects.toThrow(
      "No script input supplied",
    );
    for (const args of [
      '"stdin:" GET',
      '"stdin:" body:test',
      '"stdin:" auth:test',
    ]) {
      await expect(
        tag
          .with({ stdin: "text" })
          .script(`load http [@fetch]\nprint @fetch(${args})`)
          .execute(undefined),
      ).rejects.toThrow("does not accept");
    }
  });

  it("never passes filesystem paths or non-HTTP protocols to native fetch", async () => {
    const network = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("Network forbidden"),
    );
    try {
      for (const path of [
        "./file",
        "../file",
        "/tmp/file",
        "file:/tmp/file",
        "file:///tmp/file",
        "FILE:///tmp/file",
        "data:text/plain,test",
        "C:\\file",
      ]) {
        await expect(
          tag
            .script(`load http [@fetch]\nprint @fetch(${JSON.stringify(path)})`)
            .execute(undefined),
        ).rejects.toThrow("expects an HTTP(S) URL");
      }
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  });

  it("validates and inspects without input, and simulation reuses supplied memory", async () => {
    const workspace = tag.workspace();
    expect((await tag.script(source).validate()).diagnostics).toEqual([]);
    await workspace.prewarm(source);
    await workspace.getCompletions(source, { line: 2, col: 12 });
    await workspace.getHoverInfo(source, { line: 2, col: 8 });
    const output: string[] = [];
    const interpreter = new Interpreter(tag.registry, {
      ...tag.config,
      stdin: "supplied",
      onOutput: (s) => output.push(s),
    });
    await interpreter.interpret("load http [@fetch]");
    await interpreter.interpretNodes(
      parseScript("print @fetch(stdin:)").ast.body,
      true,
      { simulation: true },
    );
    expect(output).toEqual(["supplied"]);
  });

  it("preserves HTTP request options, responses and status errors", async () => {
    const network = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("response"),
    );
    const output: string[] = [];
    try {
      await tag
        .with({ onOutput: (s) => output.push(s) })
        .script(
          'load http [@fetch]\nprint @fetch(https://example.test POST payload "Bearer token")',
        )
        .execute(undefined);
      expect(network).toHaveBeenCalledWith("https://example.test", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: "Bearer token",
        },
        body: "payload",
      });
      expect(output).toEqual(["response"]);
      network.mockResolvedValue(
        new Response("", { status: 404, statusText: "Not Found" }),
      );
      await expect(
        tag
          .script("load http [@fetch]\nprint @fetch(https://example.test)")
          .execute(undefined),
      ).rejects.toThrow("404 Not Found");
    } finally {
      network.mockRestore();
    }
  });
});

describe("HTTP side effects", () => {
  const post = 'set $result @fetch("https://example.test/submit" POST payload)';
  it("does not submit requests when resolving actions in a dry run", async () => {
    const network = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("sent"),
    );
    try {
      await expect(
        tag.script(`load http [@fetch]\n${post}`).interpret(),
      ).rejects.toThrow("dry run");
      expect(network).not.toHaveBeenCalled();
      await tag
        .script('load http [@fetch]\nprint @fetch("https://example.test/read")')
        .interpret();
      expect(network).toHaveBeenCalledTimes(1);
    } finally {
      network.mockRestore();
    }
  });
  it("does not submit requests while editing, including imported helpers", async () => {
    const network = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("sent"),
    );
    try {
      const script = `load http [@fetch]\n${post}\nset $private @http:fetch("https://example.test/private" GET auth:"Bearer test")\nprint $result`;
      const workspace = tag.workspace();
      await workspace.prewarm(script);
      await workspace.getCompletions(script, { line: 4, col: 7 });
      await workspace.getHoverInfo(script, { line: 4, col: 8 });
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  });

  it("refuses HTTP writes in a simulation and still allows reads", async () => {
    const network = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("read"),
    );
    try {
      const interpreter = new Interpreter(tag.registry, tag.config);
      await interpreter.interpret("load http [@fetch]");
      const simulate = (line: string) =>
        interpreter.interpretNodes(parseScript(line).ast.body, true, {
          simulation: true,
        });
      await expect(simulate(post)).rejects.toThrow("POST");
      expect(network).not.toHaveBeenCalled();
      await simulate('print @fetch("https://example.test/read")');
      expect(network).toHaveBeenCalledTimes(1);
    } finally {
      network.mockRestore();
    }
  });

  it("passes cancellation to the in-flight request", async () => {
    const controller = new AbortController();
    const network = spyOn(globalThis, "fetch").mockImplementation((async () => {
      controller.abort();
      return new Response("too late");
    }) as unknown as typeof fetch);
    try {
      const interpreter = new Interpreter(tag.registry, tag.config);
      await expect(
        interpreter.interpret(
          `load http [@fetch]\n${post}`,
          async () => undefined,
          {
            signal: controller.signal,
          },
        ),
      ).rejects.toThrow("Execution cancelled");
      expect(network.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    } finally {
      network.mockRestore();
    }
  });
});
