import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  type Action,
  BindingsSpace,
  type BlockExpressionNode,
  defineCommand,
  defineModule,
  isForkAction,
  isTransactionAction,
  isWalletAction,
  type NodesInterpreters,
} from "@evmcrispr/sdk";
import { failureDiagnostic } from "@evmcrispr/sdk/host";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import SafeProxy from "@safe-global/safe-smart-account/build/artifacts/contracts/proxies/SafeProxy.sol/SafeProxy.json";
import {
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  type Hex,
  parseAbi,
  toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type Safe from "../../src";
import {
  COMPATIBILITY_FALLBACK_HANDLER,
  FALLBACK_HANDLER_STORAGE_SLOT,
  isMultiSend,
  SAFE_SINGLETON,
} from "../../src/addresses";
import { interpretSafeBlock } from "../../src/utils";
import {
  exportSafeTransaction,
  importSafeTransaction,
} from "../../src/utils/offline";
import { safeAbi } from "../../src/utils/reads";
import {
  buildSafeTx,
  getSafeTxTypedData,
  hashSafeTx,
} from "../../src/utils/safeTx";
import { parseSafeSignable, signingBytes } from "../../src/utils/signables";

evml.use({ name: "safe", load: () => import("../../src/index") });
evml.use({ name: "http", load: () => import("../../../http/src") });
/** A command that turns its block's calls into another chain's. */
evml.use({
  name: "carrier",
  load: async () => ({
    default: defineModule({
      name: "carrier",
      commands: {
        on: {
          load: async () => ({
            default: defineCommand({
              name: "on",
              description: "Carries its block",
              args: [{ name: "block", type: "block" }],
              async run(_module, { block }, { interpreters }) {
                await interpreters.interpretNode(block, { carried: {} });
              },
            }),
          }),
        },
      },
      helpers: {},
    }),
  }),
} as never);
const safe = "0x1111111111111111111111111111111111111111";
const accounts = [1n, 2n, 3n].map((key) =>
  privateKeyToAccount(toHex(key, { size: 32 })),
);
const chainId = 31337; // No Safe service mapping: all commands must still work.
let threshold: bigint;
let nonce: bigint;
let version: string;
let approvals: Set<string>;
let parentOwners: `0x${string}`[] | undefined;
/** Safes other than `safe`, by lowercase address: owner Safes of it. */
let ownerSafes: Map<
  string,
  {
    owners: `0x${string}`[];
    threshold: bigint;
    nonce?: bigint;
    version?: string;
  }
>;
/** Contracts with code that are not Safes, by lowercase address. */
let notSafes: Set<string>;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
const transport = custom({
  async request({ method, params }) {
    if (method === "eth_chainId") return toHex(chainId);
    if (method === "eth_blockNumber") return "0x12";
    if (method === "eth_getBlockByNumber")
      return {
        number: "0x10",
        hash: `0x${"ab".repeat(32)}`,
        timestamp: "0x65000000",
      };
    // Every Safe is an official v1.5.0 proxy on the official singleton; a
    // contract in `notSafes` has code, but not a Safe's.
    const [address, slot] = params as [unknown, string?];
    const isSafe =
      typeof address === "string" &&
      (ownerSafes.has(address.toLowerCase()) || address.toLowerCase() === safe);
    if (
      method === "eth_getStorageAt" &&
      isSafe &&
      slot === FALLBACK_HANDLER_STORAGE_SLOT
    ) {
      const ownerVersion =
        ownerSafes.get(address.toLowerCase())?.version ?? version;
      return toHex(
        BigInt(
          ownerVersion === "1.5.0"
            ? COMPATIBILITY_FALLBACK_HANDLER
            : "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99",
        ),
        { size: 32 },
      );
    }
    if (method === "eth_getStorageAt")
      return isSafe && BigInt(slot ?? 1) === 0n
        ? toHex(BigInt(SAFE_SINGLETON), { size: 32 })
        : `0x${"0".repeat(64)}`;
    if (method === "eth_getCode")
      return isSafe
        ? SafeProxy.deployedBytecode
        : // Safe's v1.5.0 MultiSends, which batches go through.
          notSafes.has(String(address).toLowerCase()) ||
            isMultiSend("multiSend", address as `0x${string}`) ||
            isMultiSend("multiSendCallOnly", address as `0x${string}`)
          ? "0x60"
          : "0x";
    const [{ to, data }] = params as [{ to: string; data: Hex }];
    const other = ownerSafes.get(String(to).toLowerCase());
    if (method !== "eth_call") throw new Error(`Unexpected RPC ${method}`);
    const { functionName, args } = decodeFunctionData({ abi: safeAbi, data });
    const result = {
      VERSION: other?.version ?? version,
      approvedHashes: approvals.has(String(args?.[0]).toLowerCase()) ? 1n : 0n,
      nonce: other ? (other.nonce ?? 0n) : nonce,
      getThreshold: other ? other.threshold : threshold,
      // No module enabled on any of these Safes.
      getModulesPaginated: [[], "0x0000000000000000000000000000000000000001"],
      getOwners: other
        ? other.owners
        : (parentOwners ?? accounts.slice(0, 2).map((a) => a.address)),
    }[functionName as "VERSION"];
    if (result === undefined)
      throw new Error(`Unexpected call ${functionName}`);
    return encodeFunctionResult({ abi: safeAbi, functionName, result } as any);
  },
});

const run = async (script: string, signer = 0, wallet = true) => {
  const logs: string[] = [];
  const actions: Action[] = [];
  const interpreter = new Interpreter(evml.registry, {
    account: accounts[signer].address,
    transports: { [chainId]: transport },
    onLog: (message: string) => logs.push(message),
  });
  interpreter.switchChainId(chainId);
  await interpreter.interpret(
    `load safe\nload http\n${script}\n`,
    wallet
      ? async (action) => {
          actions.push(action);
          if (isWalletAction(action)) {
            const typed = JSON.parse(action.params[1] as string);
            return accounts[signer].signTypedData(typed);
          }
          return undefined;
        }
      : undefined,
  );
  const binding = (name: string) =>
    interpreter.getBinding(name, BindingsSpace.USER) as string;
  return { logs, actions, binding };
};
const execAbi = parseAbi([
  "function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)",
]);
const target = "0x3333333333333333333333333333333333333333";
const block = `(\n  exec ${target} ping()\n)`;
/** Flow 3, step 1: anyone prepares, no wallet. */
const prepare = async () =>
  (
    await run(`safe:propose-offline ${safe} ${block} => [$tx]`, 0, false)
  ).binding("$tx");
/** Flow 3, step 2: one owner adds a signature. */
const confirmOffline = async (json: string, signer: number) =>
  (
    await run(
      `safe:confirm-offline ${safe} ${JSON.stringify(json)} => [$out]`,
      signer,
    )
  ).binding("$out");

describe("Safe > flows without the Safe Transaction Service", () => {
  beforeEach(() => {
    threshold = 2n;
    nonce = 7n;
    version = "1.4.1";
    approvals = new Set();
    ownerSafes = new Map();
    notSafes = new Set();
    parentOwners = undefined;
    fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("HTTP is forbidden in local Safe commands"),
    );
  });
  afterEach(() => {
    const calls = fetchSpy.mock.calls.length;
    fetchSpy.mockRestore();
    expect(calls).toBe(0);
  });

  it("previews the same Safe proposal the wallet would sign without requesting a signature", async () => {
    const sender = accounts[0].address;
    const script = `load safe
safe:propose ${safe} (
  send ${target} --value 12
) --nonce 7`;
    const preview: Action[] = [];
    const interpreter = new Interpreter(evml.registry, {
      account: sender,
      chainId,
      transports: { [chainId]: transport },
    });
    interpreter.registerActionObserver((action) => preview.push(action));
    await interpreter.interpret(
      script,
      async (action) => {
        if (!isForkAction(action) || action.does !== "writeStorage")
          throw new Error("Unexpected request during simulation");
        approvals.add(sender.toLowerCase());
      },
      { simulation: true },
    );
    expect(preview).toHaveLength(1);
    const [request] = preview;
    if (!isWalletAction(request)) throw new Error("Expected a signing request");
    expect(request.method).toBe("eth_signTypedData_v4");
    expect(request.params[0]).toBe(sender);
    const typed = JSON.parse(String(request.params[1]));
    expect(typed.domain.verifyingContract).toBe(safe);
    expect(Number(typed.domain.chainId)).toBe(chainId);
    expect(typed.message.to).toBe(target);
    expect(BigInt(typed.message.value)).toBe(12n);
    expect(BigInt(typed.message.nonce)).toBe(7n);
    approvals.clear();
    const sent: Action[] = [];
    await expect(
      interpreter.interpret(script, async (action) => {
        sent.push(action);
        throw new Error("Stop before signing");
      }),
    ).rejects.toThrow();
    expect(sent).toEqual([request]);
  });

  it("reuses only the simulated confirmation bound to the signed variable", async () => {
    const sender = accounts[0].address;
    const interpreter = new Interpreter(evml.registry, {
      account: sender,
      chainId,
      transports: { [chainId]: transport },
    });
    const preview: Action[] = [];
    interpreter.registerActionObserver((action) => preview.push(action));
    let writes = 0;
    await interpreter.interpret(
      `load safe
safe:propose-offline ${safe} (
  send ${target} --value 12
) --nonce 7 => [$tx]
safe:confirm-offline ${safe} $tx => [$signed]
safe:propose ${safe} $signed
safe:propose ${safe} $tx`,
      async (action) => {
        if (!isForkAction(action) || action.does !== "writeStorage")
          throw new Error("Unexpected request during simulation");
        writes++;
        approvals.add(sender.toLowerCase());
      },
      { simulation: true },
    );
    expect(preview).toHaveLength(2);
    expect(writes).toBe(2);
  });

  it("preserves the outer Safe when a smart block fails before entering", async () => {
    const interpreter = new Interpreter(evml.registry, {
      account: accounts[0].address,
      transports: { [chainId]: transport },
    });
    interpreter.switchChainId(chainId);
    await interpreter.interpret("load safe");
    const module = interpreter.getModule("safe") as Safe;
    module.pushSafe(safe);
    await expect(
      interpretSafeBlock(
        module,
        target,
        { smart: true } as BlockExpressionNode,
        "safe:propose-offline",
        {} as NodesInterpreters,
        { salt: "0x12" },
      ),
    ).rejects.toThrow("--salt must be bytes32");
    expect(module.currentSafe).toBe(safe);
  });

  it("takes the new Safe owner from an earlier smart call", async () => {
    const { actions } = await run(`batch !(
  exec ${target} "read() returns (address)" -> [$owner]
  safe:add-owner $owner --threshold 1
)`);
    expect(actions).toMatchObject([
      {
        type: "smartBatch",
        plan: {
          steps: [
            { kind: "composable" },
            {
              kind: "composable",
              reads: [{ name: "owner", step: 0, word: 0 }],
            },
          ],
        },
      },
    ]);
  });

  it("reads the connected Safe's owners when the argument is omitted", async () => {
    ownerSafes.set(accounts[0].address.toLowerCase(), {
      owners: [accounts[2].address],
      threshold: 1n,
    });
    const { binding } = await run("set [$owner] @safe:owners()", 0, false);
    expect(binding("$owner")).toBe(accounts[2].address);
  });

  it("reads the explicitly named Safe instead of the connected account", async () => {
    ownerSafes.set(accounts[0].address.toLowerCase(), {
      owners: [accounts[2].address],
      threshold: 1n,
      nonce: 23n,
    });
    const { binding } = await run(
      `set [$owner] @safe:owners(${safe})`,
      0,
      false,
    );
    expect(binding("$owner")).toBe(accounts[0].address);
  });

  it("explains why a non-owner cannot complete a transaction by sending it", async () => {
    threshold = 1n;
    await expect(run(`safe:execute ${safe} ${block}`, 2)).rejects.toThrow(
      "is not an owner of this Safe",
    );
  });

  it("will not prepare a proposal after an untracked change to the Safe", async () => {
    threshold = 1n;
    const tx = buildSafeTx(
      [{ to: target, operation: 1, data: "0x12345678" }],
      nonce,
    );
    const json = exportSafeTransaction(chainId, safe, tx, []);
    await expect(
      run(
        `load carrier
carrier:on (
safe:execute ${safe} ${JSON.stringify(json)} --allow-delegate-call-to ${target}
safe:propose-offline ${safe} ${block} => [$next]
)`,
        0,
        false,
      ),
    ).rejects.toThrow("cannot be told before it runs");
  });

  it("follows its own executions in a block made into something else", async () => {
    threshold = 1n;
    const { binding, actions } = await run(
      `load carrier
carrier:on (
  safe:execute ${safe} ${block}
  safe:propose-offline ${safe} ${block} => [$next]
)`,
      0,
      false,
    );
    expect(actions).toEqual([]);
    expect(JSON.parse(binding("$next")).tx.nonce).toBe("8");
  });

  it("will not prepare a proposal after an execution it cannot run", async () => {
    threshold = 1n;
    const error = await run(
      `safe:execute ${safe} ${block}
safe:propose-offline ${safe} ${block} => [$next]`,
      0,
      false,
    ).then(
      () => undefined,
      (err) => err,
    );
    // These Safes answer requests, and no fork can be made of them.
    expect(failureDiagnostic(error)?.reason).toBe("missing-backend");
  });

  it("does not use a configured Safe service key while editing", async () => {
    const workspace = evml
      .with({ transports: { [chainId]: transport }, chainId })
      .workspace();
    await workspace.prewarm(`load safe
set $safe:serviceUrl "https://service.test"
set $safe:apiKey "preview-test"
set $delegates @safe:delegates(${safe})`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("flow 1: executes a threshold-one block directly", async () => {
    threshold = 1n;
    expect((await run(`safe:execute ${safe} ${block}`)).actions).toHaveLength(
      1,
    );
  });

  it("sets the execTransaction gas limit with --gas", async () => {
    threshold = 1n;
    const [action] = (await run(`safe:execute ${safe} ${block} --gas 1500000`))
      .actions;
    if (!isTransactionAction(action)) throw new Error("expected transaction");
    expect(action.gas).toBe(1_500_000n);
  });

  it("flow 3: prepares without a wallet, owners confirm in turn, anyone executes", async () => {
    const prepared = await prepare();
    expect(JSON.parse(prepared).tx.nonce).toBe("7");
    const second = await confirmOffline(await confirmOffline(prepared, 0), 1);
    expect(JSON.parse(second).signatures).toHaveLength(2);
    const { binding } = await run(
      `set $report @safe:verify(${safe} ${JSON.stringify(second)})`,
      0,
      false,
    );
    const report = JSON.parse(binding("$report"));
    expect(report.readiness).toBe("ready");
    expect(report.competing).toEqual([]);
    const executed = await run(
      `safe:execute ${safe} ${JSON.stringify(second)}`,
      2,
    );
    expect(executed.actions).toHaveLength(1);
    expect(isTransactionAction(executed.actions[0])).toBe(true);
  });

  it("flow 3: merges signatures collected in parallel", async () => {
    const prepared = await prepare();
    const [a, b] = [
      await confirmOffline(prepared, 0),
      await confirmOffline(prepared, 1),
    ];
    const { binding } = await run(
      `set $tx @safe:merge(${JSON.stringify(a)} ${JSON.stringify(b)})`,
      0,
      false,
    );
    const merged = binding("$tx");
    expect(JSON.parse(merged).signatures).toHaveLength(2);
    const [action] = (
      await run(`safe:execute ${safe} ${JSON.stringify(merged)}`, 2)
    ).actions;
    if (!isTransactionAction(action)) throw new Error("expected transaction");
    expect(
      (decodeFunctionData({ abi: execAbi, data: action.data! }).args[9] as Hex)
        .length,
    ).toBe(2 + 130 * 2);
  });

  it("flow 4: confirms on-chain once per owner, then an owner executes", async () => {
    const prepared = await prepare();
    const tx = importSafeTransaction(prepared, chainId, safe).tx;
    const [action] = (
      await run(`safe:confirm-onchain ${safe} ${JSON.stringify(prepared)}`)
    ).actions;
    if (!isTransactionAction(action)) throw new Error("expected transaction");
    expect(action.to).toBe(safe);
    expect(
      decodeFunctionData({
        abi: parseAbi(["function approveHash(bytes32)"]),
        data: action.data!,
      }).args[0],
    ).toBe(hashSafeTx(chainId, safe, tx));

    approvals.add(accounts[0].address.toLowerCase());
    const again = await run(
      `safe:confirm-onchain ${safe} ${JSON.stringify(prepared)}`,
    );
    expect(again.actions).toHaveLength(0);
    expect(again.logs.join("\n")).toContain("already confirmed");
    await expect(
      run(`safe:confirm-onchain ${safe} ${JSON.stringify(prepared)}`, 2),
    ).rejects.toThrow("not an owner");

    // Owner 1 executes: its own approval plus owner 0's on-chain one.
    const [exec] = (
      await run(`safe:execute ${safe} ${JSON.stringify(prepared)}`, 1)
    ).actions;
    if (!isTransactionAction(exec)) throw new Error("expected transaction");
    expect(exec.from).toBe(accounts[1].address);
    const signatures = decodeFunctionData({ abi: execAbi, data: exec.data! })
      .args[9] as Hex;
    for (const owner of [accounts[0], accounts[1]])
      expect(signatures.toLowerCase()).toContain(
        `${owner.address.slice(2).toLowerCase()}${"0".repeat(64)}01`,
      );
    // A non-owner executor adds nothing to one approval.
    approvals.clear();
    approvals.add(accounts[1].address.toLowerCase());
    await expect(run(`safe:execute ${safe} ${block}`, 2)).rejects.toThrow(
      "1 of 2",
    );

    nonce = 8n;
    await expect(
      run(`safe:confirm-onchain ${safe} ${JSON.stringify(prepared)}`),
    ).rejects.toThrow("already consumed");
  });

  it("flow 6: an owner of an owner Safe confirms with the same commands", async () => {
    const ownerSafe = "0x4444444444444444444444444444444444444444";
    // `safe` is owned by owner Safe B and owner 1; B is owned by owner 2.
    parentOwners = [ownerSafe, accounts[1].address];
    ownerSafes.set(ownerSafe, {
      owners: [accounts[2].address],
      threshold: 1n,
      nonce: 5n,
    });
    const prepared = await prepare();
    const signed = JSON.parse(await confirmOffline(prepared, 2));
    const payload = signingBytes(parseSafeSignable(prepared));
    // Owner 2's signature sits under owner Safe B, over B's SafeMessage of
    // the parent's payload (Safe 1.4.1: the preimage).
    expect(signed.signatures).toEqual([
      {
        type: "contract",
        owner: ownerSafe,
        message: payload,
        signatures: [expect.stringMatching(/^0x[0-9a-f]{130}$/)],
      },
    ]);

    // On-chain through B: B executes approveHash, sent by owner 2.
    const [action] = (
      await run(`safe:confirm-onchain ${safe} ${JSON.stringify(prepared)}`, 2)
    ).actions;
    if (!isTransactionAction(action)) throw new Error("expected transaction");
    expect(action.to).toBe(ownerSafe);
    const exec = decodeFunctionData({ abi: execAbi, data: action.data! });
    expect(exec.args[0]).toBe(safe);
    expect(
      decodeFunctionData({
        abi: parseAbi(["function approveHash(bytes32)"]),
        data: exec.args[2] as Hex,
      }).args[0],
    ).toBe(JSON.parse(prepared).safeTxHash);
    expect(exec.args[9]).toBe(
      `0x000000000000000000000000${accounts[2].address.slice(2).toLowerCase()}${"0".repeat(64)}01`,
    );

    // A B that needs more signatures cannot confirm on-chain alone.
    ownerSafes.get(ownerSafe)!.threshold = 2n;
    await expect(
      run(`safe:confirm-onchain ${safe} ${JSON.stringify(prepared)}`, 2),
    ).rejects.toThrow("needs more signatures than yours");
    // …but its owners still collect signatures offline.
    expect(
      JSON.parse(await confirmOffline(prepared, 2)).signatures,
    ).toHaveLength(1);
  });

  it("flow 6: an owner Safe's approval is reviewed by what it approves", async () => {
    const ownerSafe = "0x4444444444444444444444444444444444444444";
    const newOwner = "0x5555555555555555555555555555555555555555";
    parentOwners = [ownerSafe, accounts[1].address];
    ownerSafes.set(ownerSafe, {
      owners: [accounts[0].address, accounts[2].address],
      threshold: 2n,
      nonce: 5n,
    });
    // Anyone prepares `safe`'s transaction and owner Safe B's approval of it.
    const { binding } = await run(
      `safe:propose-offline ${safe} (
  safe:add-owner ${newOwner}
) => [$inner]
safe:propose-offline ${ownerSafe} (
  safe:confirm-onchain ${safe} $inner --allow-new-owners ${newOwner}
) => [$approval]`,
      0,
      false,
    );
    const inner = JSON.parse(binding("$inner"));
    const approval = JSON.parse(binding("$approval"));
    expect(approval.approves.map((a: any) => a.safeTxHash)).toEqual([
      inner.safeTxHash,
    ]);

    // B's owners review the owner change they approve, in a run of their own.
    const confirm = (json: unknown, allow = "") =>
      run(
        `safe:confirm-onchain ${ownerSafe} ${JSON.stringify(JSON.stringify(json))}${allow}`,
      );
    await expect(confirm(approval)).rejects.toThrow(
      `on Safe ${safe}: adds owner ${newOwner}`,
    );
    const [action] = (
      await confirm(approval, ` --allow-new-owners ${newOwner}`)
    ).actions;
    if (!isTransactionAction(action)) throw new Error("expected transaction");
    expect(action.to).toBe(ownerSafe);

    // Without the approved transaction, the bare hash blocks.
    const { approves: _, ...bare } = approval;
    await expect(confirm(bare)).rejects.toThrow(
      `--allow-approved-hashes ${inner.safeTxHash}`,
    );
    const report = JSON.parse(
      (
        await run(
          `set $report @safe:verify(${ownerSafe} ${JSON.stringify(JSON.stringify(approval))})`,
          0,
          false,
        )
      ).binding("$report"),
    );
    expect(report.verdict).toBe("blocked");
    expect(report.requires).toEqual([`--allow-new-owners ${newOwner}`]);
    expect(report.decodedCalls[0].decoded.approved).toMatchObject({
      safe,
      hash: inner.safeTxHash,
      decodedCalls: [
        { decoded: { signature: "addOwnerWithThreshold(address,uint256)" } },
      ],
    });
  });

  it("--hash stops a command whose transaction is not the expected one", async () => {
    const prepared = await prepare();
    const { safeTxHash } = JSON.parse(prepared);
    const other = `0x${"ab".repeat(32)}`;
    const json = JSON.stringify(prepared);
    // The expected hash changes nothing.
    expect(
      (
        await run(
          `safe:propose-offline ${safe} ${block} --hash ${safeTxHash} => [$tx]`,
          0,
          false,
        )
      ).binding("$tx"),
    ).toBe(prepared);
    expect(
      (await run(`safe:confirm-onchain ${safe} ${json} --hash ${safeTxHash}`))
        .actions,
    ).toHaveLength(1);
    // Another one stops every command that builds or takes the transaction,
    // before the wallet is asked for anything.
    threshold = 1n;
    for (const script of [
      `safe:propose-offline ${safe} ${block} --hash ${other} => [$tx]`,
      `safe:propose-offline ${safe} ${block} --nonce 8 --hash ${safeTxHash} => [$tx]`,
      `safe:propose-offline ${safe} cancel --nonce 7 --hash ${safeTxHash} => [$tx]`,
      `safe:propose-offline ${safe} "hello" --hash ${safeTxHash} => [$tx]`,
      `safe:confirm-offline ${safe} ${json} --hash ${other} => [$out]`,
      `safe:confirm-onchain ${safe} ${json} --hash ${other}`,
      `safe:confirm-onchain ${safe} ${block} --hash ${other}`,
      `safe:execute ${safe} ${block} --hash ${other}`,
      `safe:execute ${safe} ${json} --hash ${other}`,
    ]) {
      const actions: Action[] = [];
      await expect(
        run(script).then((r) => actions.push(...r.actions)),
      ).rejects.toThrow(
        /hashes to 0x[0-9a-f]{64}, not to the 0x[0-9a-f]{64} that --hash expects/,
      );
      expect(actions).toHaveLength(0);
    }
    expect(
      (await run(`safe:execute ${safe} ${block} --hash ${safeTxHash}`)).actions,
    ).toHaveLength(1);
  });

  it("confirms on-chain the transaction a command block composes", async () => {
    const prepared = JSON.parse(await prepare());
    const approved = async (script: string, signer = 0) => {
      const [action] = (await run(script, signer)).actions;
      if (!isTransactionAction(action)) throw new Error("expected transaction");
      expect(action.to).toBe(safe);
      return decodeFunctionData({
        abi: parseAbi(["function approveHash(bytes32)"]),
        data: action.data!,
      }).args[0];
    };
    // The same commands at the same nonce are the same transaction.
    expect(await approved(`safe:confirm-onchain ${safe} ${block}`)).toBe(
      prepared.safeTxHash,
    );
    const later = JSON.parse(
      (
        await run(
          `safe:propose-offline ${safe} ${block} --nonce 9 => [$tx]`,
          0,
          false,
        )
      ).binding("$tx"),
    );
    expect(later.safeTxHash).not.toBe(prepared.safeTxHash);
    expect(
      await approved(
        `safe:confirm-onchain ${safe} ${block} --nonce 9 --hash ${later.safeTxHash}`,
      ),
    ).toBe(later.safeTxHash);

    // It is reviewed like any other: an owner change needs its --allow-*.
    const newOwner = "0x5555555555555555555555555555555555555555";
    const addOwner = `(\n  safe:add-owner ${newOwner}\n)`;
    await expect(
      run(`safe:confirm-onchain ${safe} ${addOwner}`),
    ).rejects.toThrow(`adds owner ${newOwner}`);
    await approved(
      `safe:confirm-onchain ${safe} ${addOwner} --allow-new-owners ${newOwner}`,
    );
    await expect(
      run(`safe:confirm-onchain ${safe} ${block}`, 2),
    ).rejects.toThrow("not an owner");
    await expect(
      run(
        `safe:confirm-onchain ${safe} ${JSON.stringify(JSON.stringify(prepared))} --nonce 9`,
      ),
    ).rejects.toThrow("--nonce only applies to a command block");
  });

  it("what a nested confirm-onchain allows is not asked again around it", async () => {
    const ownerSafe = "0x4444444444444444444444444444444444444444";
    const newOwner = "0x5555555555555555555555555555555555555555";
    parentOwners = [ownerSafe, accounts[1].address];
    ownerSafes.set(ownerSafe, {
      owners: [accounts[0].address],
      threshold: 1n,
      nonce: 5n,
    });
    const nested = (allow = "") =>
      run(`safe:execute ${ownerSafe} (
  safe:confirm-onchain ${safe} (
    safe:add-owner ${newOwner}
  )${allow}
)`);
    // The owner change is allowed where it is confirmed, once.
    await expect(nested()).rejects.toThrow("safe:confirm-onchain refused");
    expect(
      (await nested(` --allow-new-owners ${newOwner}`)).actions,
    ).toHaveLength(1);
  });

  it("blocks an approveHash on a contract that only answers like a Safe", async () => {
    // It has code and answers every Safe view, but is no official proxy.
    const fake = "0x7777777777777777777777777777777777777777";
    notSafes.add(fake);
    const { binding } = await run(
      `safe:propose-offline ${fake} ${block} => [$inner]
safe:propose-offline ${safe} (
  exec ${fake} "approveHash(bytes32)" @http:json($inner "safeTxHash")
) => [$approval]`,
      0,
      false,
    );
    const inner = JSON.parse(binding("$inner"));
    const approval = JSON.parse(binding("$approval"));
    // The JSON carries a harmless transaction that hashes to the hash.
    const carried = JSON.stringify(
      JSON.stringify({ ...approval, approves: [inner] }),
    );
    const report = JSON.parse(
      (await run(`set $r @safe:verify(${safe} ${carried})`, 0, false)).binding(
        "$r",
      ),
    );
    expect(report.verdict).toBe("blocked");
    expect(report.requires).toEqual([
      `--allow-approved-hashes ${inner.safeTxHash}`,
    ]);
    expect(report.decodedCalls[0].decoded.status).toBe("unverified");
    expect(report.decodedCalls[0].decoded.approved).toBeUndefined();
    const checks = report.findings.map((f: any) => f.check);
    expect(checks).toContain("unverified-call");
    expect(
      report.findings.find((f: any) => f.check === "approved-hash").message,
    ).toContain(`on ${fake}, which is not a known Safe`);
  });

  it("an owner Safe approves a block-composed transaction, both hashes expected", async () => {
    const ownerSafe = "0x4444444444444444444444444444444444444444";
    const newOwner = "0x5555555555555555555555555555555555555555";
    parentOwners = [ownerSafe, accounts[1].address];
    ownerSafes.set(ownerSafe, {
      owners: [accounts[0].address, accounts[2].address],
      threshold: 2n,
      nonce: 5n,
    });
    // The long way: both transactions rebuilt offline to read their hashes.
    const long = await run(
      `safe:propose-offline ${safe} (
  safe:add-owner ${newOwner}
) --nonce 9 => [$inner]
safe:propose-offline ${ownerSafe} (
  safe:confirm-onchain ${safe} $inner --allow-new-owners ${newOwner}
) --nonce 61 => [$approval]`,
      0,
      false,
    );
    const inner = JSON.parse(long.binding("$inner"));
    const approval = JSON.parse(long.binding("$approval"));

    // One statement: the approved transaction is composed where it is
    // approved, and neither Safe's transaction may be another.
    const short = (innerHash: string, outerHash: string) =>
      run(
        `safe:propose-offline ${ownerSafe} (
  safe:confirm-onchain ${safe} (
    safe:add-owner ${newOwner}
  ) --nonce 9 --hash ${innerHash} --allow-new-owners ${newOwner}
) --nonce 61 --hash ${outerHash} => [$approval]`,
        0,
        false,
      );
    expect(
      JSON.parse(
        (await short(inner.safeTxHash, approval.safeTxHash)).binding(
          "$approval",
        ),
      ),
    ).toEqual(approval);
    await expect(
      short(approval.safeTxHash, approval.safeTxHash),
    ).rejects.toThrow(`hashes to ${inner.safeTxHash}`);
    await expect(short(inner.safeTxHash, inner.safeTxHash)).rejects.toThrow(
      `hashes to ${approval.safeTxHash}`,
    );
  });

  it("flow 6: follows owner Safes up to three levels and asks --via when ambiguous", async () => {
    const [b, c, d] = [
      "0x4444444444444444444444444444444444444444",
      "0x5555555555555555555555555555555555555555",
      "0x6666666666666666666666666666666666666666",
    ] as const;
    // safe ← B ← C ← owner 2
    parentOwners = [b, accounts[1].address];
    ownerSafes.set(b, { owners: [c], threshold: 1n });
    ownerSafes.set(c, { owners: [accounts[2].address], threshold: 1n });
    const prepared = await prepare();
    const signed = JSON.parse(await confirmOffline(prepared, 2));
    expect(signed.signatures[0]).toMatchObject({
      type: "contract",
      owner: b,
      signatures: [{ type: "contract", owner: c }],
    });

    // Owner 2 also owns D, another owner Safe of `safe`: the shortest route
    // wins.
    parentOwners = [b, d, accounts[1].address];
    ownerSafes.set(d, { owners: [accounts[2].address], threshold: 1n });
    expect(
      JSON.parse(await confirmOffline(prepared, 2)).signatures[0],
    ).toMatchObject({ type: "contract", owner: d });
    // Two routes of the same length are ambiguous until --via picks one.
    const e = "0x7777777777777777777777777777777777777777";
    parentOwners = [d, e, accounts[1].address];
    ownerSafes.set(e, { owners: [accounts[2].address], threshold: 1n });
    await expect(confirmOffline(prepared, 2)).rejects.toThrow(
      "several owner Safes",
    );
    const viaE = JSON.parse(
      (
        await run(
          `safe:confirm-offline ${safe} ${JSON.stringify(prepared)} --via ${e} => [$out]`,
          2,
        )
      ).binding("$out"),
    );
    expect(viaE.signatures[0]).toMatchObject({ type: "contract", owner: e });
    // Not an owner at any level.
    parentOwners = [accounts[1].address];
    await expect(confirmOffline(prepared, 2)).rejects.toThrow(
      "directly or through owner Safes",
    );
  });

  it("does not mistake an ambiguous proposal for a delegate proposal", async () => {
    const b = "0x4444444444444444444444444444444444444444";
    const c = "0x5555555555555555555555555555555555555555";
    parentOwners = [b, c];
    for (const owner of parentOwners)
      ownerSafes.set(owner, { owners: [accounts[2].address], threshold: 1n });
    await expect(run(`safe:propose ${safe} "Hello"`, 2)).rejects.toThrow(
      "several owner Safes",
    );
  });

  it("keeps both routes when two owners share a nested owner Safe", async () => {
    const b = "0x4444444444444444444444444444444444444444";
    const c = "0x5555555555555555555555555555555555555555";
    const common = "0x6666666666666666666666666666666666666666";
    parentOwners = [b, c];
    for (const owner of parentOwners)
      ownerSafes.set(owner, { owners: [common], threshold: 1n });
    ownerSafes.set(common, { owners: [accounts[2].address], threshold: 1n });
    const prepared = await prepare();
    await expect(confirmOffline(prepared, 2)).rejects.toThrow(
      "several owner Safes",
    );
    const via = await run(
      `safe:confirm-offline ${safe} ${JSON.stringify(prepared)} --via ${c} => [$out]`,
      2,
    );
    expect(JSON.parse(via.binding("$out")).signatures[0]).toMatchObject({
      owner: c,
      signatures: [{ owner: common }],
    });
  });

  it("refuses an incompatible owner Safe before asking it for a signature", async () => {
    const b = "0x4444444444444444444444444444444444444444";
    parentOwners = [b, accounts[1].address];
    ownerSafes.set(b, {
      owners: [accounts[2].address],
      threshold: 1n,
      version: "1.5.0",
    });
    await expect(confirmOffline(await prepare(), 2)).rejects.toThrow(
      "lacks the legacy EIP-1271 check",
    );
  });

  it("flow 7: owners sign a text message and read the dapp signature", async () => {
    const { binding } = await run(
      `safe:propose-offline ${safe} "I agree to the terms" => [$msg]`,
      0,
      false,
    );
    const unsigned = binding("$msg");
    expect(JSON.parse(unsigned).content).toBe("I agree to the terms");
    const signed = await confirmOffline(await confirmOffline(unsigned, 0), 1);
    const signature = (
      await run(
        `set $sig @safe:signature(${safe} ${JSON.stringify(signed)})`,
        0,
        false,
      )
    ).binding("$sig");
    expect(signature).toHaveLength(2 + 130 * 2);
    await expect(
      run(
        `safe:propose-offline ${safe} (
  exec ${target} ping()
  set $sig @safe:signature(${safe} ${JSON.stringify(signed)})
) => [$p]`,
        0,
        false,
      ),
    ).rejects.toThrow("batch");
    await expect(
      run(`set $sig @safe:signature(${safe} ${JSON.stringify(unsigned)})`),
    ).rejects.toThrow("not ready");
    await expect(
      run(`safe:execute ${safe} ${JSON.stringify(signed)}`),
    ).rejects.toThrow("@safe:signature");
    // Owners can also confirm a message on-chain: approveHash of its hash.
    const [approve] = (
      await run(`safe:confirm-onchain ${safe} ${JSON.stringify(signed)}`)
    ).actions;
    if (!isTransactionAction(approve)) throw new Error("expected transaction");
    expect(
      decodeFunctionData({
        abi: parseAbi(["function approveHash(bytes32)"]),
        data: approve.data!,
      }).args[0],
    ).toBe(JSON.parse(signed).safeMessageHash);
  });

  it("does not round a fractional rejection nonce or threshold approval", async () => {
    await expect(
      run(
        `safe:propose-offline ${safe} cancel --nonce @num(15 / 2) => [$r]`,
        0,
        false,
      ),
    ).rejects.toThrow("--nonce");
    await expect(
      run(
        `safe:confirm-onchain ${safe} (\n  safe:change-threshold 1\n) --allow-change-threshold-to @num(3 / 2)`,
      ),
    ).rejects.toThrow("--allow-change-threshold-to");
  });

  it("flow 9: prepares a rejection at a pending nonce", async () => {
    const rejection = JSON.parse(
      (
        await run(
          `safe:propose-offline ${safe} cancel --nonce 7 => [$r]`,
          0,
          false,
        )
      ).binding("$r"),
    );
    expect(rejection.tx).toMatchObject({
      to: safe,
      value: "0",
      data: "0x",
      operation: 0,
      nonce: "7",
    });
    // Quoted, "cancel" is just a text message.
    expect(
      JSON.parse(
        (
          await run(`safe:propose-offline ${safe} "cancel" => [$m]`, 0, false)
        ).binding("$m"),
      ).content,
    ).toBe("cancel");
    await expect(
      run(`safe:propose-offline ${safe} cancel => [$r]`, 0, false),
    ).rejects.toThrow("cancel needs --nonce");
    await expect(
      run(`safe:propose-offline ${safe} cancel --nonce 6 => [$r]`, 0, false),
    ).rejects.toThrow("already consumed");
  });

  it("flow 10: reviews JSON with no network access at all", async () => {
    const prepared = await prepare();
    const report = JSON.parse(
      (
        await run(
          `set $r @safe:verify(${safe} ${JSON.stringify(prepared)} no-rpc:true)`,
          0,
          false,
        )
      ).binding("$r"),
    );
    expect(report.readiness).toBe("unchecked");
    expect(report.hashes.safeTxHash).toBe(JSON.parse(prepared).safeTxHash);
    // Each fact once: the typed data carries the transaction.
    expect(Object.keys(report)).not.toContain("safeTransaction");
    expect(report.typedData.message.nonce).toBe(JSON.parse(prepared).tx.nonce);
  });

  it("logs the whole text of a message it signs, which its box would shorten", async () => {
    const text = `I agree to [these](terms): ${"lorem ipsum ".repeat(40)}and to pay`;
    const prepared = (
      await run(
        `safe:propose-offline ${safe} ${JSON.stringify(text)} => [$tx]`,
        0,
        false,
      )
    ).binding("$tx");
    const { logs } = await run(
      `safe:confirm-offline ${safe} ${JSON.stringify(prepared)} => [$out]`,
    );
    const said = logs.findIndex((line) => line.includes(JSON.stringify(text)));
    const asked = logs.findIndex((line) => line.includes("Waiting for wallet"));
    expect(said).toBeGreaterThanOrEqual(0);
    expect(asked).toBeGreaterThan(said);
  });

  it("rejects config variables and non-variable output destinations", async () => {
    for (const dest of ["$safe:apiKey", "literal"])
      await expect(
        run(`safe:propose-offline ${dest} ${safe} ${block}`, 0, false),
      ).rejects.toThrow();
  });

  it("rejects arguments a command does not accept", async () => {
    const prepared = JSON.stringify(await prepare());
    const hash = toHex(1n, { size: 32 });
    for (const [script, message] of [
      [
        `safe:propose-offline ${safe} ${hash} => [$x]`,
        "safe:propose-offline accepts",
      ],
      [
        `safe:propose-offline ${safe} ${prepared} --nonce 3 => [$x]`,
        "safe:propose-offline accepts",
      ],
      [`safe:confirm-offline ${safe} ${block} => [$x]`, "must be one of"],
      [
        `safe:confirm-offline ${safe} ${prepared} --message true => [$x]`,
        "--message only applies",
      ],
      [`safe:confirm-onchain ${safe} 7`, "safe:confirm-onchain accepts"],
      [`safe:execute ${safe} 7`, "safe:execute accepts"],
      [`safe:execute ${safe} "hello"`, "safe:execute accepts"],
      [
        `safe:propose ${safe} ${JSON.stringify(exportSafeTransaction(chainId, "0x4444444444444444444444444444444444444444", importSafeTransaction(JSON.parse(prepared), chainId, safe).tx, []))}`,
        "this JSON belongs to Safe",
      ],
      [`set $r @safe:verify(${safe} ${hash} no-rpc:true)`, "no-rpc:true needs"],
      [
        `safe:propose-offline ${safe} ${block} --nonce 1.5 => [$x]`,
        "--nonce takes a whole number",
      ],
      [`safe:propose-offline ${safe} '{"a":1}' => [$x]`, "unrecognized JSON"],
    ])
      await expect(run(script)).rejects.toThrow(message);
  });

  it("refuses to sign or execute risky transactions unless the reviewed values are allowed", async () => {
    const newOwner = accounts[2].address;
    // Authored in the script, propose-offline only warns.
    const risky = JSON.parse(
      (
        await run(
          `safe:propose-offline ${safe} (\n  exec ${safe} addOwnerWithThreshold(address,uint256) ${newOwner} 3\n  exec ${target} ping()\n) => [$tx]`,
          0,
          false,
        )
      ).binding("$tx"),
    );
    const json = JSON.stringify(JSON.stringify(risky));
    const needed = `--allow-new-owners ${newOwner} --allow-change-threshold-to 3`;
    // Reviewing someone else's transaction is gated.
    for (const command of [
      `safe:confirm-offline ${safe} ${json} => [$out]`,
      `safe:confirm-onchain ${safe} ${json}`,
      `safe:execute ${safe} ${json}`,
      // Allowing other values than the transaction's is no allowance.
      `safe:confirm-offline ${safe} ${json} --allow-new-owners ${target} --allow-change-threshold-to 3 => [$out]`,
    ])
      await expect(run(command)).rejects.toThrow(
        `calls[0].calls[0]: adds owner ${newOwner}`,
      );
    await expect(
      run(`safe:confirm-offline ${safe} ${json} => [$out]`),
    ).rejects.toThrow(`if intended, pass ${needed}`);
    const signed = await run(
      `safe:confirm-offline ${safe} ${json} --allow-new-owners [${newOwner}] --allow-change-threshold-to 3 => [$out]`,
    );
    // Allowed findings are not echoed: only a refusal is reported.
    expect(signed.logs.join("\n")).not.toContain("ALLOWED");
    // The verification report reaches the same verdict.
    const report = JSON.parse(
      (await run(`set $r @safe:verify(${safe} ${json})`, 0, false)).binding(
        "$r",
      ),
    );
    expect(report.verdict).toBe("blocked");
    expect(report.requires).toEqual([
      `--allow-new-owners ${newOwner}`,
      "--allow-change-threshold-to 3",
    ]);
  });

  it("rejects insufficient signatures, a stale nonce, non-owners, and legacy Safes", async () => {
    const json = await prepare();
    await expect(
      run(`safe:execute ${safe} ${JSON.stringify(json)}`, 2),
    ).rejects.toThrow("0 of 2");
    await expect(confirmOffline(json, 2)).rejects.toThrow("not an owner");
    nonce = 8n;
    await expect(
      run(`safe:execute ${safe} ${JSON.stringify(json)}`),
    ).rejects.toThrow("current on-chain nonce 8");
    version = "1.2.0";
    await expect(prepare()).rejects.toThrow("only Safe >=1.3.0");
  });

  it("rejects changed transaction data and JSON from another chain", async () => {
    const json = await prepare();
    const data = JSON.parse(json);
    data.tx.data = "0x";
    await expect(
      run(
        `set $r @safe:verify(${safe} ${JSON.stringify(JSON.stringify(data))})`,
      ),
    ).rejects.toThrow("safeTxHash mismatch");
    const message = JSON.parse(
      (
        await run(`safe:propose-offline ${safe} "hi" => [$m]`, 0, false)
      ).binding("$m"),
    );
    message.content = "bye";
    await expect(confirmOffline(JSON.stringify(message), 0)).rejects.toThrow(
      "content does not hash",
    );
    const imported = importSafeTransaction(json, chainId, safe);
    const otherChain = exportSafeTransaction(1, safe, imported.tx, []);
    await expect(confirmOffline(otherChain, 0)).rejects.toThrow("chainId");
  });

  it("signs smart-free blocks exactly like the transaction owners verified", async () => {
    const json = await prepare();
    const { tx } = importSafeTransaction(json, chainId, safe);
    const sig = await accounts[1].signTypedData(
      getSafeTxTypedData(chainId, safe, tx),
    );
    const merged = (
      await run(`set $t @safe:merge(${JSON.stringify(json)} ${sig})`, 0, false)
    ).binding("$t");
    const [action] = (
      await run(`safe:execute ${safe} ${JSON.stringify(merged)}`)
    ).actions;
    if (!isTransactionAction(action)) throw new Error("expected transaction");
    expect(
      decodeFunctionData({ abi: execAbi, data: action.data! }).args[2],
    ).toBe(tx.data);
  });
});
