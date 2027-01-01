import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Address,
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  getContractAddress,
  type Hex,
  http,
  padHex,
  toFunctionSelector,
  zeroHash,
} from "viem";
import { entryPoint07Address } from "viem/account-abstraction";
import { referenceFrameAccount } from "../../../modules/frames/src";
import * as artifacts from "../../../modules/frames/src/contracts/artifacts";
import { startNode } from "../../test-utils/src/node";
import { deployEntryPoint07 } from "../../test-utils/src/onchain/safe7579";
import {
  deploySmartAccount,
  fixtureOwner,
} from "../../test-utils/src/onchain/smart-account";
import { proofFrameCandidate } from "../../viem-frames/src";

const dir = mkdtempSync(join(tmpdir(), "frames-cli-"));
const adapter = join(dir, "adapter.mjs");
const signer = "0x1111111111111111111111111111111111111111";
const genesisHash = padHex("0x01");
const { account, profile, validator, initData } = referenceFrameAccount({
  signer,
  chainId: 31337,
});
const source = `load frames
frames:tx --account ${account} --max-fee 1000000000 --max-priority-fee-per-gas 1 --gas 90000 (
 exec ${signer} "add(uint256)" 1
)`;

// Synthetic reference runtime and storage reads. No signing key or submission.
const codes = new Map<string, Hex>();
function install(
  address: Address,
  template: Hex,
  offsets: readonly { start: number; length: number }[],
  runtime: Hex,
) {
  const helper = getContractAddress({ from: address, nonce: 1n });
  codes.set(helper.toLowerCase(), runtime);
  for (const { start, length } of offsets)
    template =
      `${template.slice(0, 2 + 2 * start)}${padHex(helper, { size: length }).slice(2)}${template.slice(2 + 2 * (start + length))}` as Hex;
  codes.set(address.toLowerCase(), template);
  return helper;
}
install(
  account,
  artifacts.frameAccount8286DeployedBytecode,
  artifacts.frameAccount8286ImmutableReferences,
  artifacts.frameAccount8286HelperRuntime,
);
install(
  validator,
  artifacts.secp256k1FrameValidatorDeployedBytecode,
  artifacts.secp256k1FrameValidatorImmutableReferences,
  artifacts.secp256k1FrameValidatorHelperRuntime,
);
let kernelNode: string | undefined;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const {
      method,
      params = [],
      id,
    } = (await req.json()) as {
      method: string;
      params: [string & { data: string }];
      id: number;
    };
    // Keep the synthetic Frames account and genesis. Kernel reads use
    // Anvil, with only the bundler discovery and gas estimate stubbed.
    if (kernelNode) {
      if (method === "eth_supportedEntryPoints")
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: [entryPoint07Address],
        });
      if (method === "eth_estimateUserOperationGas")
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: {
            verificationGasLimit: "0x7a120",
            preVerificationGas: "0x186a0",
            callGasLimit: "0x61a80",
          },
        });
      const target =
        method === "eth_call"
          ? (params[0] as unknown as { to: string }).to
          : params[0];
      if (
        !(typeof target === "string" && codes.has(target.toLowerCase())) &&
        !(method === "eth_getBlockByNumber" && target === "0x0")
      ) {
        return fetch(kernelNode, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        });
      }
    }
    function result() {
      switch (method) {
        case "eth_chainId":
          return "0x7a69";
        case "eth_blockNumber":
          return "0x1";
        case "eth_getBlockByNumber":
          return { number: "0x0", timestamp: "0x1", hash: genesisHash };
        case "eth_getTransactionCount":
          return "0x1";
        case "eth_getCode":
          return codes.get(params[0].toLowerCase());
        case "eth_call": {
          const selector = params[0].data.slice(0, 10);
          if (selector === toFunctionSelector("accountId()"))
            return encodeAbiParameters(
              [{ type: "string" }],
              [profile.accountId],
            );
          if (selector === toFunctionSelector("executionRoute()"))
            return zeroHash;
          if (selector === toFunctionSelector("getFrameValidators()"))
            return "0x";
          if (selector === toFunctionSelector("validatorConfig(address)"))
            return encodeAbiParameters([{ type: "bytes" }], [initData]);
          return genesisHash;
        }
      }
    }
    return Response.json({ jsonrpc: "2.0", id, result: result() });
  },
});
afterAll(() => {
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});
const config = {
  rpcUrl: server.url.origin,
  publicKey: signer,
  profiles: [profile],
  deployment: {
    profileId: proofFrameCandidate.id,
    specCommit: proofFrameCandidate.specCommit,
    genesisHash,
    fixtureRelease: "local",
    fork: { name: "local" },
    verifiers: [proofFrameCandidate.provisionalVerifiers.secp256k1],
    rpcMethods: ["eth_chainId", "eth_getBlockByNumber"],
  },
};
writeFileSync(
  adapter,
  `
const config=${JSON.stringify(config)};
config.deployment.chainId=31337n;
config.deployment.fork.timestamp=0n;
const noop=async()=>{};
export default async()=>({
 config,
 async provider(){console.error("provider invoked");throw Error("SECRET")},
 async send(){throw Error("SECRET")},
 async wait(){return "pending"},
 async openFork(){
 if(process.env.INTERRUPT){process.kill(process.pid,"SIGINT");await new Promise(resolve=>setTimeout(resolve,100))}
 return {
 chainId:31337,transactionHash:"${zeroHash}",blockNumber:1n,timestamp:1n,baseFee:1n,report:{note(){},warn(){}},
 getCode:async address=>new Map(${JSON.stringify([...codes])}).get(address.toLowerCase()),
 getNonce:async()=>1n,getBalance:async()=>10n**18n,setBalance:noop,setNonce:noop,checkpoint:noop,commit:noop,revert:noop,
 stateChanges:async()=>({balances:[],slots:[],codes:[]}),isWarm:()=>false,warm(){},withOpcodes(_,run){return run()},
 call:async()=>({success:true,logs:[],gasUsed:100n,returnData:"0x"})
 }
 }
})`,
);
async function cli(args: string[], interrupt = false, script = source) {
  const child = Bun.spawn(
    process.env.TEST_PACKAGED_CLI
      ? ["node", join(import.meta.dir, "../dist/bin.js"), ...args]
      : ["bun", join(import.meta.dir, "../src/bin.ts"), ...args],
    {
      stdin: new Blob([script]),
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        VITE_PUBLIC_EXPERIMENTAL: "false",
        EVMCRISPR_BUNDLER_URL_31337: server.url.origin,
        INTERRUPT: interrupt ? "1" : undefined,
      },
    },
  );
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(out).toBe("");
  expect(err).not.toContain("SECRET");
  return { code, err };
}
const run = ["run", "-", "--experimental", "--frames-host", adapter];
it("requires an explicit absolute local path and experimental gate", async () => {
  for (const path of [
    "adapter.mjs",
    "https://example.invalid/foo.mjs",
    String.raw`/\server\share`,
    String.raw`\\server\share`,
    String.raw`\\?\C:\adapter.mjs`,
    String.raw`\\.\device`,
    String.raw`\/server/share`,
  ])
    expect((await cli([...run.slice(0, -1), path])).err).toContain("absolute");
  expect((await cli(run.filter((a) => a !== "--experimental"))).err).toContain(
    "requires --experimental",
  );
});
it("requires the exact Frames digest, independent of UserOperation approval", async () => {
  const first = await cli(run);
  expect(first.code).toBe(1);
  expect(first.err).toContain("Unsigned");
  expect(first.err).toContain("protocol dispatch");
  expect(first.err).not.toContain("UserOperation");
  const digest = first.err.match(/--approve-frame (0x[0-9a-f]{64})/)?.[1] ?? "";
  expect(digest).toBeTruthy();
  for (const [flag, value, reason] of [
    ["--approve-frame", zeroHash, "differs"],
    ["--approve-user-op", digest, "approval required"],
  ]) {
    const result = await cli([...run, flag, value]);
    expect(result.err).toContain(reason);
    expect(result.err).not.toContain("provider invoked");
  }
  const approved = await cli([...run, "--approve-frame", digest]);
  expect(approved.err).toContain("provider invoked");
  expect(approved.code).toBe(1);
}, 20000);
it("interrupts rehearsal before prompting", async () => {
  const result = await cli(run, true);
  expect(result.err).toContain("Cancelling");
  expect(result.err).not.toContain("Review digest");
  expect(result.code).toBe(1);
});
it("checks a public receipt context without executing a script", async () => {
  const file = join(dir, "context.json");
  writeFileSync(
    file,
    JSON.stringify({
      chainId: 31337,
      genesisHash,
      txHash: zeroHash,
      payer: account,
      operations: ["PROOF", "VERIFY", "SENDER"].map((operation, i) => ({
        operation,
        target: i === 0 ? config.deployment.verifiers[0] : account,
        flags: i === 1 ? 3 : 0,
        executionGas: "100000",
        stateGas: "0",
        valueWei: "0",
      })),
    }),
  );
  const result = await cli(["frame-status", file, ...run.slice(2)]);
  expect(result.err).toContain("pending");
  expect(result.code).toBe(0);
  expect(result.err).not.toContain("provider invoked");
});

it("scrubs errors from importing the selected adapter", async () => {
  const broken = join(dir, "broken.mjs");
  writeFileSync(broken, 'throw Error("SECRET")');
  const result = await cli([...run.slice(0, -1), broken]);
  expect(result.code).toBe(1);
  expect(result.err).toContain("Unable to load trusted Frames adapter");
});

it("limits the implicit wallet to fresh chain checks", async () => {
  const { configureFrames } = await import("../src/lib/frames");
  const original = process.env.VITE_PUBLIC_EXPERIMENTAL;
  process.env.VITE_PUBLIC_EXPERIMENTAL = "true";
  try {
    const { wallet } = await configureFrames(adapter, () => {});
    expect(await wallet.getChainId()).toBe(31337);
    await expect(wallet.getAddresses()).rejects.toThrow(
      "Wallet access required",
    );
    await expect(
      wallet.request({
        method: "eth_sendTransaction",
        params: [{ from: account, to: account }],
      }),
    ).rejects.toThrow("Wallet access required");
    await expect(
      wallet.request({ method: "personal_sign", params: ["0x00", account] }),
    ).rejects.toThrow("Wallet access required");
  } finally {
    if (original === undefined) delete process.env.VITE_PUBLIC_EXPERIMENTAL;
    else process.env.VITE_PUBLIC_EXPERIMENTAL = original;
  }
});

it("reviews a Kernel UserOperation and Frames separately in one configured run", async () => {
  const node = await startNode(["--chain-id", "31337"]);
  try {
    const transport = http(node.url);
    const rpc = createPublicClient({ transport, pollingInterval: 30 });
    const wallet = createWalletClient({ transport, account: fixtureOwner });
    const entryPoint = await deployEntryPoint07(rpc, wallet);
    const kernel = await deploySmartAccount(
      rpc,
      wallet,
      "kernel",
      false,
      entryPoint,
    );
    kernelNode = node.url;
    const mixed = (terms: string, ...flags: string[]) =>
      cli(
        [
          ...run,
          "--account",
          fixtureOwner.address,
          "--wallet-rpc",
          node.url,
          ...flags,
        ],
        false,
        `load accounts
accounts:tx ${kernel.address} --via 4337 --sign-only true ${terms} (
 send ${signer} --value 99
)
${source}`,
      );
    const first = await mixed("");
    expect(first.err).toContain("--approve-user-op");
    expect(first.err).not.toContain("--approve-frame");
    const terms = first.err.match(/--quote 0x[a-f0-9]+ --max-fee \d+/)![0];
    const op = first.err.match(/--approve-user-op (0x[a-f0-9]{64})/)![1];
    const second = await mixed(terms, "--approve-user-op", op);
    expect(second.err).toMatch(/--signatures \[0x[a-f0-9]{130}\]/i);
    expect(second.err).toContain("Frames approval required");
    expect(second.err).not.toContain("provider invoked");
    const frame = second.err.match(/--approve-frame (0x[a-f0-9]{64})/)![1];
    const frameOnly = await mixed(terms, "--approve-frame", frame);
    expect(frameOnly.err).toContain("UserOperation approval required");
    expect(frameOnly.err).not.toContain("--approve-frame");
    const both = await mixed(
      terms,
      "--approve-user-op",
      op,
      "--approve-frame",
      frame,
    );
    expect(both.err).toContain("provider invoked");
  } finally {
    kernelNode = undefined;
    node.kill();
  }
}, 30000);

it("reviews a native payment only under --approve-frame and recovers the aggregate receipt without dispatch", async () => {
  const sessionId = `0x${"ab".repeat(32)}`;
  const digest = padHex("0x02");
  const txHash = padHex("0x03");
  const deployment = { chainId: 31337, genesisHash };
  const info = {
    sessionId,
    genesisHash,
    account,
    profile: "kernel",
    revision: 4,
    nonce: "5",
    balance: "1000000000000000000",
    owners: [signer],
    threshold: 1,
  };
  const context = {
    ...deployment,
    format: "native-local",
    sessionId,
    payer: account,
    revision: 4,
    txHash,
  };
  const receipt = {
    context,
    status: "reverted",
    gasUsed: "40000",
    fee: "80000",
    revision: 5,
  };
  let commits = 0;
  let responseSession = sessionId;
  const service = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { method, params, id } = (await request.json()) as {
        method: string;
        params: unknown[];
        id: number;
      };
      const token = request.headers.get("authorization");
      if (token !== (method === "native_commit" ? "Bearer SECRET" : null))
        return new Response(null, { status: 403 });
      function result() {
        switch (method) {
          case "eth_getTransactionCount":
            return "0x5";
          case "eth_chainId":
            return "0x7a69";
          case "eth_getBlockByNumber":
            return { number: "0x0", timestamp: "0x1", hash: genesisHash };
          case "native_info":
            return info;
          case "native_prepare":
            return {
              info,
              intent: params[0],
              digest,
              txHash,
              signers: [signer],
              gasLimits: [
                { execution: "3100", state: "0" },
                { execution: "96900", state: "0" },
                { execution: "1000000", state: "500000" },
              ],
              execution: "reverted",
              priorityFee: "1",
            };
          case "native_commit":
            commits++;
            return receipt;
          case "native_receipt":
            return commits ? receipt : null;
        }
      }
      return Response.json(
        { jsonrpc: "2.0", id, result: result() },
        { headers: { "X-Frames-Session": responseSession } },
      );
    },
  });
  try {
    const file = join(dir, "native.mjs");
    const config = {
      rpcUrl: service.url.origin,
      deployment,
      format: "native-local",
      sessionId,
    };
    writeFileSync(
      file,
      `export default () => ({config:${JSON.stringify(config)},token:"SECRET"})`,
    );
    const args = [...run.slice(0, -1), file];
    const script = `load accounts
accounts:tx ${account} --via frames --max-fee 100000000 (
 send ${signer} --value 7
)`;
    const read = () => cli(args, false, `set $n @nonce(${account})`);
    const firstRead = await read();
    expect(firstRead.code, firstRead.err).toBe(0);
    responseSession = txHash;
    expect((await read()).code).toBe(1);
    responseSession = sessionId;
    const raw = await cli(args, false, `send ${signer} --value 7`);
    expect(raw.code).toBe(1);
    expect(raw.err).toContain("Local Frames accepts only native payments");
    const review = await cli(args, false, script);
    expect(review.code).toBe(1);
    expect(review.err).toContain(`Local Frames ${sessionId.slice(0, 10)}`);
    expect(review.err).toContain("rollback");
    expect(review.err).toContain(
      "Base fee 1 wei/gas + priority fee 1 wei/gas · fee cap 100000000 wei",
    );
    expect(review.err).toContain(`--approve-frame ${digest}`);
    expect(review.err).not.toContain("UserOperation");
    for (const flags of [
      ["--approve-user-op", digest],
      ["--approve-frame", txHash],
    ]) {
      const refused = await cli([...args, ...flags], false, script);
      expect(refused.code).toBe(1);
    }
    expect(commits).toBe(0);
    const approved = await cli(
      [...args, "--approve-frame", digest],
      false,
      script,
    );
    expect(approved.err).toContain("included");
    expect(approved.code).toBe(1);
    expect(approved.err).toContain("reverted");
    expect(approved.err).toContain("80000 wei");
    const saved = approved.err.match(/Frame context (.+)/)?.[1];
    expect(JSON.parse(saved!)).toEqual(context);
    const path = join(dir, "native.json");
    writeFileSync(path, saved!);
    const recovered = await cli(["frame-status", path, ...args.slice(2)]);
    expect(recovered.code).toBe(0);
    expect(recovered.err).toContain(txHash);
    expect(recovered.err).toContain("80000 wei");
    expect(commits).toBe(1);
  } finally {
    service.stop(true);
  }
}, 30000);
