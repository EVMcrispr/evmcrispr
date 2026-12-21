import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { type ActionHandlerCtx, createEvml } from "@evmcrispr/core";
import { createWorkerEvml } from "@evmcrispr/core/worker-client";
import type { ModuleAction } from "@evmcrispr/sdk";
import { COMPOSABLE_EXECUTOR_ADDRESS } from "@evmcrispr/sdk/onchain";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  type Account,
  type Address,
  createPublicClient,
  createWalletClient,
  custom,
  encodeFunctionData,
  type Hex,
  http,
  type PublicClient,
  parseAbi,
  parseEventLogs,
  recoverAddress,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import {
  entryPoint07Abi,
  entryPoint07Address,
  formatUserOperation,
  type RpcUserOperation,
  toPackedUserOperation,
} from "viem/account-abstraction";
import composable from "../../../../packages/test-utils/src/onchain/fixtures/erc8211.json";
import {
  installMockTarget,
  MOCK_TARGET_ADDRESS,
} from "../../../../packages/test-utils/src/onchain/install";
import { deploySafe7579 } from "../../../../packages/test-utils/src/onchain/safe7579";
import {
  deploySmartAccount,
  fixtureOwner,
} from "../../../../packages/test-utils/src/onchain/smart-account";
import Sim from "../../../sim/src";
import Accounts from "../../src";
import * as operations from "../../src/user-operation";
import { startAlto } from "../alto";

let node: LocalNode, rpc: PublicClient;
const chainId = 31337;
const wallet = (account: Account = fixtureOwner) =>
  createWalletClient({ transport: http(node.url), account });
const endpoint = { address: entryPoint07Address, abi: entryPoint07Abi };
let safe: Awaited<ReturnType<typeof deploySafe7579>>;
let kernel: Address, nexus: Address;
const recipient = "0x1111111111111111111111111111111111111111";
const first = { to: recipient, value: 17n } as const;
const second = { to: recipient, value: 23n } as const;
const revert = {
  to: MOCK_TARGET_ADDRESS,
  data: toFunctionSelector("revertingFunction()"),
};
const calls = [first, second];
beforeAll(async () => {
  node = await startNode(["--chain-id", String(chainId)]);
  rpc = createPublicClient({ transport: http(node.url), pollingInterval: 50 });
  await installMockTarget(rpc);
  safe = await deploySafe7579(rpc, wallet());
  kernel = (
    await deploySmartAccount(rpc, wallet(), "kernel", false, safe.entryPoint)
  ).address;
  nexus = (
    await deploySmartAccount(rpc, wallet(), "nexus", false, safe.entryPoint)
  ).address;
}, 20000);
afterAll(() => node?.kill());

// Only the bundler RPC is synthetic. Validation, execution and status logs all
// come from the deployed v0.7 EntryPoint and the account contracts.
function localBundler({
  chain = "0x7a69",
  point = entryPoint07Address as Address,
  gas = "0x7a120",
  returnedHash = undefined as unknown,
} = {}) {
  const pending: ReturnType<typeof toPackedUserOperation>[] = [];
  let transactionHash: Hex | undefined;
  const client = createPublicClient({
    transport: custom(
      {
        async request({ method, params }) {
          switch (method) {
            case "eth_chainId":
              return chain;
            case "eth_supportedEntryPoints":
              return [point];
            case "eth_estimateUserOperationGas":
              if (params[0].sender.toLowerCase() === kernel.toLowerCase())
                await recoverAddress({
                  hash: `0x${"22".repeat(32)}`,
                  signature: params[0].signature,
                });
              return {
                verificationGasLimit: gas,
                preVerificationGas: "0x186a0",
                callGasLimit: "0x61a80",
              };
            case "eth_sendUserOperation": {
              const packed = toPackedUserOperation(
                formatUserOperation(params[0] as RpcUserOperation),
              );
              pending.push(packed);
              return returnedHash !== undefined
                ? returnedHash
                : rpc.readContract({
                    ...endpoint,
                    functionName: "getUserOpHash",
                    args: [packed],
                  });
            }
            case "eth_getUserOperationReceipt":
              return transactionHash
                ? { receipt: { transactionHash }, success: true }
                : null;
            default:
              throw Error(method);
          }
        },
      },
      { retryCount: 0 },
    ),
  });
  async function mine() {
    transactionHash = await wallet().writeContract({
      ...endpoint,
      chain: null,
      account: fixtureOwner,
      functionName: "handleOps",
      args: [pending.splice(0), fixtureOwner.address],
      gas: 15000000n,
    });
    const receipt = await rpc.waitForTransactionReceipt({
      hash: transactionHash,
    });
    expect(receipt.status).toBe("success");
    return transactionHash;
  }
  return { client, mine };
}

function serveBundler(onSubmit?: () => void) {
  const bundler = localBundler();
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { id, method, params } = await req.json();
      if (method === "eth_sendUserOperation") onSubmit?.();
      const result = await bundler.client.request({ method, params });
      if (method === "eth_sendUserOperation") await bundler.mine();
      return Response.json({ jsonrpc: "2.0", id, result });
    },
  });
}

describe("EVML", () => {
  let snapshot: unknown;
  beforeEach(async () => {
    snapshot = await rpc.request({ method: "evm_snapshot" } as never);
  });
  afterEach(async () => {
    await rpc.request({ method: "evm_revert", params: [snapshot] } as never);
  });
  function script(src: string, output: string[] = [], logs: string[] = []) {
    const bundler = localBundler();
    return createEvml()
      .use(Accounts)
      .with({
        chainId,
        sender: recipient,
        transports: { [chainId]: http(node.url) },
        bundlerTransports: {
          [chainId]: custom(
            {
              async request(args) {
                const response = await bundler.client.request(args);
                if (args.method === "eth_sendUserOperation")
                  await bundler.mine();
                return response;
              },
            },
            { retryCount: 0 },
          ),
        },
        onOutput: (line) => output.push(line),
        onLog: (line) => logs.push(line),
      })
      .script(`load accounts\n${src}`);
  }

  it("generic delegation cannot approve a UserOperation", async () => {
    const source = `accounts:tx ${kernel} --via 4337 --sign-only true (
      send ${recipient}
    )`;
    await expect(
      script(source).execute(wallet(), {
        prepareChains: false,
        handlers: { module: (action, ctx) => ctx.next(action) },
      }),
    ).rejects.toThrow(/review/i);
    await expect(
      script(source).execute(wallet(), {
        prepareChains: false,
        handlers: {
          module: (action, ctx) =>
            ctx.approveReviewed!(structuredClone(action)),
        },
      }),
    ).rejects.toThrow(/review/i);
  });
  const forbidden = http("https://example.invalid/SECRET", {
    fetchFn: async () => new Response("failure", { status: 403 }),
    retryCount: 0,
  });

  it("inspection hides the read endpoint and payload on HTTP failure", async () => {
    const failure = await createEvml()
      .use(Accounts)
      .with({ chainId, transports: { [chainId]: forbidden } })
      .script(`load accounts\nprint @accounts:inspect(${kernel})`)
      .execute(wallet(), { prepareChains: false })
      .catch((error) => error);
    expect(/SECRET|Request body|example.invalid/.test(failure.message)).toBe(
      false,
    );
    expect(failure.message).toMatch(/eth_chainId/);
  });

  for (const [failureKind, transport] of [
    ["HTTP failure", forbidden],
    [
      "JSON-RPC rejection",
      http("https://example.invalid/SECRET", {
        fetchFn: async () =>
          Response.json({
            jsonrpc: "2.0",
            id: 1,
            error: { code: 4001, message: "Rejected" },
          }),
        retryCount: 0,
      }),
    ],
  ] as const) {
    it(`wallet reads and signing hide endpoints and payloads on ${failureKind}`, async () => {
      const op = await operations.prepareUserOperation(
        rpc,
        { chainId, account: kernel, calls },
        localBundler().client,
      );
      const owners = await operations.prepareUserOperation(
        rpc,
        {
          chainId,
          account: safe.address,
          calls,
          signers: safe.owners.slice(0, 2).map((o) => o.address),
        },
        localBundler().client,
      );
      const failing = createWalletClient({ transport });
      const injected = createWalletClient({ transport: http(node.url) });
      for (const method of [
        "getChainId",
        "getAddresses",
        "signMessage",
        "signTypedData",
      ] as const) {
        const client = { ...injected, [method]: failing[method] };
        const review = method === "signTypedData" ? owners : op;
        const failure = await operations
          .signUserOperation(rpc, review, client, fixtureOwner.address)
          .catch((error) => error);
        expect(
          /SECRET|Request body|example.invalid/.test(failure.message),
        ).toBe(false);
        expect(failure.message).toMatch(/wallet.*failed/i);
        expect(failure.cause).toBeUndefined();
      }
    });
  }

  it("keeps wallet refusals, held requests and cancellation distinguishable", async () => {
    const op = await operations.prepareUserOperation(
      rpc,
      { chainId, account: kernel, calls },
      localBundler().client,
    );
    for (const reason of [
      Object.assign(Error("Denied"), { code: 4001 }),
      Object.assign(Error("Held"), { name: "NotPassed" }),
      new DOMException("Aborted", "AbortError"),
    ]) {
      const client = wallet();
      client.signMessage = async () => {
        throw Error("unsafe wallet wrapper", { cause: reason });
      };
      const failure = await operations
        .signUserOperation(rpc, op, client, fixtureOwner.address)
        .catch((error) => error);
      expect(failure).toBe(reason);
    }
  });

  it("a combined endpoint failure never exposes its URL or request body", async () => {
    const host = createEvml()
      .use(Accounts)
      .with({
        chainId,
        transports: {
          [chainId]: forbidden,
        },
      });
    const source = `load accounts
    accounts:tx ${kernel} --via 4337 (
      send ${recipient}
    )`;
    const failure = await host
      .script(source)
      .execute(wallet(), { prepareChains: false })
      .catch((error) => error);
    expect(failure.message).not.toMatch(/SECRET|Request body|example.invalid/);
    expect(failure.message).toMatch(/eth_chainId/);
  });

  it("accounts:tx reviews one atomic operation, scopes both account names, and confirms the real bundle", async () => {
    const output: string[] = [];
    const src = `accounts:tx ${nexus} --via 4337 (
  batch (
    send ${recipient} --value 17
    send ${recipient} --value 23
  )
  send ${recipient} --data @abi.encodeCall("pair(address,address)" @me @sender)
)
print @me
print @sender`;

    const before = await rpc.getBalance({ address: recipient });
    await expect(
      script(src).execute(wallet(), { prepareChains: false }),
    ).rejects.toThrow(/review/i);
    const { executed } = await script(src, output).execute(wallet(), {
      prepareChains: false,
      handlers: {
        async module(action, ctx) {
          expect(await rpc.getBalance({ address: recipient })).toBe(before);
          const { steps, notes } = action.description;
          expect(steps.map((s) => s.call?.value)).toEqual([17n, 23n, 0n]);
          expect(steps[0].label).toMatch(/batch.*line 4/i);
          expect(steps[1].label).toMatch(/batch.*line 5/i);
          expect(steps[2].call?.data).toEqual(
            encodeFunctionData({
              abi: parseAbi(["function pair(address,address)"]),
              functionName: "pair",
              args: [nexus, nexus],
            }),
          );
          const review = notes.join(" ");
          expect(review).toMatch(/nexus-k1/);
          expect(review).toMatch(/payer.*wei/i);
          expect(review).toContain(fixtureOwner.address);
          expect(action.description.requireReview).toBe(true);
          return ctx.approveReviewed!(action);
        },
      },
    });
    expect(executed).toHaveLength(1);
    expect(executed[0].result).toMatchObject({
      status: "success",
      logs: [],
      transactionHash: expect.stringMatching(/^0x.{64}$/),
    });
    expect(await rpc.getBalance({ address: recipient })).toBe(before + 40n);

    expect(output.map((s) => s.toLowerCase())).toEqual([
      fixtureOwner.address.toLowerCase(),
      recipient,
    ]);
  });

  const approve = {
    prepareChains: false,
    handlers: {
      module: (action: ModuleAction, ctx: ActionHandlerCtx) =>
        ctx.approveReviewed!(action),
    },
  };
  it("runs the guide's two calls unchanged on all four signing routes", async () => {
    const guide = await Bun.file(
      new URL(
        "../../../../apps/evmcrispr-website/src/content/docs/guides/smart-accounts.md",
        import.meta.url,
      ),
    ).text();
    const source = guide
      .split("```evml\n")
      .find((block) => block.startsWith("load accounts\n"))
      ?.split("```")[0];
    expect(source).toBeDefined();
    const [alice, bob] = safe.owners;
    const routes = [
      [kernel, "", fixtureOwner],
      [nexus, "", fixtureOwner],
      [safe.address, `--validator ${safe.validator}`, safe.validatorSigner],
      [safe.address, `--signers [${alice.address} ${bob.address}]`, bob],
    ] as const;
    const server =
      process.env.EVMCRISPR_TEST_ALTO === "1"
        ? await startAlto(node)
        : serveBundler();
    try {
      const sdk = createEvml()
        .use(Accounts)
        .with({
          chainId,
          transports: { [chainId]: http(node.url) },
          bundlerTransports: {
            [chainId]: http(String(server.url), { retryCount: 0 }),
          },
        });
      for (const [account, options, signer] of routes) {
        const send = (extra: string, key: Account) =>
          sdk
            .script(
              source!
                .replace("0x1111111111111111111111111111111111111111", account)
                .replace("--via 4337", `--via 4337 ${options} ${extra}`),
            )
            .execute(wallet(key), approve);
        const first = "0x2222222222222222222222222222222222222222";
        const second = "0x3333333333333333333333333333333333333333";
        const balances = () =>
          Promise.all([
            rpc.getBalance({ address: first }),
            rpc.getBalance({ address: second }),
          ]);
        const [a, b] = await balances();
        let terms = "";
        if (signer === bob) {
          const { executed } = await send("--sign-only true", alice);
          const { signature, quote, maxFeeWei } = executed[0].result as {
            signature: Hex;
            quote: Hex;
            maxFeeWei: bigint;
          };
          terms = `--quote ${quote} --max-fee ${maxFeeWei} --signatures [${signature}]`;
          expect(await balances()).toEqual([a, b]);
        }
        const { executed } = await send(terms, signer);
        expect(executed).toHaveLength(1);
        const { transactionHash } = executed[0].result as {
          transactionHash: Hex;
        };
        const receipt = await rpc.getTransactionReceipt({
          hash: transactionHash,
        });
        const events = parseEventLogs({
          abi: entryPoint07Abi,
          eventName: "UserOperationEvent",
          logs: receipt.logs,
        });
        expect(events).toHaveLength(1);
        expect(events[0].address.toLowerCase()).toBe(
          entryPoint07Address.toLowerCase(),
        );
        expect(events[0].args.sender.toLowerCase()).toBe(account.toLowerCase());
        expect(events[0].args.success).toBe(true);
        expect(await balances()).toEqual([a + 17n, b + 23n]);
      }
    } finally {
      server.stop(true);
    }
  }, 60000);

  it("refuses a wrong wallet, missing validator, or incomplete Safe before approval", async () => {
    const [a, b] = safe.owners;
    for (const [account, opts, signer, reason] of [
      [kernel, "", b, /selected signer/],
      [nexus, "", b, /selected signer/],
      [safe.address, `--validator ${safe.validator}`, a, /selected signer/],
      [safe.address, `--validator ${recipient}`, a, /not installed/],
      [
        safe.address,
        `--signers [${a.address} ${b.address}]`,
        a,
        /other owners/,
      ],
    ] as const) {
      const src = `accounts:tx ${account} --via 4337 ${opts} (\n send ${recipient} --value 17\n)`;
      await expect(
        script(src).execute(wallet(signer), { prepareChains: false }),
      ).rejects.toThrow(reason);
    }
    expect(await rpc.getBalance({ address: recipient })).toBe(0n);
  });

  it("executes a single call from an initialized Safe7579 through its selected K1 validator", async () => {
    const source = `accounts:tx ${safe.address} --via 4337 --validator ${safe.validator} (
      send ${recipient} --value 17
    )`;
    await script(source).execute(wallet(safe.validatorSigner), approve);
    expect(await rpc.getBalance({ address: recipient })).toBe(17n);
  });
  it("accounts:tx exports only one signature and the second owner submits the same quote", async () => {
    const [a, b] = safe.owners;
    const src = (
      opts: string,
    ) => `accounts:tx ${safe.address} --via 4337 --signers [${a.address} ${b.address}] ${opts} (
    send ${recipient} --value 99
  )`;
    const logs: string[] = [];
    const { executed } = await script(
      src("--sign-only true"),
      [],
      logs,
    ).execute(wallet(a), approve);
    const result = executed[0].result as {
      signature: Hex;
      quote: Hex;
      maxFeeWei: bigint;
    };
    expect(result.signature).toMatch(/^0x.{130}$/);
    expect(logs.join(" ")).toContain(result.signature);
    expect(logs.join(" ")).toContain(result.quote);
    expect(logs.join(" ")).toContain(String(result.maxFeeWei));
    expect(await rpc.getBalance({ address: recipient })).toBe(0n);
    const terms = `--quote ${result.quote} --max-fee ${result.maxFeeWei} --signatures [${result.signature}]`;
    await expect(
      script(src(terms)).execute(wallet(a), approve),
    ).rejects.toThrow(/signature/i);
    await script(src(terms)).execute(wallet(b), approve);
    // The exact same quote is stale once the EntryPoint has consumed the nonce.
    await expect(
      script(src(terms)).execute(wallet(b), { prepareChains: false }),
    ).rejects.toThrow(/quote mismatch/i);
    expect(await rpc.getBalance({ address: recipient })).toBe(99n);
  });
  it("refuses Frames and mixed routes before review, signing, bundling or sending", async () => {
    const attempts: string[] = [];
    const refuse = (name: string): never => {
      attempts.push(name);
      throw Error("Unexpected route side effect");
    };
    const signing = wallet();
    signing.signMessage = async () => refuse("signMessage");
    signing.signTypedData = async () => refuse("signTypedData");
    signing.sendTransaction = async () => refuse("sendTransaction");
    const host = createEvml()
      .use(Accounts)
      .with({
        chainId,
        transports: {
          [chainId]: custom(
            {
              request: async ({ method, params }) => {
                if (method.startsWith("eth_send")) return refuse(method);
                return rpc.transport.request({ method, params });
              },
            },
            { retryCount: 0 },
          ),
        },
        bundlerTransports: {
          [chainId]: custom(
            { request: async ({ method }) => refuse(method) },
            { retryCount: 0 },
          ),
        },
      });
    for (const account of [kernel, nexus, safe.address]) {
      for (const options of [
        "--via frames",
        "--via frames --quote 0x12 --max-fee 42 --signatures [0x12]",
        "--via 4337 --via frames",
        "--via frames --via 4337",
      ]) {
        await expect(
          host
            .script(`load accounts
accounts:tx ${account} ${options} (
  send ${recipient} --value 17
)`)
            .execute(signing, {
              prepareChains: false,
              handlers: { module: () => refuse("review") },
            }),
        ).rejects.toThrow(
          /--via must be a number, got frames|Duplicate accounts:tx option/i,
        );
        expect(attempts).toEqual([]);
      }
    }
  });

  it("accounts:tx rejects unreviewable contexts before signing", async () => {
    for (const [command, error] of [
      [`accounts:tx ${kernel} (\n send ${recipient} \n)`, /via 4337/],
      [
        `accounts:tx ${kernel} --via 4337 (\n switch gnosis \n)`,
        /cannot be used/,
      ],
      [
        `accounts:tx ${kernel} --via 4337 (\n send ${recipient} --gas 12 \n)`,
        /context/,
      ],
      [
        `accounts:tx ${kernel} --via 4337 --sign-onyl true (\n send ${recipient} \n)`,
        /not defined/i,
      ],
      [
        `accounts:tx ${kernel} --via 4337 --via 123 (\n send ${recipient} \n)`,
        /duplicate|once/i,
      ],
      [
        `accounts:tx ${kernel} --via 4337 --validator ${recipient} (\n send ${recipient} \n)`,
        /validator/i,
      ],
      [
        `accounts:tx ${kernel} --via 4337 --max-fee 1 (\n send ${recipient} \n)`,
        /fee ceiling/i,
      ],
      [
        `accounts:tx ${kernel} --via 4337 (\n batch !(\n send ${recipient} \n) \n)`,
        /not deployed/i,
      ],
    ] as const)
      await expect(script(command).execute(wallet(), approve)).rejects.toThrow(
        error,
      );
  });
  it("accounts:tx previews account execution on the fork without a wallet, bundler or real effects", async () => {
    const preview = await createEvml()
      .use(Accounts, Sim)
      .with({ chainId, transports: { [chainId]: http(node.url) } })
      .script(`load accounts
 accounts:tx ${kernel} --via 4337 (
  send ${recipient} --value 17
 )
 print @balance(ETH ${recipient})`)
      .simulate({ using: "ethereumjs" });
    expect(preview.error).toBeUndefined();
    expect(preview.logs.join(" ")).toMatch(/execution.only/i);
    expect(preview.logs).toContain("17");
    expect(await rpc.getBalance({ address: recipient })).toBe(0n);
  });

  it("CLI requires approval of the exact review and uses host-only bundler configuration", async () => {
    const server = serveBundler();
    try {
      const run = async (terms = "", ...args: string[]) => {
        const child = Bun.spawn(
          [
            "bun",
            `${import.meta.dir}/../../../../packages/cli/src/bin.ts`,
            "run",
            "-",
            "--experimental",
            "--account",
            fixtureOwner.address,
            "--wallet-rpc",
            node.url,
            ...args,
          ],
          {
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
            env: {
              ...process.env,
              EVMCRISPR_DEFAULT_CHAIN_ID: "31337",
              EVMCRISPR_RPC_URL_31337: node.url,
              EVMCRISPR_BUNDLER_URL_31337: `${server.url}secret`,
            },
          },
        );
        child.stdin.write(`load accounts
accounts:tx ${kernel} --via 4337 --sign-only true ${terms} (
  send ${recipient} --value 99
)`);
        child.stdin.end();
        const stderr = await new Response(child.stderr).text();
        return { stderr, exit: await child.exited };
      };
      const first = await run();
      expect(first.exit).toBe(1);
      expect(first.stderr).toMatch(/--approve-user-op 0x[a-f0-9]{64}/);
      expect(first.stderr).not.toContain("secret");
      const terms = first.stderr.match(/--quote 0x[a-f0-9]+ --max-fee \d+/)![0];
      const approval = first.stderr.match(
        /--approve-user-op (0x[a-f0-9]{64})/,
      )![1];
      const signed = await run(terms, "--approve-user-op", approval);
      expect(signed.stderr).toMatch(/--signatures \[0x[a-f0-9]{130}\]/i);
      expect(signed.exit).toBe(0);
    } finally {
      server.stop(true);
    }
  });

  it("accounts:tx uses the same host bundler across a worker, with executor checks before and after review", async () => {
    let submissions = 0;
    const server = serveBundler(() => submissions++);
    const host = createWorkerEvml(
      () => new Worker(new URL("../worker.ts", import.meta.url).href),
      {
        chainId,
        modules: [Accounts],
        rpcUrls: { [chainId]: node.url },
        bundlerUrls: { [chainId]: String(server.url) },
      },
    );

    try {
      const code = (bytes: string) =>
        rpc.request({
          method: "anvil_setCode",
          params: [COMPOSABLE_EXECUTOR_ADDRESS, bytes],
        } as never);
      await code(composable.executor);
      const smart = await deploySmartAccount(
        rpc,
        wallet(),
        "kernel",
        true,
        safe.entryPoint,
      );
      const source = (address: Address) =>
        host.script(`load accounts
 accounts:tx ${address} --via 4337 (
  batch !(
    exec ${recipient} "approve(address,uint256)" ${recipient} 123 --value 5
    exec ${recipient} "approve(address,uint256)" ${recipient} ${MOCK_TARGET_ADDRESS}::!{getValue()(uint256)}
    exec ${recipient} "sample()" --value ${MOCK_TARGET_ADDRESS}::!{getValue()(uint256)}
    send ${recipient} --value 6
  )
 )`);
      await expect(source(kernel).execute(wallet(), approve)).rejects.toThrow(
        /installed/,
      );
      await expect(
        source(smart.address).execute(wallet(), {
          prepareChains: false,
          handlers: {
            async module(action, ctx) {
              const notes = action.description.notes.join("\n");
              expect(notes).toContain(`${recipient} · 5 wei`);
              expect(notes).toContain(`${recipient} · runtime value`);
              expect(notes).toContain(`${recipient} · 6 wei`);
              await code("0x00");
              return ctx.approveReviewed!(action);
            },
          },
        }),
      ).rejects.toThrow(/bytecode/i);
      await code(composable.executor);
      const signing = wallet();
      const signMessage = signing.signMessage;
      signing.signMessage = async (args) => {
        const signature = await signMessage(args);
        await code("0x00");
        return signature;
      };
      const failure = await source(smart.address)
        .execute(signing, approve)
        .catch((error) => error);
      expect(submissions).toBe(0);
      expect(failure.message).toMatch(/bytecode/i);
      await code(composable.executor);
      const before = await rpc.getBalance({ address: recipient });
      await source(smart.address).execute(wallet(), {
        prepareChains: false,
        handlers: {
          module(action, ctx) {
            const approvals = action.description.notes.filter(
              (note) =>
                note.startsWith("Smart batch") && note.includes("0x095ea7b3"),
            );
            const spender = `0x${"0".repeat(24)}${recipient.slice(2)}`;
            expect(approvals[0]).toContain(
              `fixed bytes ${spender}${"0".repeat(62)}7b`,
            );
            expect(approvals[1]).toContain(spender);
            expect(approvals[1]).toContain("runtime argument");
            return ctx.approveReviewed!(action);
          },
        },
      });
      expect(submissions).toBe(1);
      expect(await rpc.getBalance({ address: recipient })).toBe(before + 53n);
    } finally {
      server.stop(true);
      host.terminate();
    }
  });
  it("accounts:tx keeps bundler URLs and signed request bodies out of errors", async () => {
    const failed = createEvml()
      .use(Accounts)
      .with({
        chainId,
        transports: { [chainId]: http(node.url) },
        bundlerTransports: {
          [chainId]: custom(
            {
              async request() {
                throw Error("secret");
              },
            },
            { retryCount: 0 },
          ),
        },
      })
      .script(`load accounts
 accounts:tx ${kernel} --via 4337 (
  send ${recipient}
 )`);
    await expect(failed.execute(wallet(), approve)).rejects.toThrow(
      /bundler.*eth_chainId$/i,
    );
  });
  it("accounts:tx sign-only never simulates transfers", async () => {
    const preview = await createEvml()
      .use(Accounts, Sim)
      .with({ chainId, transports: { [chainId]: http(node.url) } })
      .script(`load accounts
 set $before @balance(ETH ${recipient})
 accounts:tx ${kernel} --via 4337 --sign-only true (
  send ${recipient} --value 17
 )
 sim:expect @bool(@balance(ETH ${recipient}) == $before)`)
      .simulate({ using: "ethereumjs" });
    expect(preview.error).toBeUndefined();
    expect(preview.logs.join(" ")).toMatch(/sign.only/i);
  });
  it("accounts:tx refuses control flow that could pass unsent calls to an outer loop", async () => {
    const source = `loop $i of [1] (
   accounts:tx ${kernel} --via 4337 (
     send ${recipient}
     loop break
   )
 )`;
    await expect(
      script(source).execute(wallet(), {
        prepareChains: false,
        handlers: {
          async transaction() {
            throw Error("escaped transaction");
          },
        },
      }),
    ).rejects.toThrow(/cannot.*accounts:tx/);
  });
  it("accounts:tx rejects event captures on the bundle before dispatch", async () => {
    const src = `accounts:tx ${kernel} --via 4337 (
  send ${recipient}
 ) -> Transfer(address indexed,uint) [_ $amount]`;
    await expect(
      script(src).execute(wallet(), { prepareChains: false }),
    ).rejects.toThrow(/event captures/i);
  });
  it("a combined host RPC never retries a submission after an ambiguous error", async () => {
    let sends = 0;
    const bundler = localBundler();
    const combined = custom(
      {
        async request(args) {
          if (args.method === "eth_sendUserOperation") {
            sends++;
            throw Error("secret signed body");
          }
          if (
            [
              "eth_estimateUserOperationGas",
              "eth_supportedEntryPoints",
            ].includes(args.method)
          )
            return bundler.client.request(args);
          return rpc.request(args);
        },
      },
      { retryCount: 1, retryDelay: 1 },
    );
    const host = createEvml()
      .use(Accounts)
      .with({ chainId, transports: { [chainId]: combined } });
    await expect(
      host
        .script(`load accounts
 accounts:tx ${kernel} --via 4337 (
  send ${recipient}
 )`)
        .execute(wallet(), approve),
    ).rejects.toThrow(/status unknown.*0x[0-9a-f]{64} before retrying$/i);
    expect(sends).toBe(1);
  });
});

it("quotes exact self-paid gas and previews execution without sending or consuming a nonce", async () => {
  const bundler = localBundler().client;
  const request = { chainId, account: kernel, calls };
  const op = await operations.prepareUserOperation(rpc, request, bundler);
  expect(op.profile.authority).toBe("kernel-ecdsa");
  expect(op.payer.toLowerCase()).toBe(kernel.toLowerCase());
  expect(op.signers).toEqual([fixtureOwner.address]);
  expect(op.maxFeeWei).toBe(1000000n * op.operation.maxFeePerGas);
  expect(op.operation.nonce).toBe(0n);
  expect(op.operation.signature).toBe("0x");
  await operations.previewExecution(rpc, request);
  expect(await rpc.getBalance({ address: recipient })).toBe(0n);
  await expect(
    operations.previewExecution(rpc, { ...request, calls: [first, revert] }),
  ).rejects.toThrow();
  const imported = await operations.prepareUserOperation(
    rpc,
    { ...request, quote: op.quote, maxFeeWei: op.maxFeeWei },
    bundler,
  );
  expect(imported).toEqual(op);
  await expect(
    operations.prepareUserOperation(
      rpc,
      { ...request, quote: op.quote, maxFeeWei: op.maxFeeWei - 1n },
      bundler,
    ),
  ).rejects.toThrow(/fee/i);
  await expect(
    operations.prepareUserOperation(
      rpc,
      {
        ...request,
        calls: [second, first],
        quote: op.quote,
        maxFeeWei: op.maxFeeWei,
      },
      bundler,
    ),
  ).rejects.toThrow(/quote/i);
});
it("refuses unsupported bundlers and malformed gas before review", async () => {
  const request = { chainId, account: kernel, calls };
  for (const options of [
    { chain: "0x1" },
    { point: zeroAddress },
    { gas: "0x0" },
    { gas: "0x10000000000000000000000000000000" },
    { gas: "-1" },
  ]) {
    await expect(
      operations.prepareUserOperation(
        rpc,
        request,
        localBundler(options).client,
      ),
    ).rejects.toThrow(/chain|EntryPoint|gas/i);
  }
});

it("requires distinct authorized signers and refuses incomplete, duplicate or wrong signatures", async () => {
  const { client } = localBundler();
  const [a, b] = safe.owners.map((owner) => owner.address);
  const request = { chainId, account: safe.address, calls };
  for (const signers of [undefined, [a], [a, a], [a, zeroAddress]])
    await expect(
      operations.prepareUserOperation(rpc, { ...request, signers }, client),
    ).rejects.toThrow(/signers/i);
  const op = await operations.prepareUserOperation(
    rpc,
    { ...request, signers: [a, b] },
    client,
  );
  await expect(
    operations.signUserOperation(rpc, op, wallet(safe.owners[2]), a),
  ).rejects.toThrow(/wallet/i);
  const sig = await operations.signUserOperation(rpc, op, wallet(), a);
  const wrong = await safe.owners[1].signMessage({
    message: { raw: op.userOpHash },
  });
  for (const signatures of [[sig], [sig, sig], [sig, wrong]])
    await expect(
      operations.sendUserOperation(rpc, op, signatures, client),
    ).rejects.toThrow(/signature/i);
});

it("reports the reviewed hash when submission returns malformed data", async () => {
  const op = await operations.prepareUserOperation(
    rpc,
    { chainId, account: kernel, calls },
    localBundler().client,
  );
  const sig = await operations.signUserOperation(
    rpc,
    op,
    wallet(),
    fixtureOwner.address,
  );
  for (const returnedHash of [null, {}, 123, "invalid"]) {
    const { client } = localBundler({ returnedHash });
    await expect(
      operations.sendUserOperation(rpc, op, [sig], client),
    ).rejects.toThrow(`status unknown. Check ${op.userOpHash} before retrying`);
  }
});

it("checks reviewed fields, cancellation and the returned hash", async () => {
  const { client } = localBundler({ returnedHash: `0x${"ab".repeat(32)}` });
  const op = await operations.prepareUserOperation(
    rpc,
    { chainId, account: kernel, calls },
    client,
  );
  const sign = (prepared: typeof op, signal?: AbortSignal) =>
    operations.signUserOperation(
      rpc,
      prepared,
      wallet(),
      fixtureOwner.address,
      signal,
    );
  const sig = await sign(op);
  await expect(sign(op, AbortSignal.abort())).rejects.toThrow();
  for (const altered of [
    { ...op, payer: zeroAddress },
    { ...op, maxFeeWei: 1n },
    { ...op, profile: { ...op.profile, implementation: zeroAddress } },
    { ...op, operation: { ...op.operation, callGasLimit: 2n } },
    { ...op, operation: { ...op.operation, paymaster: recipient } },
    { ...op, operation: { ...op.operation, callData: "0x" as const } },
  ]) {
    await expect(sign(altered)).rejects.toThrow(/review/i);
    await expect(
      operations.sendUserOperation(rpc, altered, [sig], client),
    ).rejects.toThrow(/review/i);
  }
  await expect(
    operations.sendUserOperation(rpc, op, [sig], client, AbortSignal.abort()),
  ).rejects.toThrow();
  await expect(
    operations.sendUserOperation(rpc, op, [sig], client),
  ).rejects.toThrow(/different hash/i);
});

for (const round of [0, 1]) {
  it(`authenticates all four routes, checks each outcome in a mixed bundle, round ${round + 1}`, async () => {
    const { client, mine } = localBundler();
    const owners = [safe.owners[0], safe.owners[2]];
    const routes = [
      { account: kernel, keys: [fixtureOwner] },
      { account: nexus, keys: [fixtureOwner] },
      { account: safe.address, keys: owners },
      {
        account: safe.address,
        validator: safe.validator,
        keys: [safe.validatorSigner],
      },
    ];
    const before = await rpc.getBalance({ address: recipient });
    const submitted = [];
    for (const [index, { account, validator, keys }] of routes.entries()) {
      const success = index % 2 === round;
      const request = {
        chainId,
        account,
        validator,
        calls: success ? calls : [first, revert],
        signers: keys.map((k) => k.address),
      };
      const prepared = await operations.prepareUserOperation(
        rpc,
        request,
        client,
      );
      const { quote, maxFeeWei } = prepared;
      const signatures: Hex[] = [];
      for (const key of keys) {
        const imported = await operations.prepareUserOperation(
          rpc,
          { ...request, quote, maxFeeWei },
          client,
        );
        signatures.push(
          await operations.signUserOperation(
            rpc,
            imported,
            wallet(key),
            key.address,
          ),
        );
      }
      expect(
        await operations.sendUserOperation(
          rpc,
          structuredClone(prepared),
          signatures,
          client,
        ),
      ).toBe(prepared.userOpHash);
      submitted.push({ prepared, signatures, success });
    }
    const transactionHash = await mine();
    expect(await rpc.getBalance({ address: recipient })).toBe(before + 80n);
    for (const { prepared, signatures, success } of submitted) {
      const receipt = operations.waitForUserOperation(rpc, prepared, client);
      if (success)
        expect((await receipt).transactionHash).toBe(transactionHash);
      else await expect(receipt).rejects.toThrow(/UserOperation reverted/);
      await expect(
        operations.sendUserOperation(rpc, prepared, signatures, client),
      ).rejects.toThrow(/nonce/);
    }
    const missing = await operations.prepareUserOperation(
      rpc,
      { chainId, account: kernel, calls },
      client,
    );
    await expect(
      operations.waitForUserOperation(rpc, missing, client),
    ).rejects.toThrow(/missing.*UserOperationEvent/i);
  });
}

it("binds the review to the original calls, signer selection, authority and fee limit", async () => {
  const { client } = localBundler();
  const [a, b, c] = safe.owners.map((owner) => owner.address);
  const request = { chainId, account: safe.address, calls, signers: [b, a] };
  const op = await operations.prepareUserOperation(rpc, request, client);
  const approved = { ...request, quote: op.quote, maxFeeWei: op.maxFeeWei };
  operations.assertReviewed(structuredClone(op), approved);
  for (const change of [
    { account: kernel },
    { chainId: 1 },
    { validator: safe.validator },
    { signers: [a, c] },
    { calls: [second, first] },
    { maxFeeWei: op.maxFeeWei - 1n },
    { quote: "0x" as const },
  ]) {
    expect(() =>
      operations.assertReviewed(op, { ...approved, ...change }),
    ).toThrow();
  }
  await expect(
    operations.prepareUserOperation(
      rpc,
      { ...request, quote: op.quote },
      client,
    ),
  ).rejects.toThrow(/ceiling/);
  await expect(
    operations.prepareUserOperation(
      rpc,
      { ...approved, signers: [a, c] },
      client,
    ),
  ).rejects.toThrow(/quote/i);
  const selected = {
    chainId,
    account: safe.address,
    calls,
    validator: safe.validator,
  };
  const validator = await operations.prepareUserOperation(
    rpc,
    selected,
    client,
  );
  expect(() =>
    operations.assertReviewed(validator, {
      chainId,
      account: safe.address,
      calls,
    }),
  ).toThrow();
  for (const field of [
    { from: kernel },
    { chainId: 1 },
    { fallbackGas: 2n },
    { rpcUrl: "http://localhost" },
    { operation: 1 as const },
  ]) {
    await expect(
      operations.prepareUserOperation(
        rpc,
        { ...request, calls: [{ ...first, ...field }] },
        client,
      ),
    ).rejects.toThrow();
  }
});

it("rejects a replaced receipt hash before polling and detects a pending operation timeout", async () => {
  const { client } = localBundler();
  const op = await operations.prepareUserOperation(
    rpc,
    { chainId, account: kernel, calls },
    client,
  );
  await expect(
    operations.waitForUserOperation(
      rpc,
      { ...op, userOpHash: `0x${"22".repeat(32)}` },
      client,
      { timeout: 10 },
    ),
  ).rejects.toThrow(/review/);
  await expect(
    operations.waitForUserOperation(rpc, op, client, { timeout: 10 }),
  ).rejects.toThrow(/timed out/i);
});

it("rechecks a Safe threshold change after a JSON-RPC owner signed the reviewed operation", async () => {
  const { client } = localBundler();
  const [a, b] = safe.owners.map((owner) => owner.address);
  const op = await operations.prepareUserOperation(
    rpc,
    { chainId, account: safe.address, calls, signers: [a, b] },
    client,
  );
  const injected = createWalletClient({ transport: http(node.url) });
  const sig = await operations.signUserOperation(rpc, op, injected, a);
  await safe.native({
    to: safe.address,
    data: encodeFunctionData({
      abi: parseAbi(["function changeThreshold(uint256)"]),
      functionName: "changeThreshold",
      args: [3n],
    }),
  });
  await expect(
    operations.signUserOperation(rpc, op, injected, b),
  ).rejects.toThrow(/signers/i);
  await expect(
    operations.sendUserOperation(rpc, op, [sig], client),
  ).rejects.toThrow(/signers/i);
});

async function includedKernel() {
  const { client, mine } = localBundler();
  const op = await operations.prepareUserOperation(
    rpc,
    { chainId, account: kernel, calls },
    client,
  );
  const signature = await operations.signUserOperation(
    rpc,
    op,
    wallet(),
    fixtureOwner.address,
  );
  await operations.sendUserOperation(rpc, op, [signature], client);
  return { op, hash: await mine() };
}

function locator(next: () => Promise<Hex | null>) {
  return createPublicClient({
    transport: custom(
      {
        async request({ method }) {
          if (method !== "eth_getUserOperationReceipt") throw Error(method);
          const transactionHash = await next();
          return transactionHash ? { receipt: { transactionHash } } : null;
        },
      },
      { retryCount: 0 },
    ),
  });
}

it("refreshes the bundler locator after an unavailable chain receipt and propagates other errors", async () => {
  const { op, hash } = await includedKernel();
  // The first transaction is unknown on Anvil (null receipt). The next
  // bundler lookup locates the actual inclusion, as after a re-bundle.
  const previous: Hex = `0x${"33".repeat(32)}`;
  const hashes = [previous, hash];
  const result = await operations.waitForUserOperation(
    rpc,
    op,
    locator(async () => hashes.shift() ?? null),
    { timeout: 1000 },
  );
  expect(result.transactionHash).toBe(hash);
  const failed = {
    ...rpc,
    async getTransactionReceipt() {
      throw Error("Provider unavailable");
    },
  };
  await expect(
    operations.waitForUserOperation(
      failed,
      op,
      locator(async () => hash),
      { timeout: 250 },
    ),
  ).rejects.toThrow("Provider unavailable");
});

it("discards a successful locator returned after the deadline", async () => {
  const { op, hash } = await includedKernel();
  const delayed = locator(async () => {
    await Bun.sleep(2000);
    return hash;
  });
  await expect(
    Promise.race([
      operations.waitForUserOperation(rpc, op, delayed, { timeout: 10 }),
      Bun.sleep(500),
    ]),
  ).rejects.toThrow(/timed out/i);
});

it("aborts during the chain receipt request and the polling interval", async () => {
  const { op, hash } = await includedKernel();
  const controller = new AbortController();
  const slow = {
    ...rpc,
    async getTransactionReceipt({ hash }: { hash: Hex }) {
      const result = await rpc.getTransactionReceipt({ hash });
      controller.abort(Error("Cancelled on chain"));
      await Bun.sleep(2000);
      return result;
    },
  };
  await expect(
    Promise.race([
      operations.waitForUserOperation(
        slow,
        op,
        locator(async () => hash),
        { signal: controller.signal },
      ),
      Bun.sleep(500),
    ]),
  ).rejects.toThrow("Cancelled on chain");
  const pending = new AbortController();
  const empty = locator(async () => {
    setTimeout(() => pending.abort(Error("Cancelled during poll")), 10);
    return null;
  });
  const waiting = operations.waitForUserOperation(
    { ...rpc, pollingInterval: 2000 },
    op,
    empty,
    { signal: pending.signal },
  );
  await expect(Promise.race([waiting, Bun.sleep(500)])).rejects.toThrow(
    "Cancelled during poll",
  );
});
