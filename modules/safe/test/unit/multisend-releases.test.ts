import { describe, it } from "bun:test";
import type { TransactionAction } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import {
  type Address,
  createPublicClient,
  custom,
  encodeFunctionData,
  type PublicClient,
  zeroAddress,
} from "viem";
import {
  batchDeployment,
  CANONICAL_DEPLOYMENT,
  MULTISEND_RELEASES,
} from "../../src/addresses";
import { assessSafeTx, SAFE_SELF_ABI } from "../../src/utils/assess";
import { buildSafeTx, buildSafeTxContent } from "../../src/utils/safeTx";
import {
  decodeSafeTxCalls,
  expectKind,
  transactionSignable,
} from "../../src/utils/signables";

const SAFE = "0x1111111111111111111111111111111111111111" as const;
const A = "0x2222222222222222222222222222222222222222" as const;
const B = "0x3333333333333333333333333333333333333333" as const;
const R141 = MULTISEND_RELEASES.find((r) => r.release === "1.4.1")!;
const TWO: TransactionAction[] = [{ to: A }, { to: B }];

/** A chain whose only contracts are `holds`; it answers nothing but code. */
const chainHolding = (holds: Address[]) =>
  createPublicClient({
    transport: custom({
      request: async ({ method, params }) => {
        if (method !== "eth_getCode") throw new Error(`RPC ${method}`);
        const [address] = params as [string];
        return holds.some((h) => h.toLowerCase() === address.toLowerCase())
          ? "0x6080"
          : "0x";
      },
    }),
  }) as PublicClient;

describe("Safe > MultiSend of older releases", () => {
  it("batches through the v1.4.1 MultiSend on a chain without v1.5.0", async () => {
    const deployment = await batchDeployment(
      chainHolding([R141.multiSend, R141.multiSendCallOnly]),
      1101,
      TWO,
    );
    expect(deployment.multiSendCallOnly).to.equal(R141.multiSendCallOnly);
    expect(deployment.multiSend).to.equal(R141.multiSend);
    expect(buildSafeTxContent(TWO, deployment).to).to.equal(
      R141.multiSendCallOnly,
    );
  });

  it("keeps the v1.5.0 MultiSend where the chain holds it", async () => {
    const deployment = await batchDeployment(
      chainHolding([
        CANONICAL_DEPLOYMENT.multiSend,
        CANONICAL_DEPLOYMENT.multiSendCallOnly,
        R141.multiSend,
        R141.multiSendCallOnly,
      ]),
      1,
      TWO,
    );
    expect(deployment.multiSendCallOnly).to.equal(
      CANONICAL_DEPLOYMENT.multiSendCallOnly,
    );
  });

  it("reads no code for a single call", async () => {
    const deployment = await batchDeployment(chainHolding([]), 1, [{ to: A }]);
    expect(deployment).to.equal(CANONICAL_DEPLOYMENT);
  });

  it("refuses a batch where no MultiSend has code", async () => {
    const deployment = await batchDeployment(chainHolding([]), 1, TWO);
    expect(() => buildSafeTxContent(TWO, deployment)).to.throw(
      "no Safe MultiSend contract",
    );
  });

  it("decodes and trusts a v1.4.1 call-only batch in the review", async () => {
    const deployment = await batchDeployment(
      chainHolding([R141.multiSend, R141.multiSendCallOnly]),
      1101,
      TWO,
    );
    const tx = buildSafeTx(
      [
        { to: A, value: 2n },
        { to: B, value: 1n },
      ],
      13n,
      deployment,
    );
    const signable = transactionSignable(1101, SAFE, tx);
    expectKind(signable, "transaction");
    const calls = decodeSafeTxCalls(signable);
    expect(calls[0].decoded.status).to.equal("decoded");
    expect(calls[0].decoded.calls?.map((c) => c.to)).to.eql([A, B]);
    expect(assessSafeTx(SAFE, tx, calls, CANONICAL_DEPLOYMENT)).to.eql([]);
  });

  it("decodes and trusts a v1.4.1 full MultiSend batch in the review", () => {
    const tx = { ...buildSafeTx(TWO, 0n), to: R141.multiSend };
    const signable = transactionSignable(1, SAFE, tx);
    expectKind(signable, "transaction");
    const calls = decodeSafeTxCalls(signable);
    expect(calls[0].decoded.status).to.equal("decoded");
    expect(assessSafeTx(SAFE, tx, calls, CANONICAL_DEPLOYMENT)).to.eql([]);
  });

  it("checks a zero `to` in a v1.5.0 batch as a call to the Safe itself", () => {
    // v1.5.0's MultiSend sends `to = 0x0` to the Safe: an owner added that
    // way is the Safe's own addOwnerWithThreshold and must be reviewed.
    const addOwner = encodeFunctionData({
      abi: SAFE_SELF_ABI,
      functionName: "addOwnerWithThreshold",
      args: [B, 1n],
    });
    const hidden = (multiSendCallOnly: Address) => {
      const tx = {
        ...buildSafeTx(
          [
            { to: A, value: 1n },
            { to: zeroAddress, data: addOwner },
          ],
          0n,
        ),
        to: multiSendCallOnly,
      };
      const signable = transactionSignable(1, SAFE, tx);
      expectKind(signable, "transaction");
      const calls = decodeSafeTxCalls(signable);
      return {
        target: calls[0].decoded.calls?.[1].to,
        checks: assessSafeTx(SAFE, tx, calls, CANONICAL_DEPLOYMENT).map(
          (f) => f.check,
        ),
      };
    };

    const v150 = hidden(CANONICAL_DEPLOYMENT.multiSendCallOnly);
    expect(v150.target).to.equal(SAFE);
    expect(v150.checks).to.include("new-owners");

    // Before v1.5.0 the same entry calls the zero address.
    const v141 = hidden(R141.multiSendCallOnly);
    expect(v141.target).to.equal(zeroAddress);
    expect(v141.checks).not.to.include("new-owners");
  });
});
