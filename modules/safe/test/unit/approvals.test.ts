import { describe, it } from "bun:test";
import type { TransactionAction } from "@evmcrispr/sdk";
import {
  COMPOSABLE_EXECUTOR_ADDRESS,
  PARAM_TYPE,
} from "@evmcrispr/sdk/onchain";
import {
  balanceParam,
  encodeComposable,
  targetParam,
  wordParam,
} from "@evmcrispr/sdk/onchain/compiler";
import { expect } from "@evmcrispr/test-utils";
import { encodeFunctionData, parseAbi } from "viem";
import { CANONICAL_DEPLOYMENT as D } from "../../src/addresses";
import {
  blockedBy,
  requiredOptions,
  SAFE_SELF_ABI,
} from "../../src/utils/assess";
import { stringifySafeTransaction } from "../../src/utils/offline";
import { buildSafeTx } from "../../src/utils/safeTx";
import {
  decodeSafeTxCalls,
  expectKind,
  messageSignable,
  parseSafeSignable,
  reviewSafeSignable,
  type SafeSignable,
  signableHashes,
  transactionSignable,
} from "../../src/utils/signables";

/** The Safe whose owners sign: it approves a transaction of OWNED. */
const OWNER_SAFE = "0x1111111111111111111111111111111111111111" as const;
/** The Safe it owns. */
const OWNED = "0x2222222222222222222222222222222222222222" as const;
const C = "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC" as const;

const approveHash = (on: `0x${string}`, hash: `0x${string}`) =>
  ({
    to: on,
    data: encodeFunctionData({
      abi: parseAbi(["function approveHash(bytes32 hashToApprove)"]),
      args: [hash],
    }),
  }) as TransactionAction;
const addOwner: TransactionAction = {
  to: OWNED,
  data: encodeFunctionData({
    abi: SAFE_SELF_ABI,
    functionName: "addOwnerWithThreshold",
    args: [C, 2n],
  }),
};
/** OWNED adds owner C. */
const inner = transactionSignable(1, OWNED, buildSafeTx([addOwner], 9n, D));
const innerHash = signableHashes(inner).finalHash;
/** OWNER_SAFE approves `hash` on OWNED. */
const approval = (hash = innerHash, approves?: SafeSignable[]) => {
  const signable = transactionSignable(
    1,
    OWNER_SAFE,
    buildSafeTx([approveHash(OWNED, hash)], 61n, D),
  );
  return approves ? { ...signable, approves } : signable;
};

describe("Safe > utils > approvals of another Safe's hash", () => {
  it("decodes approveHash on another Safe", () => {
    const outer = approval();
    expectKind(outer, "transaction");
    const [call] = decodeSafeTxCalls(outer);
    expect(call.decoded).to.deep.include({
      status: "decoded",
      signature: "approveHash(bytes32)",
      args: [innerHash],
    });
  });

  it("blocks a hash it cannot find, lifted only by naming that hash", async () => {
    const { findings } = await reviewSafeSignable(approval());
    const [finding] = findings.filter((f) => f.check === "approved-hash");
    expect(finding).to.deep.include({
      severity: "block",
      allow: "allow-approved-hashes",
      values: [innerHash],
      path: "calls[0]",
    });
    expect(finding.message).to.include(OWNED);
    expect(requiredOptions(blockedBy(findings))).to.eql([
      `--allow-approved-hashes ${innerHash}`,
    ]);
    expect(
      blockedBy(findings, { "allow-approved-hashes": [innerHash] }),
    ).to.eql([]);
    expect(
      blockedBy(findings, {
        "allow-approved-hashes": [`0x${"00".repeat(32)}`],
      }),
    ).to.have.length(1);
  });

  it("reviews the approved transaction carried in the JSON and gates on its findings", async () => {
    const { findings, decodedCalls } = await reviewSafeSignable(
      approval(innerHash, [inner]),
    );
    expect(findings.map((f) => f.check)).to.not.include("approved-hash");
    const [added] = findings.filter((f) => f.check === "new-owners");
    expect(added).to.deep.include({
      severity: "block",
      allow: "allow-new-owners",
      values: [C],
      path: "calls[0].approved.calls[0]",
    });
    expect(added.message).to.equal(`on Safe ${OWNED}: adds owner ${C}`);
    expect(requiredOptions(blockedBy(findings))).to.eql([
      `--allow-new-owners ${C}`,
      "--allow-change-threshold-to 2",
    ]);
    expect(decodedCalls[0].decoded.approved).to.deep.include({
      safe: OWNED,
      kind: "transaction",
      hash: innerHash,
    });
  });

  it("asks the resolver when the JSON does not carry it, and trusts only what hashes back", async () => {
    const asked: string[] = [];
    const review = (answer: SafeSignable | undefined) =>
      reviewSafeSignable(approval(), undefined, {}, undefined, undefined, {
        resolveApproved: async (safe, hash) => {
          asked.push(`${safe} ${hash}`);
          return answer;
        },
      });
    const found = await review(inner);
    expect(asked).to.eql([`${OWNED} ${innerHash}`]);
    expect(found.findings.map((f) => f.check)).to.include("new-owners");
    // Another Safe's transaction, or another transaction of OWNED, is not it.
    const other = transactionSignable(
      1,
      OWNED,
      buildSafeTx([addOwner], 10n, D),
    );
    const findings = (await review(other)).findings;
    expect(
      findings.filter((f) => f.severity === "block").map((f) => f.check),
    ).to.eql(["approved-hash"]);
    // Without RPC, that OWNED is a Safe is taken, not checked, and said.
    expect(
      findings.find((f) => f.check === "approval-target")?.severity,
    ).to.equal("notice");
  });

  it("follows an approval of an approval", async () => {
    const middle = approval(innerHash, [inner]);
    const top = transactionSignable(
      1,
      C,
      buildSafeTx(
        [approveHash(OWNER_SAFE, signableHashes(middle).finalHash)],
        0n,
        D,
      ),
    );
    const { findings } = await reviewSafeSignable({
      ...top,
      approves: [middle, inner],
    } as SafeSignable);
    expect(findings.find((f) => f.check === "new-owners")?.path).to.equal(
      "calls[0].approved.calls[0].approved.calls[0]",
    );
  });

  it("finds nothing to block in an approval of a Safe message", async () => {
    const message = messageSignable(1, OWNED, `0x${"ab".repeat(32)}`);
    const { findings, decodedCalls } = await reviewSafeSignable(
      approval(signableHashes(message).finalHash, [message]),
    );
    expect(blockedBy(findings)).to.eql([]);
    expect(decodedCalls[0].decoded.approved).to.deep.include({
      kind: "message",
    });
  });

  it("refuses an approval whose hash cannot be read, with no option to lift it", async () => {
    const unreadable = async (action: TransactionAction) => {
      const { findings } = await reviewSafeSignable(
        transactionSignable(1, OWNER_SAFE, buildSafeTx([action], 61n, D)),
      );
      const blocking = blockedBy(findings, {
        "allow-approved-hashes": [innerHash],
      });
      expect(blocking.map((f) => f.check)).to.eql(["approved-hash"]);
      expect(blocking[0].allow).to.equal(undefined);
      expect(blocking[0].message).to.include(OWNED);
    };
    // Calldata that is not a whole approveHash call.
    await unreadable({ to: OWNED, data: "0xd4d9bdcd1234" });
    // A hash resolved only at execution time, in an ERC-8211 smart batch.
    await unreadable({
      to: COMPOSABLE_EXECUTOR_ADDRESS,
      operation: 1,
      data: encodeComposable(
        [
          {
            functionSig: "0xd4d9bdcd",
            inputParams: [
              { ...targetParam(OWNED), paramType: PARAM_TYPE.Target },
              { ...wordParam(0n), paramType: PARAM_TYPE.Value },
              balanceParam(C, OWNER_SAFE),
            ],
            outputParams: [],
          },
        ],
        "delegatecall",
      ),
    });
  });

  it("keeps the approved transactions through the JSON, checking each one", () => {
    const json = stringifySafeTransaction(approval(innerHash, [inner]));
    const parsed = parseSafeSignable(json);
    expectKind(parsed, "transaction");
    expect(parsed.approves?.map((a) => signableHashes(a).finalHash)).to.eql([
      innerHash,
    ]);
    const tampered = JSON.parse(json);
    tampered.approves[0].tx.nonce = "10";
    expect(() => parseSafeSignable(JSON.stringify(tampered))).to.throw(
      "mismatch",
    );
  });
});
