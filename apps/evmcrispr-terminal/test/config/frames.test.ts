import { expect, test } from "bun:test";
import {
  createFrameHost,
  type LocalFrameAdapter,
  referenceFrameAccount,
} from "@evmcrispr/module-frames";
import { proofFrameCandidate as candidate } from "@evmcrispr/viem-frames";
import { padHex } from "viem";
import * as adapter from "../../src/config/frames-build";
import * as networks from "../../src/config/rpc";
import * as worker from "../../src/runs/worker";
import { workerTag } from "../../src/workers/worker-tag";

test("a disabled build never resolves an operator module and a relative path cannot select one", () => {
  expect(adapter.operatorFile(false, "/tmp/example.ts")).toBeUndefined();
  for (const path of ["./host", "//server/share", "https://example.org"])
    expect(() => adapter.operatorFile(true, path)).toThrow();
  expect(adapter.operatorFile(true, "/tmp/example.ts")).toBe("/tmp/example.ts");
});

test("bundler settings are public per-chain URLs, with no default endpoint", () => {
  expect(networks.parseBundlers()).toEqual({});
  expect(
    networks.parseBundlers(
      '{"1":"https://relay.example/rpc","31337":"http://localhost:3003"}',
    ),
  ).toEqual({ 1: "https://relay.example/rpc", 31337: "http://localhost:3003" });
  for (const input of [
    '{"01":"https://relay"}',
    '{"1":"http://relay"}',
    '{"1":"https://secret@relay"}',
    '{"1":"https://relay/?token=x"}',
    "[]",
  ])
    expect(() => networks.parseBundlers(input)).toThrow();
});

for (const chainId of [31337, 705632405])
  test(`a configured run exposes only public pins and routes script reads to its own node on ${chainId}`, () =>
    checkWorker(chainId));

async function checkWorker(chainId: number) {
  const devnet = chainId === 705632405;
  const publicKey = padHex("0x01", { size: 20 });
  const { profile } = referenceFrameAccount({
    signer: publicKey,
    chainId: 31337,
  });
  const config = {
    publicKey,
    profiles: [profile],
    rpcUrl: "http://localhost:9876",
    credential: "SECRET",
    deployment: {
      profileId: candidate.id,
      specCommit: candidate.specCommit,
      chainId: 31337n,
      genesisHash: padHex("0x01"),
      fixtureRelease: "local",
      fork: { name: "local", timestamp: 0n },
      verifiers: [candidate.provisionalVerifiers.secp256k1],
      rpcMethods: ["eth_chainId", "eth_getBlockByNumber"],
    },
  };
  const fail = async () => {
    throw Error("SECRET");
  };
  const key = padHex("0x01", { size: 36 });
  const fixture = {
    format: "devnet0-local",
    publicKey: key,
    rpcUrl: config.rpcUrl,
    credential: "SECRET",
    deployment: {
      chainId: 705632405n,
      genesisHash: config.deployment.genesisHash,
    },
  } as const;
  const host = createFrameHost(
    devnet
      ? {
          config: fixture,
          signer: { publicKey: key, sign: fail, verify: fail },
          openFork: fail,
          send: fail,
          wait: fail,
        }
      : ({
          config,
          send: fail,
          wait: fail,
          openFork: fail,
          provider: fail,
        } as LocalFrameAdapter),
  );
  const messages: unknown[] = [];
  const spawn = () => ({
    postMessage(message: unknown) {
      messages.push(structuredClone(message));
    },
    addEventListener(
      type: string,
      dispatch: (event: { data: { kind: string } }) => void,
    ) {
      if (type === "message") dispatch({ data: { kind: "ready" } });
    },
    terminate() {},
  });
  const before = process.env.VITE_PUBLIC_EXPERIMENTAL;
  try {
    process.env.VITE_PUBLIC_EXPERIMENTAL = "true";
    const client = worker.createRunWorker(host, spawn, {
      31337: "http://localhost:9090",
    });
    const done = client
      .script("print 1")
      .simulate()
      .catch(() => {});
    await Promise.resolve();
    expect(messages[0]).toEqual({ frames: host.config });
    expect(messages[0]).not.toHaveProperty("frames.credential");
    if (devnet)
      expect(Object.keys(host.config).sort()).toEqual([
        "deployment",
        "format",
        "publicKey",
        "rpcUrl",
      ]);
    expect(messages[1]).toMatchObject({
      config: {
        chainId,
        rpcUrls: { [chainId]: "http://localhost:9876" },
        bundlerUrls: { 31337: "http://localhost:9090" },
      },
    });
    client.terminate();
    await done;
    const tag = await workerTag(host.config);
    const reader = await tag.registry.get("frames")!();
    expect(reader.default).not.toBe(host.module);
    expect((await workerTag(host.config)).registry).not.toBe(tag.registry);
    const ordinary = worker.createRunWorker(undefined, spawn);
    const end = ordinary
      .script("print 2")
      .simulate()
      .catch(() => {});
    await Promise.resolve();
    expect(messages[2]).toEqual({ frames: undefined });
    expect(messages[3]).not.toHaveProperty(
      `config.rpcUrls.${chainId}`,
      "http://localhost:9876",
    );
    ordinary.terminate();
    await end;
    process.env.VITE_PUBLIC_EXPERIMENTAL = "false";
    await expect(workerTag(host.config)).rejects.toThrow();
    expect(() => worker.createRunWorker(host, spawn)).toThrow();
    expect((await workerTag()).registry.has("frames")).toBe(false);
  } finally {
    if (before === undefined) delete process.env.VITE_PUBLIC_EXPERIMENTAL;
    else process.env.VITE_PUBLIC_EXPERIMENTAL = before;
  }
}

test("native sessions install a separate accounts reader and send no token or bundler to the worker", async () => {
  const config = {
    format: "native-local",
    rpcUrl: "http://127.0.0.1:9876",
    sessionId: padHex("0xab"),
    deployment: { chainId: 31337, genesisHash: padHex("0x11") },
  } as const;
  const before = process.env.VITE_PUBLIC_EXPERIMENTAL;
  process.env.VITE_PUBLIC_EXPERIMENTAL = "true";
  try {
    const tag = await workerTag(config);
    const reader = await tag.registry.get("accounts")!();
    const accounts = await import("@evmcrispr/module-accounts");
    expect(reader.default).not.toBe(accounts.default);
    const host = accounts.createNativeHost({ config, token: "SECRET" });
    expect(reader.default).not.toBe(host.module);
    const messages: unknown[] = [];
    const client = worker.createRunWorker(
      host,
      () => ({
        postMessage(message: unknown) {
          messages.push(structuredClone(message));
        },
        addEventListener(
          type: string,
          dispatch: (event: { data: { kind: string } }) => void,
        ) {
          if (type === "message") dispatch({ data: { kind: "ready" } });
        },
        terminate() {},
      }),
      { 31337: "http://localhost:9090" },
    );
    const done = client
      .script("print 1")
      .simulate()
      .catch(() => {});
    await Promise.resolve();
    client.terminate();
    await done;
    const workerConfig = (messages[0] as { frames: unknown }).frames;
    expect(workerConfig).not.toHaveProperty("token");
    expect(workerConfig).toEqual(config);
    expect(JSON.stringify(messages)).not.toContain("SECRET");
    expect(messages[1]).toMatchObject({
      config: {
        chainId: 31337,
        rpcUrls: { 31337: config.rpcUrl },
        rpcResponseHeaders: { 31337: { "X-Frames-Session": config.sessionId } },
      },
    });
    expect(JSON.stringify(messages)).not.toContain("9090");
  } finally {
    if (before === undefined) delete process.env.VITE_PUBLIC_EXPERIMENTAL;
    else process.env.VITE_PUBLIC_EXPERIMENTAL = before;
  }
});
