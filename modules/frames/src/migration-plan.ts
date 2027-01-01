import {
  COMPOSABLE_EXECUTOR_ADDRESS as executor,
  PARAM_TYPE,
  rawParam,
  staticCallParam,
  COMPOSABLE_STORAGE_ADDRESS as storage,
} from "@evmcrispr/sdk/onchain";
import {
  encodeComposable,
  pinAccountReads,
  targetParam,
} from "@evmcrispr/sdk/onchain/compiler";
import type { ProofFrameReview } from "@evmcrispr/viem-frames";
import {
  type Address,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  type Hex,
  isAddressEqual,
  keccak256,
  numberToHex,
  parseAbi,
  parseAbiParameters,
  toFunctionSelector,
  zeroHash,
} from "viem";
import {
  secp256k1FrameValidatorAddress as old,
  leanSphincsFrameValidatorAddress as pq,
  referenceAccountHash,
} from "./addresses";
import { frameAccount8286Abi as abi } from "./contracts/artifacts";
import type {
  FrameAccountReads,
  FrameSpec,
  MigrationSnapshot,
  ProofActionData,
} from "./frame-action";
import { checkProofAccount, proofReview } from "./proof-account";
import { encodeValidatorChange } from "./validator-change";

export const frameMigrationFixture = Object.freeze({
  seven: "0x000000000000000000000000000000000000c0de",
  sevenRuntime: "0x60075f5260205ff3",
  box: "0x000000000000000000000000000000000000b0c5",
  boxRuntime: "0x36600414600d576004355f55005b5f545f5260205ff3",
} as const);

export class MigrationError extends Error {}

export function requireMigration(ok: unknown, message: string): asserts ok {
  if (!ok) throw new MigrationError(message);
}

// A smart plan's typed annotations are not authorization. Reconstruct the
// *entire* permitted executor call, including its capture and argument fetch.
function checkBatch({ selection: { account }, body, plans }: ProofActionData) {
  const [{ plan, start }] = plans;
  requireMigration(
    body.length === 1 &&
      plans.length === 1 &&
      start === 0 &&
      plan.steps.length === 2 &&
      plan.steps.every((step) => step.kind === "composable") &&
      plan.dependencies.length === 0 &&
      /^0x[0-9a-f]{64}$/i.test(plan.salt),
    "Expected one linked executor batch",
  );
  const { seven, box } = frameMigrationFixture;
  const slot = (key: Hex) =>
    keccak256(encodePacked(["bytes32", "uint256"], [key, 0n]));
  const output = slot(plan.salt);
  const namespace = keccak256(
    encodePacked(["address", "address"], [account, executor]),
  );
  const read = encodeFunctionData({
    abi: parseAbi([
      "function readStorage(bytes32,bytes32) view returns (bytes32)",
    ]),
    functionName: "readStorage",
    args: [namespace, slot(output)],
  });
  const value = { ...rawParam(zeroHash), paramType: PARAM_TYPE.Value };
  const expected = encodeComposable(
    [
      {
        functionSig: toFunctionSelector("seven()"),
        inputParams: [targetParam(seven), value, rawParam("0x")],
        outputParams: [
          {
            fetcherType: 0,
            paramData: encodeAbiParameters(
              parseAbiParameters("uint256,address,bytes32"),
              [1n, storage, output],
            ),
          },
        ],
      },
      {
        functionSig: toFunctionSelector("put(uint256)"),
        inputParams: [targetParam(box), value, staticCallParam(storage, read)],
        outputParams: [],
      },
    ],
    "executor",
  );
  requireMigration(
    body[0].data === expected,
    "Expected the exact migration probe batch",
  );
}

export type MigrationBranch = "control" | "recovery" | "final";
interface Step {
  branch: MigrationBranch;
  stage:
    | "failed-init"
    | "uninstalled"
    | "old-usable"
    | "install"
    | "prove"
    | "remove"
    | "failed-restore"
    | "still-removed"
    | "restore"
    | "recovered"
    | "old-denied"
    | "batch";
  scheme: "secp256k1" | "leanSPHINCS";
  review: ProofFrameReview;
  outcome: "success" | "denied" | "rollback";
  validators: Address[];
}

function sequence(
  batch: ProofActionData,
  publicKey: Hex,
  pqHash: Hex,
  oldConfig: Hex,
) {
  const { selection, nonce } = batch;
  const { account } = selection;
  const destination = {
    ...selection,
    scheme: "leanSPHINCS" as const,
    validator: pq,
    validatorCodeHash: pqHash,
    signer: publicKey,
  };
  const self = {
    mode: "sender",
    target: account,
    value: 0n,
    gas: 200000n,
    stateGas: 600000n,
  } as const;
  const install = (validator: Address, initData: Hex) => ({
    ...self,
    data: encodeValidatorChange({ kind: "install", validator, initData }),
  });
  const remove = {
    ...self,
    data: encodeValidatorChange({ kind: "uninstall", validator: old }),
  };
  const rollback = (first: FrameSpec): FrameSpec[] => [
    { ...first, atomic: true },
    { ...self, data: "0xaabbccdd", gas: 50000n },
  ];
  const probe = [
    {
      ...self,
      target: frameMigrationFixture.seven,
      data: toFunctionSelector("seven()"),
    },
  ];
  const add = install(pq, publicKey);
  const restore = install(old, oldConfig);
  const steps: Step[] = [];
  for (const branch of ["control", "recovery", "final"] as const) {
    let current = nonce;
    function step(
      stage: Step["stage"],
      validator: Address,
      body: FrameSpec[],
      validators: Address[],
      outcome: Step["outcome"] = "success",
    ) {
      const next = validator === pq;
      const review = proofReview({
        ...batch,
        selection: next ? destination : selection,
        body,
        nonce: current,
        verifyGas: 78000n,
      });
      steps.push({
        branch,
        stage,
        review,
        scheme: next ? "leanSPHINCS" : "secp256k1",
        outcome,
        validators,
      });
      if (outcome !== "denied") current++;
    }
    if (branch === "control") {
      step("failed-init", old, rollback(add), [old], "rollback");
      step("uninstalled", pq, probe, [old], "denied");
      step("old-usable", old, probe, [old]);
      continue;
    }
    step("install", old, [add], [old, pq]);
    step("prove", pq, probe, [old, pq]);
    step("remove", pq, [remove], [pq]);
    if (branch === "recovery") {
      step("failed-restore", pq, rollback(restore), [pq], "rollback");
      step("still-removed", old, probe, [pq], "denied");
      step("restore", pq, [restore], [pq, old]);
      step("recovered", old, probe, [pq, old]);
    } else {
      step("old-denied", old, batch.body, [pq], "denied");
      step("batch", pq, batch.body, [pq]);
    }
  }
  return steps;
}

const quantity = /^0x(?:0|[1-9a-f][0-9a-f]*)$/i;

async function readHeader(
  rpc: FrameAccountReads["rpc"],
  blockNumber: bigint,
  signal?: AbortSignal,
): Promise<MigrationSnapshot> {
  const block = await rpc.request(
    {
      method: "eth_getBlockByNumber",
      params: [numberToHex(blockNumber), false],
    },
    { retryCount: 0, signal },
  );
  requireMigration(
    block &&
      block.number === numberToHex(blockNumber) &&
      typeof block.hash === "string" &&
      /^0x[0-9a-f]{64}$/i.test(block.hash) &&
      block.hash !== zeroHash &&
      typeof block.timestamp === "string" &&
      quantity.test(block.timestamp) &&
      typeof block.baseFeePerGas === "string" &&
      quantity.test(block.baseFeePerGas),
    "Missing or invalid migration snapshot header",
  );
  return {
    blockNumber,
    blockHash: block.hash.toLowerCase() as Hex,
    timestamp: BigInt(block.timestamp),
    baseFee: BigInt(block.baseFeePerGas),
  };
}

export function checkSnapshot(
  expected: MigrationSnapshot,
  observed: MigrationSnapshot,
) {
  requireMigration(
    expected.blockNumber === observed.blockNumber &&
      expected.blockHash === observed.blockHash &&
      expected.timestamp === observed.timestamp &&
      expected.baseFee === observed.baseFee,
    "Migration snapshot moved",
  );
}

export async function checkHeader(
  rpc: FrameAccountReads["rpc"],
  header: MigrationSnapshot,
  signal?: AbortSignal,
) {
  checkSnapshot(header, await readHeader(rpc, header.blockNumber, signal));
}

export async function buildMigration(
  input: FrameAccountReads,
  data: ProofActionData,
  signal?: AbortSignal,
) {
  const host = {
    rpc: input.rpc,
    leanSphincsPublicKey: input.leanSphincsPublicKey,
    profiles: structuredClone(input.profiles),
    deployment: structuredClone(input.deployment),
  };
  const batch = structuredClone(data);
  const s = batch.selection;
  const { chainId, account } = s;
  const profile = host.profiles.find(
    (p) => p.chainId === chainId && isAddressEqual(p.account, account),
  );
  const pin = profile?.validators.find((v) => isAddressEqual(v.address, pq));
  requireMigration(
    profile?.accountCodeHash === referenceAccountHash(account) &&
      profile.validators.length === 2 &&
      pin?.scheme === "leanSPHINCS" &&
      (s.scheme ?? "secp256k1") === "secp256k1" &&
      isAddressEqual(s.validator, old) &&
      !batch.lifecycle,
    "Expected a direct reference account with both pins. ERC-7579 upgrades and EIP-7702 delegation are unsupported",
  );
  checkBatch(batch);
  const snapshot = await pinAccountReads(host.rpc, chainId, signal);
  const { client } = snapshot;
  const blockNumber = BigInt(snapshot.blockNumber);
  const header = await readHeader(host.rpc, blockNumber, signal);
  const checked = await checkProofAccount(
    host,
    { chainId, from: account, data: batch },
    signal,
  );
  const actual = checked.selection;
  requireMigration(checked.nonce === batch.nonce, "Stale migration nonce");
  requireMigration(
    actual.scheme !== "leanSPHINCS" &&
      isAddressEqual(actual.validator, old) &&
      actual.signer === s.signer &&
      actual.route === s.route &&
      actual.encoding === s.encoding &&
      actual.validatorData === s.validatorData &&
      actual.context === s.context &&
      actual.validatorCodeHash === s.validatorCodeHash &&
      actual.accountCodeHash === s.accountCodeHash &&
      actual.accountId === s.accountId &&
      checked.network === batch.network,
    "Stale migration selection",
  );
  // Exercise the same installation, verifier and helper checks as the standalone command.
  const installation = await checkProofAccount(
    host,
    {
      chainId,
      from: account,
      data: {
        ...checked,
        plans: [],
        body: [
          {
            mode: "sender",
            target: account,
            value: 0n,
            data: encodeValidatorChange({
              kind: "install",
              validator: pq,
              initData: pin.signer,
            }),
          },
        ],
      },
    },
    signal,
  );
  const { seven, sevenRuntime, box, boxRuntime } = frameMigrationFixture;
  requireMigration(
    installation.nonce === batch.nonce,
    "Stale installation nonce",
  );
  const [validators, count, source, sink, balance] = await Promise.all([
    client.readContract({
      address: account,
      abi,
      functionName: "getFrameValidators",
    }),
    client.readContract({
      address: account,
      abi,
      functionName: "executorCount",
    }),
    client.getCode({ address: seven }),
    client.getCode({ address: box }),
    client.getBalance({ address: account }),
  ]);
  requireMigration(
    validators.length === 1 &&
      isAddressEqual(validators[0], old) &&
      count === 1n &&
      source === sevenRuntime &&
      sink === boxRuntime,
    "Unexpected migration fixture, validators or executors",
  );
  const result = await client.call({
    to: box,
    data: toFunctionSelector("get()"),
  });
  requireMigration(
    result.data === zeroHash,
    "Migration probe box must start at zero",
  );
  const oldConfig = encodeAbiParameters([{ type: "address" }], [actual.signer]);
  const steps = sequence(checked, pin.signer, pin.codeHash, oldConfig);
  const latest = await pinAccountReads(host.rpc, chainId, signal);
  requireMigration(
    BigInt(latest.blockNumber) === blockNumber,
    "Migration snapshot moved",
  );
  await checkHeader(host.rpc, header, signal);
  return { header, steps, balance, oldConfig, publicKey: pin.signer };
}

/** Prepare unsigned reviews for an external offline signer. No execution or submission. */
export async function prepareFrameMigration(
  host: FrameAccountReads,
  batch: ProofActionData,
  signal?: AbortSignal,
) {
  try {
    const { header, steps } = await buildMigration(host, batch, signal);
    signal?.throwIfAborted();
    return { ...header, steps };
  } catch (error) {
    if (signal?.aborted) throw Error("Migration cancelled");
    if (error instanceof MigrationError) throw error;
    throw Error("Invalid migration batch, snapshot or reference profile");
  }
}
