import { expect } from "bun:test";
import type { LocalNode } from "@evmcrispr/test-utils";
import type { ProofFrameRequest } from "@evmcrispr/viem-frames";
import {
  type Address,
  createPublicClient,
  createTestClient,
  createWalletClient,
  getAddress,
  http,
  padHex,
  parseAbi,
  parseEventLogs,
} from "viem";
import {
  deploySmartAccount,
  fixtureOwner,
} from "../../../../packages/test-utils/src/onchain/smart-account";
import { context, draftOps, signed, signers } from "./treasury-fork";

const abi = parseAbi([
  "event UserOperationEvent(bytes32 indexed userOpHash,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 actualGasCost,uint256 actualGasUsed)",
]);
export const first = padHex("0xbeef", { size: 20 });
export const second = padHex("0xdead", { size: 20 });
export const transfers = (amount = 12n) => [
  { to: first, value: 7n },
  { to: second, value: amount },
];
export const maxFeeWei = 10n ** 16n;
export async function nativeFork(node: LocalNode, kind: "kernel" | "nexus") {
  const transport = http(node.url);
  const client = createPublicClient({
    transport,
    pollingInterval: 10,
  });
  const owner = createWalletClient({ transport, account: fixtureOwner });
  const anvil = createTestClient({ transport, mode: "anvil" });
  // Reject 13 wei, otherwise log CALLER as the sole topic.
  for (const address of [first, second])
    await anvil.setCode({
      address,
      bytecode: "0x34600d1415600b575f5ffd5b335f5fa100",
    });
  const account = await deploySmartAccount(client, owner, kind, false);
  const wallet = account.address;
  const check = async (
    req: ProofFrameRequest,
    ok: boolean,
    to = wallet,
    caller = padHex("0xaa", { size: 20 }),
  ) => {
    const { proofs, request: snapshot } = await signed(req, [
      fixtureOwner,
      ...signers,
    ]);
    const sim = await context(wallet, node.url);
    if (snapshot.chainId !== BigInt(sim.chainId)) throw Error("Wrong chain");
    if (snapshot.nonce !== (await sim.getNonce(wallet)))
      throw Error("Stale native nonce");
    const approvals: { address: Address; scope: bigint }[] = [];
    const ops = draftOps(snapshot, proofs, (address, scope) =>
      approvals.push({ address, scope }),
    );
    const frame = snapshot.frames[1];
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
    expect(result.success).toBe(ok);
    expect(approvals).toEqual(
      ok ? [{ address: getAddress(wallet), scope: 3n }] : [],
    );
    if (ok) {
      expect(
        result.steps?.map((step) => [step.opcode, getAddress(step.address)]),
      ).toEqual([
        [0xb4, getAddress(wallet)],
        [0xaa, getAddress(wallet)],
      ]);
      expect(result.steps?.[0].stack[0]).toBe(0x81a1n);
    }
    return { sim, result, snapshot };
  };
  const submit = async (
    actions: Parameters<typeof account.submitUserOperation>[0],
    valid = true,
  ) => {
    const { transactionHash: hash, userOpHash } =
      await account.submitUserOperation(actions, valid);
    const receipt = await client.waitForTransactionReceipt({ hash });
    const outcomes = parseEventLogs({
      abi,
      logs: receipt.logs,
      eventName: "UserOperationEvent",
    }).filter(
      (e) =>
        getAddress(e.address) === getAddress(account.entryPoint) &&
        e.args.userOpHash === userOpHash &&
        e.args.sender === getAddress(wallet),
    );
    expect(outcomes.length).toBe(valid ? 1 : 0);
    return {
      ...receipt,
      success: outcomes[0]?.args.success,
      actualGasCost: outcomes[0]?.args.actualGasCost,
    };
  };
  const assertCalls = (
    logs: readonly { address: Address; topics: readonly string[] }[],
    ok: boolean,
  ) => {
    const calls = logs.filter((l) =>
      [first, second].includes(l.address.toLowerCase() as Address),
    );
    expect(calls.map((l) => BigInt(l.address))).toEqual(
      ok ? [BigInt(first), BigInt(second)] : [],
    );
    expect(calls.map((l) => BigInt(l.topics[0]))).toEqual(
      ok ? [BigInt(wallet), BigInt(wallet)] : [],
    );
  };
  return {
    account,
    anvil: {
      snapshot: anvil.snapshot,
      revert: anvil.revert,
      setCode: anvil.setCode,
    },
    assertCalls,
    check,
    client: {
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
