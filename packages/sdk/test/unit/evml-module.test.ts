import { describe, expect, it } from "bun:test";
import { BindingsManager } from "../../src/BindingsManager";
import { EvmlModule } from "../../src/EvmlModule";
import { IPFSResolver } from "../../src/IPFSResolver";
import type {
  DefValue,
  ModuleContext,
  NodesInterpreters,
} from "../../src/types";
import { BindingsSpace, resolveHelper } from "../../src/types";
import { resolveModuleSource } from "../../src/utils/moduleSource";
import { Num } from "../../src/utils/Num";
import { createOffchainOverlay } from "../../src/utils/offchain";
import { encryptPayload, encryptScript } from "../../src/utils/shareEnvelope";

function fakeContext(): ModuleContext {
  const bm = new BindingsManager();
  return {
    bindingsManager: bm,
    nonces: {},
    offchain: createOffchainOverlay(),
    ipfsResolver: new IPFSResolver(),
    modules: [],
    getClient: async () => {
      throw new Error("no client");
    },
    getChainId: async () => 100,
    getChain: async () => undefined,
    switchChainId: () => {
      throw new Error("no switch");
    },
    getConnectedAccount: async () => "0x" as any,
    getTransport: () => {
      throw new Error("no transport");
    },
    setClient: () => {},
    setConnectedAccount: () => {},
    getSender: async () => "0x" as any,
    setSender: () => {},
    output: () => {},
    loadModule: async () => {
      throw new Error("no registry");
    },
    getAvailableModuleNames: () => [],
    parseEvml: () => {
      throw new Error("no parser");
    },
    getSource: () => undefined,
  };
}

const stubInterpreters: NodesInterpreters = {
  interpretNode: async () => undefined,
  interpretNodes: async () => [],
};

function commandDef(run: DefValue["run"]): DefValue {
  return {
    kind: "command",
    run: run as any,
    argDefs: [],
    optDefs: [],
    bodyNode: {} as any,
  };
}

describe("EvmlModule", () => {
  it("maps def keys to command/helper records with metadata", () => {
    const defs = new Map<string, DefValue>([
      ["greet", commandDef(async () => [])],
      [
        "@fee",
        {
          kind: "helper",
          run: (async () => "1") as any,
          argDefs: [{ name: "amount", type: "number" }],
          returnType: "number",
          bodyNode: {} as any,
        },
      ],
    ]);
    const mod = new EvmlModule("mylib", "canonical-lib", defs, fakeContext());

    expect(mod.name).toBe("mylib");
    expect(mod.canonicalName).toBe("canonical-lib");
    expect(Object.keys(mod.commands)).toEqual(["greet"]);
    expect(Object.keys(mod.helpers)).toEqual(["fee"]);
    expect(mod.helperReturnTypes.fee).toBe("number");
    expect(mod.helperHasArgs.fee).toBe(true);
    expect(mod.helperArgDefs.fee).toEqual([{ name: "amount", type: "number" }]);
    expect(mod.constants).toEqual({});
  });

  it("helper wrappers declare 3 params so resolveHelper treats them as eager", async () => {
    const defs = new Map<string, DefValue>([
      [
        "@fee",
        {
          kind: "helper",
          run: async () => Num(42),
          argDefs: [],
          bodyNode: {} as any,
        },
      ],
    ]);
    const mod = new EvmlModule("m", "m", defs, fakeContext());
    const helper = await resolveHelper(mod.helpers.fee);
    expect(await helper(mod, {} as any, stubInterpreters)).toEqual(Num(42));
  });

  it("binds sibling defs scope-locally during a run and cleans up after", async () => {
    const ctx = fakeContext();
    const bm = ctx.bindingsManager;

    let siblingDuringRun: unknown;
    const defs = new Map<string, DefValue>();
    defs.set(
      "main",
      commandDef(async (module: any) => {
        siblingDuringRun = module.bindingsManager.getBindingValue(
          "other",
          BindingsSpace.DEF,
        );
        return [];
      }),
    );
    defs.set(
      "other",
      commandDef(async () => []),
    );

    const mod = new EvmlModule("m", "m", defs, ctx);
    const cmd = mod.commands.main as any;
    await cmd.run(mod, { name: "main", args: [], opts: [] }, stubInterpreters);

    expect(siblingDuringRun).toBeDefined();
    expect(bm.getBindingValue("other", BindingsSpace.DEF)).toBeUndefined();
    expect(bm.getBindingValue("main", BindingsSpace.DEF)).toBeUndefined();
  });

  it("propagates the module execution origin into its body, not into what the script gives it", async () => {
    const seen: any[] = [];
    const probing: NodesInterpreters = {
      interpretNode: async (_n, options) => {
        seen.push(options?.origin);
        return undefined;
      },
      interpretNodes: async (_n, _s, options) => {
        seen.push(options?.origin);
        return [];
      },
    };

    const defs = new Map<string, DefValue>();
    const def = commandDef(
      async (_m: any, c: any, interpreters: NodesInterpreters) => {
        seen.push(interpreters.origin);
        await interpreters.interpretNode(def.bodyNode);
        await interpreters.interpretNode(def.bodyNode, {
          blockInitializer: undefined,
        });
        await interpreters.interpretNodes([def.bodyNode]);
        await interpreters.interpretNode(c.args[0]);
        await interpreters.interpretNodes(c.args);
        return [];
      },
    );
    defs.set("main", def);

    const mod = new EvmlModule("aliased", "canonical", defs, fakeContext());
    const cmd = mod.commands.main as any;
    await cmd.run(mod, { name: "main", args: [{}], opts: [] }, probing);

    const own = { kind: "module", module: "canonical" };
    expect(seen).toEqual([own, own, own, own, undefined, undefined]);
  });
});

describe("resolveModuleSource", () => {
  it("passes plain EVML text through", async () => {
    const src = "module m (\n  def greet () (\n    print 'hi'\n  )\n)";
    expect(await resolveModuleSource(src)).toBe(src);
  });

  it("returns quote-leading content verbatim (no JSON-string unwrapping)", async () => {
    const quoted = '"module m (\\n)"';
    expect(await resolveModuleSource(quoted)).toBe(quoted);
  });

  it("uses the script field of unencrypted share pins", async () => {
    expect(
      await resolveModuleSource('{"title":"t","script":"module m (\\n)"}'),
    ).toBe("module m (\n)");
  });

  it("rejects encrypted share envelopes without a key", async () => {
    await expect(
      resolveModuleSource('{"encrypted":true,"iv":"...","data":"..."}'),
    ).rejects.toThrow(/encrypted share link.*#<key>/);
  });

  it("decrypts encrypted share envelopes with the link key", async () => {
    const script = "module m (\n)";
    const { envelope, key } = await encryptScript({ title: "t", script });
    expect(
      await resolveModuleSource(JSON.stringify(envelope), {
        decryptionKey: key,
      }),
    ).toBe(script);
  });

  it("load --from on a space export yields the script", async () => {
    const script = "module m (\n)";
    const { envelope, key } = await encryptPayload({
      kind: "space",
      id: "s1",
      title: "m",
      script,
      timeline: {},
    });
    expect(
      await resolveModuleSource(JSON.stringify(envelope), {
        decryptionKey: key,
      }),
    ).toBe(script);
  });

  it("rejects encrypted share envelopes with a wrong key", async () => {
    const { envelope } = await encryptScript({ title: "t", script: "x" });
    const wrongKey = "A".repeat(43); // valid base64url, wrong 32-byte key
    await expect(
      resolveModuleSource(JSON.stringify(envelope), {
        decryptionKey: wrongKey,
      }),
    ).rejects.toThrow(/Invalid decryption key/);
  });

  it("returns raw text when it merely looks like JSON", async () => {
    const notJson = "{ this is not json }";
    expect(await resolveModuleSource(notJson)).toBe(notJson);
  });
});
