import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  decodeProofFrameTransaction,
  finalizeProofFrameTransaction,
  hashProofFrameTransaction,
  type LeanSphincsSigner,
  leanSphincs,
  leanSphincsProvider,
  reviewProofFrameTransaction,
} from "@evmcrispr/viem-frames";
import { type Address, encodeFunctionData, type Hex, zeroHash } from "viem";
import {
  frameAccount8286Abi,
  leanSphincsFrameValidatorBytecode,
} from "../../src/contracts/artifacts";
import type { Builders, Call, Case } from "./run";
import { leanSphincsTestSigner } from "./signer";

async function checkVector(signer: LeanSphincsSigner) {
  // ethereum/lean-sphincs e03316d, evm/test/LeanSphincs.t.sol python_key0_0.
  const key =
    "0x81bb540acd7d0f1cbe22541a629baac7dfab8050723f30790d0a7f2f3896bea66adaf442";
  const message =
    "0xbb0bc657e29b1da93f36178c3d9a6588904804df062e9ab44655cf14e2252d0eec4cbc7f";
  assert.equal(signer.publicKey, key);
  const proof = await signer.sign(message);
  assert.equal(
    createHash("sha256")
      .update(Buffer.from(proof.slice(2), "hex"))
      .digest("hex"),
    "15372074798f2f30ef33ac27595a360b0b418336bb897f98d3b24a5bc4d3f5f9",
  );
  assert(await signer.verify(key, message, proof));
  assert.equal(await signer.verify(key, `${zeroHash}00000000`, proof), false);
}

export async function pqCases(
  {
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
  }: Builders,
  tests: Case[],
) {
  const signer = await leanSphincsTestSigner();
  await checkVector(signer);
  const pq = await deploy(leanSphincsFrameValidatorBytecode);
  const key = signer.publicKey;
  function select(data: Hex = "0x"): Call {
    return { ...verify(pq, 3, data), limits: { execution: 78700n, state: 0n } };
  }
  const install = (remove = false): Call => ({
    ...send(0n),
    target: null,
    limits: { execution: 170000n, state: 550000n },
    data: encodeFunctionData({
      abi: frameAccount8286Abi,
      functionName: remove ? "uninstallModule" : "installModule",
      args: [11n, remove ? validator : pq, remove ? "0x" : key],
    }),
  });
  async function prove(
    sender: Address,
    nonce: bigint,
    calls: Call[],
    identity = signer,
    target: Address = leanSphincs.verifier,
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
          limits: { execution: leanSphincs.executionGas, state: 0n },
          target,
          key: identity.publicKey,
          message: zeroHash,
          proofLength: leanSphincs.signatureBytes,
        },
        ...calls,
      ],
    });
    const message: Hex = `${review.sigHash}00000000`;
    const adapter = leanSphincsProvider(identity);
    // Only the deliberate wrong-target test has no valid adapter review.
    const proofs =
      target === leanSphincs.verifier
        ? await adapter.provider(review)
        : [await identity.sign(message)];
    assert(
      await adapter.verifyLeanSphincs(identity.publicKey, message, proofs[0]!),
    );
    const { rawTransaction: raw, txHash: hash } = finalizeProofFrameTransaction(
      review,
      proofs,
    );
    return { raw, hash, pqClaim: true };
  }
  const accepted = { approvals: [3], status: [1, 1, 1], claims: 1 };
  const success = { ...accepted, status: [1, 1, 1, 1], transferred: 19 };
  const missing = { ...rejected, errors: ["InvalidSelection"], claims: 0 };
  const invalid = {
    reject: "proof frame claim does not hold" as const,
    approvals: [],
    claims: 0,
  };
  for (const [route, existing, call] of [
    [0, protocol, send],
    [1, contract, dispatch],
  ] as const) {
    const fresh = await account(route, pq, key);
    const calls = [select(), { ...call(7n), flags: 4 }, call(12n)];
    const signed = await prove(fresh, 2n, calls);
    const tx = decodeProofFrameTransaction(signed.raw);
    const changed = hashProofFrameTransaction({
      ...tx,
      frames: [...tx.frames.slice(0, -1), { ...call(12n), data: "0xdeadbeef" }],
    });
    tests.push(
      {
        label: `changed call data ${route}`,
        raw: changed.rawTransaction,
        hash: changed.txHash,
        ...invalid,
      },
      {
        label: `legacy only ${route}`,
        ...(await sign(fresh, 2n, [verify(), call(1n)])),
        ...missing,
      },
      { label: `fresh self-pay ${route}`, ...signed, ...success, trace: route },
      {
        label: `replayed nonce ${route}`,
        ...signed,
        approvals: [],
        claims: 0,
        reject: "nonce too low",
      },
    );
    if (route === 0) {
      tests.push(
        {
          label: "wrong public key",
          ...(await prove(
            fresh,
            3n,
            calls,
            await leanSphincsTestSigner("other"),
          )),
          ...rejected,
          claims: 1,
        },
        {
          label: "valid secp claim with PQ validator",
          ...(await sign(fresh, 3n, calls)),
          ...rejected,
          pqClaim: true,
          claims: 1,
        },
        {
          label: "PQ proof sent to secp verifier",
          ...(await prove(
            fresh,
            3n,
            calls,
            signer,
            "0x00000000000000000000000000000000000081a1",
          )),
          ...invalid,
        },
        {
          label: "unexpected validator data",
          ...(await prove(fresh, 3n, [select("0x01"), call(1n)])),
          ...rejected,
          claims: 0,
        },
      );
    }
    tests.push(
      {
        label: `atomic rollback ${route}`,
        ...(await prove(fresh, 3n, [
          select(),
          { ...call(7n), flags: 4 },
          { ...send(0n), target: null, data: "0xdeadbeef" },
        ])),
        ...accepted,
        status: [1, 1, 1, 0],
        errors: [""],
      },
      {
        label: `secp installs PQ ${route}`,
        ...(await sign(existing, 2n, [verify(), install()])),
        ...accepted,
      },
      {
        label: `installed self-pay ${route}`,
        ...(await prove(existing, 3n, calls)),
        ...success,
        trace: route,
      },
      {
        label: `PQ removes secp ${route}`,
        ...(await prove(existing, 4n, [select(), install(true)])),
        ...accepted,
      },
      {
        label: `removed secp ${route}`,
        ...(await sign(existing, 5n, [verify(), call(1n)])),
        ...missing,
      },
      {
        label: `PQ after removal ${route}`,
        ...(await prove(existing, 5n, calls)),
        ...success,
        trace: route,
      },
    );
  }
  return { validator: pq, key };
}
