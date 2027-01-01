import { afterAll, beforeAll, expect, it } from "bun:test";
import type { ModuleAction } from "@evmcrispr/sdk";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import { jointDevnet0 } from "@evmcrispr/viem-frames";
import {
  type Address,
  concatHex,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeFunctionData,
  getContractAddress,
  type Hex,
  http,
  padHex,
  publicActions,
  toFunctionSelector,
  walletActions,
  zeroHash,
} from "viem";
import * as frames from "../../src";
import { DETERMINISTIC_DEPLOYER } from "../../src/addresses";
import {
  frameAccount8286Abi,
  frameAccountFactory8286Abi,
  frameAccountFactory8286Bytecode,
} from "../../src/contracts/artifacts";

const publicKey = padHex("0x0123", { size: 36 });
const ref = frames.devnet0FrameAccount({ publicKey });
const { account, validator, factory } = ref;
const chainId = Number(jointDevnet0.chainId);
const recipient = "0x3333333333333333333333333333333333333333";
let node: LocalNode;

async function setup() {
  node = await startNode(["--chain-id", String(chainId)]);
  const transport = http(node.url);
  const rpc = createTestClient({
    mode: "anvil",
    transport,
    pollingInterval: 10,
  })
    .extend(publicActions)
    .extend(walletActions);
  const owner = (await rpc.getAddresses())[0]!;
  async function send(to: Address, data: Hex, from = owner) {
    const hash = await rpc.sendTransaction({
      account: from,
      chain: null,
      gas: 8000000n,
      to,
      data,
    });
    expect((await rpc.waitForTransactionReceipt({ hash })).status).toBe(
      "success",
    );
  }
  for (const code of [frameAccountFactory8286Bytecode, ref.validatorBytecode])
    await send(DETERMINISTIC_DEPLOYER, concatHex([zeroHash, code]));
  await send(
    factory,
    encodeFunctionData({
      abi: frameAccountFactory8286Abi,
      functionName: "createAccount",
      args: [0, validator, publicKey, 0n],
    }),
  );
  await rpc.setBalance({ address: account, value: 10n ** 18n });
  await rpc.mine({ blocks: 1 });
  const config: frames.Devnet0FixtureConfig = {
    format: "devnet0-local",
    rpcUrl: node.url,
    publicKey,
    deployment: {
      chainId: jointDevnet0.chainId,
      genesisHash: (await rpc.getBlock({ blockNumber: 0n })).hash!,
    },
  };
  async function interpret(second = `send ${recipient} --value 12`) {
    const runner = new Interpreter(
      createEvml().use(frames.devnet0FixtureReader(config)).registry,
      { account: owner, chainId, transports: { [chainId]: transport } },
    );
    const actions = await runner.interpret(`load frames
frames:tx --account ${account} --validator ${validator} --gas 78000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  batch (
    send ${recipient} --value 7
    ${second}
  )
)`);
    expect(actions).toHaveLength(1);
    return actions[0] as ModuleAction<frames.ProofActionData>;
  }
  return { config, rpc, interpret, send };
}

let fixture: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  fixture = await setup();
});
afterAll(() => node?.kill());

it("keeps only validated loopback configuration in the worker", () => {
  const { config } = fixture;
  const input = {
    ...config,
    sign: () => {},
    deployment: { ...config.deployment, secret: "private" },
  };
  expect(frames.snapshotDevnet0Fixture(input)).toEqual(config);
  for (const rpcUrl of [
    "https://example.org",
    "http://127.0.0.1@evil.org",
    "http://localhost/secret",
  ])
    expect(() =>
      frames.snapshotDevnet0Fixture({ ...config, rpcUrl }),
    ).toThrow();
  for (const genesisHash of [jointDevnet0.genesisHash, zeroHash])
    expect(() =>
      frames.snapshotDevnet0Fixture({
        ...config,
        deployment: { ...config.deployment, genesisHash },
      }),
    ).toThrow();
  expect(() =>
    frames.snapshotDevnet0Fixture({ ...config, publicKey: zeroHash }),
  ).toThrow();
});

it("rejects changed genesis and HTTP redirects even for status reads", async () => {
  const { config } = fixture;
  await expect(
    frames.verifyFixtureNetwork({
      ...config,
      deployment: { ...config.deployment, genesisHash: padHex("0x01") },
    }),
  ).rejects.toThrow();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.redirect(node.url, 307),
  });
  try {
    await expect(
      frames.verifyFixtureNetwork({ ...config, rpcUrl: server.url.origin }),
    ).rejects.toThrow();
  } finally {
    server.stop(true);
  }
});

it("describes the real EVML batch with a Devnet 0 signing hash and no premature transaction ID", async () => {
  const { interpret, config } = fixture;
  const action = await interpret();
  const { data, description } = action;
  expect(await frames.checkDevnet0Action(config, action)).toEqual(data);
  expect(data.nonce).toBe(2n);
  expect(data.selection.route).toBe(0);
  expect(data.selection.signer).toBe(publicKey);
  const review = frames.fixtureReview(data);
  expect(review.request.frames.map((f) => [f.mode, f.flags])).toEqual([
    [3, 0],
    [1, 3],
    [2, 4],
    [2, 0],
  ]);
  expect(description.steps.slice(2).map((step) => step.call)).toEqual(
    [7n, 12n].map((value) => ({ to: recipient, data: "0x", value })),
  );
  const notes = description.notes.join(" ");
  expect(notes).toContain(review.sigHash);
  expect(notes).toMatch(/unsigned preview.*impersonat.*skip.*VERIFY/i);
  expect(notes).toMatch(/after signing.*proof.*VERIFY/i);
  expect(notes).toContain(config.deployment.genesisHash);
  expect(notes).not.toMatch(/transaction hash 0x/i);
  expect(description.title).toMatch(/simulated/i);
  const failed = await interpret(`exec ${account} "unknownMethod()"`);
  expect(failed.description.steps[3]?.call?.to).toBe(account);
  expect(frames.fixtureReview(failed.data).sigHash).not.toBe(review.sigHash);
});

it("rejects stale nonce, unknown identity, DEFAULT and account-management calls", async () => {
  const { interpret, config } = fixture;
  const action = await interpret();
  const check = (data: frames.ProofActionData) =>
    frames.checkDevnet0Action(config, { ...action, data });
  await expect(check({ ...action.data, nonce: 3n })).rejects.toThrow(/nonce/);
  await expect(
    frames.checkDevnet0Action(
      { ...config, publicKey: padHex("0x42", { size: 36 }) },
      action,
    ),
  ).rejects.toThrow();
  const first = action.data.body[0]!;
  for (const frame of [
    { ...first, mode: "default" as const },
    {
      ...first,
      target: null,
      data: frames.encodeValidatorChange({ kind: "uninstall", validator }),
    },
    {
      ...first,
      target: account,
      data: toFunctionSelector("execute(bytes32,bytes)"),
    },
  ])
    await expect(
      check({ ...action.data, body: [frame, action.data.body[1]!] }),
    ).rejects.toThrow(/SENDER|management/);
});

it("rechecks the runtime and both opcode helpers before signing", async () => {
  const { rpc, interpret, config } = fixture;
  const action = await interpret();
  for (const address of [
    account,
    validator,
    ref.validatorHelper,
    getContractAddress({ from: account, nonce: 1n }),
  ]) {
    const id = await rpc.snapshot();
    try {
      await rpc.setCode({ address, bytecode: "0x00" });
      await rpc.mine({ blocks: 1 });
      await expect(frames.checkDevnet0Action(config, action)).rejects.toThrow();
    } finally {
      await rpc.revert({ id });
    }
  }
});

it("requires funds for both the fee cap and the call values", async () => {
  const { rpc, interpret } = fixture;
  const id = await rpc.snapshot();
  try {
    await rpc.setBalance({ address: account, value: 1000000000000018n });
    await rpc.mine({ blocks: 1 });
    await expect(interpret()).rejects.toThrow(/balance/);
  } finally {
    await rpc.revert({ id });
  }
});

it("checks the installed signer even when all code matches", async () => {
  const { rpc, interpret, send } = fixture;
  const id = await rpc.snapshot();
  try {
    await rpc.impersonateAccount({ address: account });
    await send(
      account,
      frames.encodeValidatorChange({ kind: "uninstall", validator }),
      account,
    );
    await send(
      account,
      frames.encodeValidatorChange({
        kind: "install",
        validator,
        initData: padHex("0x99", { size: 36 }),
      }),
      account,
    );
    await expect(interpret()).rejects.toThrow(/signer/);
  } finally {
    await rpc.revert({ id });
  }
});

for (const [kind, name] of [
  [11n, "validator"],
  [2n, "executor"],
] as const)
  it(`rejects an added ${name} even when the explicit validator, signer and nonce are unchanged`, async () => {
    const { rpc, interpret, send, config } = fixture;
    const action = await interpret();
    const id = await rpc.snapshot();
    try {
      // Return true for isModuleType and accept onInstall. The account itself
      // updates its installed modules through the normal self-call path.
      const extra = "0x4444444444444444444444444444444444444444";
      await rpc.setCode({ address: extra, bytecode: "0x600160005260206000f3" });
      await rpc.impersonateAccount({ address: account });
      await send(
        account,
        encodeFunctionData({
          abi: frameAccount8286Abi,
          functionName: "installModule",
          args: [kind, extra, "0x"],
        }),
        account,
      );
      await rpc.setNonce({
        address: account,
        nonce: Number(action.data.nonce),
      });
      await rpc.mine({ blocks: 1 });
      await expect(frames.checkDevnet0Action(config, action)).rejects.toThrow(
        /configuration/,
      );
    } finally {
      await rpc.revert({ id });
    }
  });

import { silentReport } from "@evmcrispr/sdk/host";
import { createRevmBackend } from "../../../sim/src/lib/revm-backend";

it("consumes approvals once and stops on changed calls, quotes, cancellation and invalid proofs", async () => {
  const { config, interpret, rpc } = fixture;
  const transport = http(config.rpcUrl);
  const walletClient = createWalletClient({ transport });
  for (const failure of [
    "call",
    "quote",
    "before signing",
    "after signing",
    "invalid signature",
  ]) {
    const ctrl = new AbortController();
    const action = await interpret();
    let signs = 0,
      sends = 0,
      verifies = 0,
      rechecking = false;
    const host = frames.createFrameHost({
      config,
      signer: {
        get publicKey() {
          if (rechecking && failure === "before signing")
            queueMicrotask(() => ctrl.abort());
          return publicKey;
        },
        async sign() {
          signs++;
          if (failure === "after signing") ctrl.abort();
          return padHex("0x01", { size: 5646 });
        },
        async verify() {
          verifies++;
          return false;
        },
      },
      async openFork(_, input) {
        const backend = await createRevmBackend({
          chainId,
          upstreamRpcUrl: node.url,
          blockNumber: Number(await rpc.getBlockNumber({ cacheTime: 0 })),
        });
        const sim = backend.simContext!(input, { report: silentReport });
        if (rechecking && failure === "quote") sim.baseFee++;
        return sim;
      },
      async send() {
        sends++;
        return zeroHash;
      },
      async wait() {
        return "pending" as const;
      },
    } satisfies frames.Devnet0FixtureAdapter);
    const prepared = await host.prepare(action, ctrl.signal);
    host.approve(action, prepared.digest);
    rechecking = true;
    if (failure === "call") action.data.body[0]!.value++;
    const run = () =>
      host.module.actions.erc8286.send(action, {
        reviewedAction: action,
        walletClient,
        report: silentReport,
        getPublicClient: () => createPublicClient({ transport }),
      });
    await expect(run()).rejects.toThrow();
    await expect(run()).rejects.toThrow();
    expect({ failure, signs, sends, verifies }).toEqual({
      failure,
      signs:
        failure === "after signing" || failure === "invalid signature" ? 1 : 0,
      sends: 0,
      verifies: failure === "invalid signature" ? 1 : 0,
    });
  }
}, 30000);
