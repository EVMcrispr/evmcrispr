import { expect } from "bun:test";
import type { LocalNode } from "@evmcrispr/test-utils";
import type { ProofFrameRequest } from "@evmcrispr/viem-frames";
import {
  type Address,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  type Hex,
  http,
  padHex,
  parseAbi,
  parseEventLogs,
  type TransactionReceipt,
} from "viem";
import {
  type deploySmartAccount,
  fixtureOwner,
} from "../../../../packages/test-utils/src/onchain/smart-account";
import {
  context,
  draftOps,
  type ProofSigner,
  signed,
  signers,
} from "./treasury-fork";

const abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "event UserOperationEvent(bytes32 indexed userOpHash,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 actualGasCost,uint256 actualGasUsed)",
]);
const walletInterface = parseAbi([
  "function supportsApprovalMode(uint8) view returns (bool)",
  "function executionRoute() view returns (uint8)",
]);

export async function checkWalletInterface(
  node: LocalNode,
  wallet: Address,
  route: 0 | 1,
) {
  const client = createPublicClient({ transport: http(node.url) });
  const read = async (data: Hex) =>
    (await client.call({ to: wallet, data })).data;
  for (const mode of [0, 1, 2, 3, 4, 255]) {
    expect(
      await read(
        encodeFunctionData({
          abi: walletInterface,
          functionName: "supportsApprovalMode",
          args: [mode],
        }),
      ),
    ).toBe(padHex(mode === 3 ? "0x01" : "0x00"));
  }
  expect(
    await read(
      encodeFunctionData({
        abi: walletInterface,
        functionName: "executionRoute",
      }),
    ),
  ).toBe(padHex(route ? "0x01" : "0x00"));
}

// A plain Safe can accept an unknown selector and return empty bytes.
export async function checkNoDiscovery(node: LocalNode, wallet: Address) {
  const sim = await context(wallet, node.url);
  for (const data of [
    encodeFunctionData({
      abi: walletInterface,
      functionName: "executionRoute",
    }),
    encodeFunctionData({
      abi: walletInterface,
      functionName: "supportsApprovalMode",
      args: [3],
    }),
  ]) {
    const result = await sim.call({
      caller: fixtureOwner.address,
      to: wallet,
      data,
      value: 0n,
      gas: 300000n,
      isStatic: true,
    });
    expect(result.success && result.returnData !== "0x").toBe(false);
  }
}

export const first = padHex("0xbeef", { size: 20 });
export const second = padHex("0xdead", { size: 20 });
export const transfers = (amount = 12n) => [
  { to: first, value: 7n },
  { to: second, value: amount },
];
export const maxFeeWei = 10n ** 16n;
export function nativeFork(
  node: LocalNode,
  account: Awaited<ReturnType<typeof deploySmartAccount>>,
) {
  const transport = http(node.url);
  const client = createPublicClient({
    transport,
    pollingInterval: 10,
  });
  const owner = createWalletClient({ transport, account: fixtureOwner });
  const anvil = createTestClient({ transport, mode: "anvil" });
  const wallet = account.address;
  const check = nativeVerification(node, wallet, [fixtureOwner, ...signers]);
  const submit = async (
    actions: Parameters<typeof account.submitUserOperation>[0],
    valid = true,
  ) => {
    const { transactionHash: hash, userOpHash } =
      await account.submitUserOperation(actions, valid);
    const receipt = await client.waitForTransactionReceipt({ hash });
    return operationResult(
      receipt,
      account.entryPoint,
      wallet,
      userOpHash,
      valid,
    );
  };
  return {
    account,
    anvil: {
      snapshot: anvil.snapshot,
      revert: anvil.revert,
      setCode: anvil.setCode,
    },
    assertCalls: (logs: Parameters<typeof assertNativeCalls>[1], ok: boolean) =>
      assertNativeCalls(wallet, logs, ok),
    check,
    client: {
      transport: client.transport,
      getStorageAt: client.getStorageAt,
      getCode: client.getCode,
      getBalance: client.getBalance,
      getTransactionCount: client.getTransactionCount,
      readContract: client.readContract,
      waitForTransactionReceipt: client.waitForTransactionReceipt,
    },
    owner: { deployContract: owner.deployContract },
    submit,
    wallet,
  };
}

export function nativeVerification(
  node: LocalNode,
  wallet: Address,
  keys: readonly ProofSigner[],
) {
  return async (
    req: ProofFrameRequest,
    ok: boolean | "unhandled",
    to = wallet,
    caller = padHex("0xaa", { size: 20 }),
  ) => {
    const { proofs, request: snapshot } = await signed(req, keys);
    const sim = await context(wallet, node.url);
    if (snapshot.chainId !== BigInt(sim.chainId)) throw Error("Wrong chain");
    if (snapshot.nonce !== (await sim.getNonce(wallet)))
      throw Error("Stale native nonce");
    const approvals: { address: Address; scope: bigint }[] = [];
    const ops = draftOps(snapshot, proofs, (address, scope) =>
      approvals.push({ address, scope }),
    );
    const frame = snapshot.frames[proofs.length];
    if (frame.mode !== 1) throw Error();
    expect(getAddress(snapshot.sender)).toBe(getAddress(wallet));
    if (ok) expect(getAddress(frame.target ?? wallet)).toBe(getAddress(to));
    const result = await sim.withOpcodes(ops, () =>
      sim.call({
        caller,
        to,
        data: frame.data,
        gas: frame.limits.execution - 100n,
        value: 0n,
        isStatic: true,
        schedule: "proof",
        observe: [0xb4, 0xaa],
      }),
    );
    // An unconfigured Safe fallback returns empty bytes without approving anything.
    expect(result.success).toBe(ok !== false);
    if (ok === "unhandled") {
      expect(result.returnData).toBe("0x");
      expect(result.steps).toEqual([]);
    }
    expect(approvals).toEqual(
      ok === true ? [{ address: getAddress(wallet), scope: 3n }] : [],
    );
    if (ok === true) {
      expect(result.returnData).toBe(padHex("0x03"));
      expect(
        result.steps?.map((step) => [step.opcode, getAddress(step.address)]),
      ).toEqual([
        ...proofs.map(() => [0xb4, getAddress(wallet)]),
        [0xaa, getAddress(wallet)],
      ]);
      for (const step of result.steps!.slice(0, -1))
        expect(step.stack[0]).toBe(0x81a1n);
    }
    return { sim, result, snapshot };
  };
}

export function operationResult(
  receipt: TransactionReceipt,
  entryPoint: Address,
  wallet: Address,
  userOpHash: Hex,
  valid = true,
) {
  const outcomes = parseEventLogs({
    abi,
    logs: receipt.logs,
    eventName: "UserOperationEvent",
  }).filter(
    (e) =>
      getAddress(e.address) === getAddress(entryPoint) &&
      e.args.userOpHash === userOpHash &&
      e.args.sender === getAddress(wallet),
  );
  expect(outcomes.length).toBe(valid ? 1 : 0);
  return {
    ...receipt,
    success: outcomes[0]?.args.success,
    actualGasCost: outcomes[0]?.args.actualGasCost,
  };
}

export function assertNativeCalls(
  wallet: Address,
  logs: readonly { address: Address; topics: readonly string[] }[],
  ok: boolean,
) {
  const calls = logs.filter((l) =>
    [first, second].includes(l.address.toLowerCase() as Address),
  );
  expect(calls.map((l) => BigInt(l.address))).toEqual(
    ok ? [BigInt(first), BigInt(second)] : [],
  );
  expect(calls.map((l) => BigInt(l.topics[0]))).toEqual(
    ok ? [BigInt(wallet), BigInt(wallet)] : [],
  );
}

export async function compareAtomicPayments(
  { sim, snapshot }: Awaited<ReturnType<ReturnType<typeof nativeVerification>>>,
  client: Pick<
    Awaited<ReturnType<typeof nativeFork>>["client"],
    "readContract" | "getBalance" | "transport"
  >,
  entryPoint: Address,
  submit: () => Promise<ReturnType<typeof operationResult>>,
  ok: boolean,
) {
  const wallet = snapshot.sender;
  const before = await checkAtomicPayments({ sim, snapshot }, ok);
  // EntryPoint retains unused prefunding as a deposit. Include it when
  // separating the transfer debit from the actual ERC-4337 gas charge.
  const deposit = () =>
    client.readContract({
      address: entryPoint,
      abi,
      functionName: "balanceOf",
      args: [wallet],
    });
  const funds = before[2] + (await deposit());
  const receipt = await submit();
  expect(receipt.success).toBe(ok);
  // A reverted receipt alone cannot establish which calls ran before rollback.
  const trace = await client.transport.request({
    method: "debug_traceTransaction",
    params: [receipt.transactionHash, { tracer: "callTracer" }],
  });
  const calls = paymentAttempts(trace as CallTrace);
  expect(
    calls.map((c) => [
      getAddress(c.from),
      getAddress(c.to),
      BigInt(c.value),
      !c.error,
    ]),
  ).toEqual([
    [getAddress(wallet), getAddress(first), 7n, true],
    [getAddress(wallet), getAddress(second), ok ? 12n : 13n, ok],
  ]);
  const spent =
    funds - (await client.getBalance({ address: wallet })) - (await deposit());
  expect(spent - receipt.actualGasCost).toBe(ok ? 19n : 0n);
  assertNativeCalls(wallet, receipt.logs, ok);
  expect((await client.getBalance({ address: first })) - before[0]).toBe(
    ok ? 7n : 0n,
  );
  expect((await client.getBalance({ address: second })) - before[1]).toBe(
    ok ? 12n : 0n,
  );
}

interface CallTrace {
  type: string;
  from: Address;
  to: Address;
  value: Hex;
  error?: string;
  calls?: CallTrace[];
}
function paymentAttempts(trace: CallTrace): CallTrace[] {
  const payment =
    trace.type === "CALL" &&
    [first, second].includes(trace.to.toLowerCase() as Address);
  return [
    ...(payment ? [trace] : []),
    ...(trace.calls ?? []).flatMap(paymentAttempts),
  ];
}

export async function checkAtomicPayments(
  {
    sim,
    snapshot,
  }: Pick<
    Awaited<ReturnType<ReturnType<typeof nativeVerification>>>,
    "sim" | "snapshot"
  >,
  ok: boolean,
) {
  const wallet = snapshot.sender;
  const before = await Promise.all(
    [first, second, wallet].map((a) => sim.getBalance(a)),
  );
  // Model one signed atomic group. Revm executes each body frame as an
  // individual call, so the harness must journal the group and its logs.
  await sim.checkpoint();
  const attempts = [];
  for (const frame of snapshot.frames.slice(
    snapshot.frames.findIndex((f) => f.mode === 1) + 1,
  )) {
    if (frame.mode !== 2 || !frame.target) throw Error();
    const result = await sim.call({
      caller: snapshot.sender,
      to: frame.target,
      value: frame.valueWei,
      data: frame.data,
      gas: frame.limits.execution,
      stateGas: frame.limits.state,
      isStatic: false,
      schedule: "proof",
    });
    attempts.push(result);
    if (!result.success || !(frame.flags & 4)) break;
  }
  const failed = attempts.some((r) => !r.success);
  if (failed) await sim.revert();
  else await sim.commit();
  const committed = failed ? [] : attempts.flatMap((r) => r.logs);
  assertNativeCalls(wallet, committed, ok);
  expect(attempts.map((r) => r.success)).toEqual([true, ok]);
  expect(BigInt(attempts[0].logs[0].topics[0])).toBe(BigInt(wallet));
  expect((await sim.getBalance(first)) - before[0]).toBe(ok ? 7n : 0n);
  expect((await sim.getBalance(second)) - before[1]).toBe(ok ? 12n : 0n);
  expect(before[2] - (await sim.getBalance(wallet))).toBe(ok ? 19n : 0n);
  return before;
}
