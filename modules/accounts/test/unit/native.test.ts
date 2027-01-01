import { expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { type ModuleAction, RevertError } from "@evmcrispr/sdk";
import { createWalletClient, custom, type Hex, http, zeroAddress } from "viem";
import Sim from "../../../sim/src";
import type {
  NativeAdapter,
  NativeContext,
  NativeInfo,
  NativeIntent,
  NativeReceipt,
  NativeReview,
  NativeStatus,
} from "../../src";
import Accounts, * as accounts from "../../src";

const account = "0x1111111111111111111111111111111111111111";
const to = "0x2222222222222222222222222222222222222222";
const owner: Hex = "0x3333333333333333333333333333333333333333";
const sessionId: Hex = `0x${"44".repeat(32)}`;
const genesisHash: Hex = `0x${"55".repeat(32)}`;
const digest: Hex = `0x${"66".repeat(32)}`;
const txHash: Hex = `0x${"77".repeat(32)}`;
const config = {
  format: "native-local",
  rpcUrl: "http://127.0.0.1:12345",
  deployment: { chainId: 31337, genesisHash },
  sessionId,
} as const;
const source = (
  options = "--via frames --max-fee 10000000",
  block = `send ${to} --value 7
batch (
  send ${to} --value 12
)`,
) => `load accounts
accounts:tx ${account} ${options} (
${block}
)`;
const intent: NativeIntent = {
  sessionId,
  account,
  calls: [
    { to, value: "7" },
    { to, value: "12" },
  ],
  maxFeeWei: "10000000",
};
let bundlerCalls = 0;
const unavailable = custom(
  {
    request: async () => {
      throw Error("Unexpected RPC or wallet access");
    },
  },
  { retryCount: 0 },
);
const options = {
  chainId: 31337,
  sender: owner,
  transports: { 31337: unavailable },
  bundlerTransports: {
    31337: custom(
      {
        request: async () => {
          bundlerCalls++;
          throw Error("Unexpected bundler access");
        },
      },
      { retryCount: 0 },
    ),
  },
};
async function actions(module: typeof Accounts, input = source()) {
  return new Interpreter(createEvml().use(module).registry, options).interpret(
    input,
  );
}

it("requires a local adapter before collecting native payments", async () => {
  await expect(actions(Accounts)).rejects.toThrow(/local Frames host/);
  expect(bundlerCalls).toBe(0);
});

it("collects ordinary batches in order as a payment from the session wallet", async () => {
  const result = await actions(accounts.nativeReader(config));
  expect(result).toMatchObject([
    {
      type: "module",
      module: "accounts",
      kind: "nativeFrames",
      chainId: 31337,
      from: account,
      data: intent,
      description: { requireReview: true },
    },
  ]);
  expect(bundlerCalls).toBe(0);
});

it("rejects ambiguous routes, ERC-4337 options, unsafe values and nonpayment actions before dispatch", async () => {
  const reader = accounts.nativeReader(config);
  for (const flags of [
    "",
    "--via 4337",
    "--via frames",
    "--via frames --max-fee 0",
    "--via frames --max-fee 10000000000000001",
    ...[
      "--signatures [0x12]",
      "--quote 0x12",
      "--sign-only false",
      "--via 4337",
      "--via frames",
      `--signers [${owner} ${owner}]`,
      `--signers [${owner} ${to}] --validator ${to}`,
    ].map((s) => `--via frames --max-fee 10000000 ${s}`),
  ]) {
    await expect(actions(reader, source(flags))).rejects.toThrow(
      /via|fee|Frames|Duplicate|signer|validator/i,
    );
  }
  for (const block of [
    "",
    `send ${zeroAddress} --value 1`,
    `send ${account} --value 1`,
    `send ${to} --value 0`,
    `send ${to} --value 1 --gas 50000`,
    `send ${to} --value 1 --nonce 0`,
    `send ${to} --value 1 --data 0x01`,
    "send --data 0x12 --value 1",
    `batch !(\n send ${to} --value 1\n)`,
    `accounts:tx ${account} --via frames --max-fee 10000000 (\n send ${to} --value 1\n)`,
    Array(9).fill(`send ${to} --value 1`).join("\n"),
  ]) {
    await expect(actions(reader, source(undefined, block))).rejects.toThrow();
  }
  expect(bundlerCalls).toBe(0);
});

it("refuses other hosts, disguised loopback names, credentials and wrong deployments", () => {
  for (const rpcUrl of [
    "http://localhost:9000",
    "http://127.1:9000",
    "https://127.0.0.1:9000",
    "http://127.0.0.1@outside.invalid",
    "http://user@127.0.0.1",
    "http://127.0.0.1/?token=leak",
  ]) {
    expect(() => accounts.nativeReader({ ...config, rpcUrl })).toThrow(
      /loopback/,
    );
  }
  expect(() => accounts.nativeReader({ ...config, sessionId: "0x" })).toThrow(
    /session/,
  );
});

const info: NativeInfo = {
  sessionId,
  genesisHash,
  account,
  profile: "kernel",
  revision: 5,
  nonce: "9",
  balance: "10000019",
  owners: [owner],
  threshold: 1,
};
const review: NativeReview = {
  intent,
  info,
  txHash,
  digest,
  signers: [owner],
  gasLimits: [
    { execution: "3100", state: "0" },
    { execution: "96900", state: "0" },
    { execution: "1000000", state: "500000" },
  ],
  execution: "success",
  priorityFee: "1",
};
const context: NativeContext = {
  format: "native-local",
  chainId: 31337,
  genesisHash,
  sessionId,
  payer: account,
  revision: 5,
  txHash,
};
const receipt: NativeReceipt = {
  context,
  status: "success",
  revision: 6,
  gasUsed: "41000",
  fee: "82000",
};
function service() {
  const state = {
    review: structuredClone(review),
    sessionHeader: sessionId,
    receipt: structuredClone(receipt),
    drop: false,
    refuse: false,
    redirect: false,
    requests: [] as {
      method: string;
      auth: string | null;
      params: unknown[];
    }[],
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { id, method, params } = await request.json();
      state.requests.push({
        method,
        auth: request.headers.get("authorization"),
        params,
      });
      if (state.redirect)
        return Response.redirect("http://127.0.0.1:12345/", 307);
      if (state.refuse && method === "native_commit")
        return new Response(null, { status: 403 });
      if (state.drop && method === "native_commit")
        return new Response(null, { status: 503 });
      const result = (
        {
          native_info: state.review.info,
          native_prepare: state.review,
          native_commit: state.receipt,
          native_receipt: state.receipt,
          eth_chainId: "0x7a69",
          eth_blockNumber: "0x5",
          eth_getBlockByNumber: {
            number: "0x5",
            slotNumber: "0x5",
            timestamp: "0x6b49d205",
            baseFeePerGas: "0x1",
          },
          eth_getCode: "0x6000",
          eth_getBalance: "0x989693",
          eth_getStorageAt: `0x${"00".repeat(32)}`,
          eth_call: "0x",
        } as Record<string, unknown>
      )[method];
      return Response.json(
        { jsonrpc: "2.0", id, result },
        { headers: { "X-Frames-Session": state.sessionHeader } },
      );
    },
  });
  const adapter: NativeAdapter = {
    config: { ...config, rpcUrl: server.url.href },
    token: "test-token",
  };
  const statuses: NativeStatus[] = [];
  return {
    state,
    adapter,
    statuses,
    [Symbol.dispose]() {
      server.stop(true);
    },
  };
}

it("binds a single reviewed action, authenticates only the commit and recovers a lost reply by lookup", async () => {
  using local = service();
  const { state, adapter, statuses } = local;
  state.drop = true;
  const host = accounts.createNativeHost(adapter, (s) => statuses.push(s));
  expect(host.config).not.toHaveProperty("token");
  const wallet = createWalletClient({ transport: unavailable, account: owner });
  const run = () =>
    createEvml()
      .use(host.module)
      .with(options)
      .script(source())
      .execute(wallet, {
        prepareChains: false,
        handlers: {
          async module(action, ctx) {
            const prepared = await host.prepare(action);
            expect(prepared).toEqual(review);
            host.approve(action, prepared.digest);
            const result = await ctx.approveReviewed!(action);
            expect(() => host.approve(action, digest)).toThrow();
            return result;
          },
        },
      });
  await run();
  expect(statuses).toEqual([
    { state: "submitting", context },
    { state: "included", context, receipt },
  ]);
  expect(state.requests.filter((r) => r.auth !== null)).toEqual([
    {
      method: "native_commit",
      auth: "Bearer test-token",
      params: [intent, digest],
    },
  ]);
  expect(state.requests.at(-1)).toEqual({
    method: "native_receipt",
    auth: null,
    params: [context],
  });
  expect(bundlerCalls).toBe(0);
});

it("refuses changed options, stale previews and foreign session receipts", async () => {
  using local = service();
  const { adapter, state } = local;
  const host = accounts.createNativeHost(adapter);
  const [action] = (await actions(host.module)) as ModuleAction<NativeIntent>[];
  for (const mutation of [
    { sessionId: digest },
    { maxFeeWei: "1" },
    { calls: [{ to, value: "7", data: "0x12" }] },
  ]) {
    await expect(
      host.prepare({ ...action, data: { ...intent, ...mutation } }),
    ).rejects.toThrow();
  }
  await host.prepare(action);
  expect(() => host.approve(structuredClone(action), digest)).toThrow();
  await host.prepare(action);
  expect(() => host.approve(action, txHash)).toThrow();
  const cancelled = new AbortController();
  await host.prepare(action, cancelled.signal);
  cancelled.abort();
  expect(() => host.approve(action, digest)).toThrow();
  await host.prepare(action);
  host.approve(action, digest);
  state.review.info.revision++;
  await expect(
    host.module.actions.nativeFrames.send(action, {
      reviewedAction: action,
    } as never),
  ).rejects.toThrow(/changed/);
  expect(state.requests.some((r) => r.method === "native_commit")).toBeFalse();
  state.receipt.context.sessionId = digest;
  await expect(accounts.recoverNative(adapter, context)).rejects.toThrow();
  state.redirect = true;
  await expect(host.prepare(action)).rejects.toThrow();
});

it("reports native eligibility separately from ERC-4337 on the session RPC", async () => {
  using local = service();
  const output: string[] = [];
  const reader = accounts.nativeReader(local.adapter.config);
  await new Interpreter(createEvml().use(reader).registry, {
    ...options,
    onOutput: (s) => output.push(s),
  }).interpret(`load accounts
print @accounts:inspect(${account})
print @accounts:inspect(${to})`);
  const first = JSON.parse(output[0]),
    second = JSON.parse(output[1]);
  expect(first).toMatchObject({
    verified: false,
    migration: {
      framesAvailable: true,
      native: { ...info, authority: "kernel-ecdsa" },
    },
  });
  expect(second.migration.framesAvailable).toBeFalse();
  expect(second.migration.blockers.join(" ")).toMatch(/session wallet/);
  expect(local.state.requests.every((r) => !r.auth)).toBeTrue();
});

it("refuses changed frame limits, authority, session and insufficient funds even when the preview succeeds", async () => {
  using local = service();
  const host = accounts.createNativeHost(local.adapter);
  const [action] = (await actions(host.module)) as ModuleAction[];
  for (const change of [
    { profile: "unknown" },
    { sessionId: txHash },
    { owners: [account] },
    { balance: "10000018" },
    { threshold: 2 },
  ] satisfies Partial<NativeInfo>[]) {
    local.state.review.info = { ...info, ...change };
    await expect(host.prepare(action)).rejects.toThrow();
  }
  local.state.review.info = info;
  local.state.review.gasLimits[1].execution = "1000000";
  await expect(host.prepare(action)).rejects.toThrow(/gas/);
});

it("checks two current owners or the installed Safe K1 signer for protected payments", async () => {
  using local = service();
  const host = accounts.createNativeHost(local.adapter);
  const validator = "0x4444444444444444444444444444444444444444";
  const third = "0x5555555555555555555555555555555555555555";
  const validatorSigner = "0x6666666666666666666666666666666666666666";
  const preview = local.state.review;
  preview.info = {
    ...info,
    profile: "protected",
    owners: [to, owner, third],
    threshold: 2,
    validator,
    validatorSigner,
  };
  preview.intent = { ...intent, validator };
  preview.signers = [validatorSigner];
  preview.gasLimits[2].execution = "2000000";
  const [k1] = (await actions(
    host.module,
    source(`--via frames --max-fee 10000000 --validator ${validator}`),
  )) as ModuleAction[];
  expect((await host.prepare(k1)).signers).toEqual([validatorSigner]);
  preview.signers = [owner];
  await expect(host.prepare(k1)).rejects.toThrow(/signer/);
  const [owners] = (await actions(
    host.module,
    source(`--via frames --max-fee 10000000 --signers [${owner} ${to}]`),
  )) as ModuleAction[];
  preview.intent = { ...intent, signers: [owner, to] };
  preview.signers = [owner, to];
  preview.gasLimits.unshift({ execution: "3100", state: "0" });
  preview.gasLimits[2].execution = "93800";
  expect((await host.prepare(owners)).signers).toEqual([owner, to]);
  preview.info.owners = [to, third, validatorSigner];
  await expect(host.prepare(owners)).rejects.toThrow(/signer/);
});

it("uses the qualified payer spelling in the recovery context after an included rollback", async () => {
  using local = service();
  const qualified = "0x52908400098527886E0F7030069857D2E4169EE7";
  const payer = "0x52908400098527886e0f7030069857d2e4169ee7";
  const host = accounts.createNativeHost(local.adapter, (s) =>
    local.statuses.push(s),
  );
  local.state.review.info.account = qualified;
  local.state.review.execution = "reverted";
  local.state.receipt.context.payer = qualified;
  local.state.receipt.status = "reverted";
  const action = host.module.actions.nativeFrames.create({
    chainId: 31337,
    from: payer,
    data: { ...intent, account: payer },
  });
  local.state.review.intent = action.data;
  await host.prepare(action);
  host.approve(action, digest);
  const sent: Hex[] = [];
  const send = () =>
    host.module.actions.nativeFrames.send(action, {
      onSent: (hash: Hex) => sent.push(hash),
      reviewedAction: action,
    } as never);
  await expect(send()).rejects.toThrow(RevertError);
  expect(sent).toEqual([txHash]);
  await expect(send()).rejects.toThrow(/approval/);
  expect(local.statuses[0].context.payer).toBe(qualified);
  expect(local.statuses[1].receipt?.fee).toBe("82000");
});

it("reports an explicit commit refusal or malformed receipt without treating it as a lost response", async () => {
  using local = service();
  const host = accounts.createNativeHost(local.adapter, (s) =>
    local.statuses.push(s),
  );
  const [action] = (await actions(host.module)) as ModuleAction<NativeIntent>[];
  const submit = async () => {
    await host.prepare(action);
    host.approve(action, digest);
    return host.module.actions.nativeFrames.send(action, {
      reviewedAction: action,
    } as never);
  };
  local.state.receipt.fee = "1";
  await expect(submit()).rejects.toThrow(/invalid.*receipt/i);
  local.state.refuse = true;
  await expect(submit()).rejects.toThrow(/refused/i);
  expect(local.statuses.at(-1)).toEqual({ context, state: "refused" });
  expect(
    local.state.requests.filter((r) => r.method === "native_receipt"),
  ).toEqual([]);
});

it("refuses inspection read from a different session reusing the same port", async () => {
  using local = service();
  local.state.sessionHeader = digest;
  const reader = accounts.nativeReader(local.adapter.config);
  await expect(
    actions(reader, `load accounts\nprint @accounts:inspect(${account})`),
  ).rejects.toThrow(/RPC failed/);
});

it("simulates a standalone unsigned payment with no credentials or persistent changes", async () => {
  using local = service();
  const reader = accounts.nativeReader(local.adapter.config);
  const script = createEvml()
    .use(reader, Sim)
    .with({
      chainId: 31337,
      transports: { 31337: http(local.adapter.config.rpcUrl) },
    })
    .script(source());
  const preview = await script.simulate();
  expect(preview.error).toBeUndefined();
  expect(preview.success).toBeTrue();
  expect(preview.logs.join(" ")).toMatch(/unsigned preview/i);
  expect(preview.logs.join(" ")).toContain(digest);
  expect(preview.actions).toMatchObject([
    { module: "accounts", kind: "nativeFrames", data: intent },
  ]);
  local.state.review.execution = "reverted";
  const rollback = await script.simulate();
  expect(rollback.success).toBeFalse();
  expect(rollback.error).toMatch(/rollback/i);
  local.state.review.info.revision++;
  const stale = await script.simulate();
  expect(stale.error).toMatch(/revision/i);
  expect(
    local.state.requests.filter((r) => r.method.startsWith("native_")),
  ).toEqual(
    Array(3).fill({ method: "native_prepare", params: [intent], auth: null }),
  );
  expect(local.state.requests.every((r) => !r.auth)).toBeTrue();
  expect(bundlerCalls).toBe(0);
});
