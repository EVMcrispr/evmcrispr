// Only the sponsored example uses EVML. Negative controls deliberately sign raw frames.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { encodeErc7579Execution } from "@evmcrispr/sdk/onchain/compiler";
import {
  decodeProofFrameTransaction,
  finalizeProofFrameTransaction,
  hashProofFrameTransaction,
  type ProofFrameRequest,
  proofFrameCandidate,
  reviewProofFrameTransaction,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  encodeAbiParameters,
  encodeDeployData,
  encodeFunctionData,
  fromRlp,
  getContractAddress,
  type Hex,
  isHex,
  numberToHex,
  padHex,
  sliceHex,
  toRlp,
  zeroHash,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { compileFrameContract } from "../../scripts/compile";
import * as artifacts from "../../src/contracts/artifacts";

const owner = privateKeyToAccount(padHex("0x01"));
const receiver: Address = "0x9999999999999999999999999999999999999999";
const setup: Hex[] = [];
const abi = artifacts.frameAccount8286Abi;
async function deploy(data: Hex, to?: Address, value = 0n) {
  const nonce = setup.length;
  setup.push(
    await owner.signTransaction({
      to,
      data,
      nonce,
      type: "eip1559",
      chainId: 31337,
      gas: 32_000_000n,
      maxFeePerGas: 10n,
      maxPriorityFeePerGas: 1n,
      value,
    }),
  );
  return getContractAddress({ from: owner.address, nonce: BigInt(nonce) });
}

const validator = await deploy(artifacts.secp256k1FrameValidatorBytecode);
const factory = await deploy(artifacts.frameAccountFactory8286Bytecode);
const config = encodeAbiParameters([{ type: "address" }], [owner.address]);
async function account(route: number, module = validator, initData = config) {
  const args = [route, module, initData] as const;
  const bytecode = encodeDeployData({
    abi,
    bytecode: artifacts.frameAccount8286Bytecode,
    args,
  });
  const salt = BigInt(route + 1);
  const address = getContractAddress({
    opcode: "CREATE2",
    from: factory,
    bytecode,
    salt: padHex(numberToHex(salt)),
  });
  await deploy(
    encodeFunctionData({
      abi: artifacts.frameAccountFactory8286Abi,
      functionName: "createAccount",
      args: [...args, salt],
    }),
    factory,
  );
  await deploy("0x", address, 10n ** 18n);
  return address;
}

const protocol = await account(0);
const contract = await account(1);
const helper = getContractAddress({ from: protocol, nonce: 1n });
const profile = {
  chainId: 31337n,
  nonceKeys: [],
  fees: { maxFeeWei: 10n ** 13n, maxPriorityFeePerGasWei: 1n },
  blobVersionedHashes: [],
} as const;
export type Call = Exclude<ProofFrameRequest["frames"][number], { mode: 3 }>;
function send(valueWei: bigint): Call {
  return {
    mode: 2,
    flags: 0,
    valueWei,
    limits: { execution: 95000n, state: 200000n },
    target: receiver,
    data: "0x",
  };
}
function dispatch(value: bigint): Call {
  return {
    ...send(0n),
    target: null,
    data: encodeErc7579Execution([{ to: receiver, value, data: "0x" }]),
  };
}
function verify(module = validator, flags = 3, input: Hex = "0x"): Call {
  const selection = encodeAbiParameters(
    [{ type: "address" }, { type: "bytes" }],
    [module, input],
  );
  return {
    ...send(0n),
    mode: 1,
    flags,
    limits: { execution: 96000n, state: 0n },
    target: null,
    data: encodeFunctionData({
      abi,
      functionName: "verify",
      args: [selection],
    }),
  };
}

// PR #4209 signs an RLP pair [claim, proofLength] instead of the elided byte string.
function upstreamHash(preimage: Hex): Hex {
  const fields = fromRlp(sliceHex(preimage, 1));
  const proof = fields[4][0];
  assert(Array.isArray(proof) && isHex(proof[5]));
  proof[1] = "0x";
  proof[5] = [sliceHex(proof[5], 0, -4), "0x41"];
  return `0x${createHash("shake256", { outputLength: 32 })
    .update(Buffer.from(`06${toRlp(fields).slice(2)}`, "hex"))
    .digest("hex")}`;
}

async function sign(
  sender: Address,
  nonce: bigint,
  calls: Call[],
  signer = owner,
  upstream = false,
) {
  const review = reviewProofFrameTransaction({
    ...profile,
    sender,
    nonce,
    frames: [
      {
        mode: 3,
        flags: 0,
        valueWei: 0n,
        limits: { execution: 3100n, state: 0n },
        target: proofFrameCandidate.provisionalVerifiers.secp256k1,
        key: padHex(signer.address),
        message: zeroHash,
        proofLength: 65,
      },
      ...calls,
    ],
  });
  const hash = upstream ? upstreamHash(review.signingPreimage) : review.sigHash;
  const sig = await signer.sign({ hash });
  const proof: Hex = `0x${sig.endsWith("1b") ? "00" : "01"}${sig.slice(2, -2)}`;
  const { rawTransaction } = finalizeProofFrameTransaction(review, [proof]);
  return { raw: rawTransaction, hash };
}

type Expect = {
  approvals: number[];
  errors?: string[];
  transferred?: number;
  trace?: number;
  pqClaim?: boolean;
  claimKeys?: readonly Hex[];
  claims?: number;
} & (
  | { status: number[] }
  | {
      reject:
        | "VERIFY frame failed"
        | "proof frame claim does not hold"
        | "nonce too low";
    }
);
export type Case = Expect & { label: string; raw: Hex; hash: Hex };
const tests: Case[] = [];
const rejected = {
  reject: "VERIFY frame failed" as const,
  approvals: [],
  errors: ["ApprovalDenied"],
};
const controls = (call: typeof send) => [
  verify(),
  call(7n),
  { ...call(12n), flags: 4 },
  call(19n),
];
const upstream = {
  ...(await sign(protocol, 2n, controls(send), owner, true)),
  label: "unchanged EELS",
  ...rejected,
};
const builders = {
  receiver,
  account,
  deploy,
  sign,
  verify,
  send,
  dispatch,
  validator,
  profile,
  protocol,
  contract,
  rejected,
};
export type Builders = typeof builders;
let pq: { validator: Address; key: Hex } | undefined;
const runSponsored = process.argv.includes("--sponsored");
if (runSponsored) assert.deepEqual(process.argv.slice(2), ["--sponsored"]);
if (process.argv.includes("--threshold")) {
  const { thresholdCases } = await import("./threshold");
  await thresholdCases(builders, tests);
} else if (process.argv.includes("--pq")) {
  const { pqCases } = await import("./pq");
  pq = await pqCases(builders, tests);
} else if (!runSponsored) {
  for (const [sender, makeCall, trace] of [
    [protocol, send, 0],
    [contract, dispatch, 1],
  ] as const) {
    tests.push({
      ...(await sign(sender, 2n, controls(makeCall))),
      label: `self-pay route ${trace}`,
      approvals: [3],
      status: [1, 1, 1, 1, 1],
      transferred: 38,
      trace,
    });
  }

  const failed = { ...rejected, errors: ["InvalidSelection"] };
  async function check(
    label: string,
    calls: Call[],
    result: Expect,
    sender = protocol,
  ) {
    // A refused transaction must leave the nonce available to the next case.
    const nonce = nonces.get(sender) ?? 2n;
    tests.push({ ...(await sign(sender, nonce, calls)), label, ...result });
    if ("status" in result) nonces.set(sender, nonce + 1n);
  }
  const nonces = new Map([
    [protocol, 3n],
    [contract, 3n],
  ]);
  const direct = hashProofFrameTransaction({
    ...profile,
    sender: helper,
    nonce: 1n,
    frames: [{ ...verify(), data: "0x03" }, send(1n)],
  });
  tests.push({
    raw: direct.rawTransaction,
    hash: direct.txHash,
    label: "direct helper",
    ...rejected,
    errors: [""],
  });

  tests.push({
    ...(await sign(
      protocol,
      3n,
      [verify(), send(1n)],
      privateKeyToAccount(padHex("0x02")),
    )),
    label: "valid proof for another key",
    claims: 1,
    ...rejected,
  });
  const original = decodeProofFrameTransaction(
    (await sign(protocol, 3n, [verify(), send(1n)])).raw,
  );
  const changed = hashProofFrameTransaction({
    ...original,
    frames: [...original.frames.slice(0, -1), send(2n)],
  });
  tests.push({
    raw: changed.rawTransaction,
    hash: changed.txHash,
    label: "changed amount after signing",
    approvals: [],
    reject: "proof frame claim does not hold",
  });

  await check(
    "split secp approvals",
    [verify(validator, 2), verify(validator, 1), send(5n)],
    { status: [1, 1, 1, 1], approvals: [2, 1], transferred: 5 },
  );
  await check("empty scope", [verify(validator, 0)], rejected);
  await check(
    "unexpected validator data",
    [verify(validator, 3, "0x01")],
    rejected,
  );
  // Clearing execution leaves payment alone. The VM refuses it before sender approval.
  await check(
    "external target at atomic tail",
    [verify(), dispatch(1n), { ...dispatch(2n), flags: 4 }, send(3n)],
    { ...rejected, approvals: [1], errors: ["OpcodeFailure"] },
    contract,
  );
  await check(
    "external target, execution only",
    [verify(validator, 2), dispatch(1n), send(2n)],
    rejected,
    contract,
  );
  await check("DEFAULT cannot verify", [{ ...verify(), mode: 0 }, verify()], {
    approvals: [3],
    status: [1, 0, 1],
    errors: ["Unauthorized"],
  });
  await check(
    "independent transfer survives atomic rollback",
    [
      verify(),
      send(1n),
      { ...send(2n), flags: 4 },
      { ...send(0n), target: null, data: "0xdeadbeef", flags: 4 },
      send(4n),
      send(8n),
    ],
    {
      approvals: [3],
      status: [1, 1, 1, 1, 0, 2, 1],
      errors: [""],
      transferred: 9,
    },
  );

  const source = await Bun.file(`${import.meta.dir}/Probe.sol`).text();
  const probe = await deploy(compileFrameContract("Probe", source).bytecode);
  const change = (id: bigint, remove = false): Call => ({
    ...send(0n),
    target: null,
    limits: { execution: 150000n, state: 500000n },
    data: encodeFunctionData({
      abi,
      functionName: remove ? "uninstallModule" : "installModule",
      args: [id, probe, "0x"],
    }),
  });
  const excess = (flags = 3) => verify(probe, flags, "0xff");
  const accepted = { status: [1, 1, 1], approvals: [3] };
  await check("install from DEFAULT", [verify(), { ...change(11n), mode: 0 }], {
    ...accepted,
    status: [1, 1, 0],
    errors: ["Unauthorized"],
  });
  await check("missing validator", [excess()], failed);
  await check("install executor", [verify(), change(2n)], accepted);
  await check("executor is not a validator", [excess()], failed);
  await check("install validator", [verify(), change(11n)], accepted);
  await check(
    "nested verify with correct secp selection",
    [verify(probe, 3, verify().data)],
    { ...rejected, claims: 0, errors: ["Unauthorized", "ApprovalDenied"] },
  );
  await check("validator denies", [verify(probe, 3, "0x00")], rejected);
  await check("mask excess bits to zero", [excess(0)], rejected);
  await check(
    "mask excess bits to execution then payment",
    [excess(2), excess(1), send(7n)],
    { status: [1, 1, 1, 1], approvals: [2, 1], transferred: 7 },
  );
  await check("remove validator", [verify(), change(11n, true)], accepted);
  await check("removed validator", [excess()], failed);

  const limited = await deploy(
    encodeDeployData({
      abi,
      bytecode: compileFrameContract("Limited", source).bytecode,
      args: [0, validator, config],
    }),
  );
  await deploy("0x", limited, 10n ** 18n);
  await check(
    "unsupported final approval",
    [verify(validator, 2)],
    rejected,
    limited,
  );
  const lead: Call = { ...send(0n), mode: 0, flags: 4 };
  await check(
    "unsupported single atomic tail",
    [verify(), lead, send(1n)],
    rejected,
    limited,
  );
  await check(
    "mixed standalone and atomic tail",
    [verify(), send(1n), lead, send(2n)],
    rejected,
    limited,
  );
  await check(
    "supported standalone batch",
    [verify(), send(1n), send(2n)],
    { ...accepted, status: [1, 1, 1, 1], transferred: 3 },
    limited,
  );
}

const fixtures = {
  pq,
  setup,
  upstream,
  tests,
  owner: owner.address,
  validator,
  helper,
  receiver,
};
export type Fixtures = typeof fixtures;
if (runSponsored) {
  const { sponsored } = await import("../examples/sponsored");
  await sponsored(builders, { owner: owner.address, helper, setup, upstream });
} else if (process.argv.includes("--fixtures")) {
  console.log(JSON.stringify(fixtures));
} else if (process.argv.includes("--compare")) {
  const { compare } = await import("./compare");
  await compare(fixtures);
} else if (process.argv.includes("--nethermind")) {
  const { replay } = await import("./nethermind");
  await replay(fixtures);
} else {
  const child = Bun.spawnSync(
    [process.env.EELS_PYTHON ?? "python3", `${import.meta.dir}/execute.py`],
    {
      stdin: Buffer.from(JSON.stringify(fixtures)),
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  if (!child.success) throw new Error("EELS regression failed");
}
