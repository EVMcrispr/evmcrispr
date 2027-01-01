import { describe, it } from "bun:test";
import type { TransactionAction } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import {
  type Address,
  createPublicClient,
  custom,
  encodeFunctionData,
  encodeFunctionResult,
  type PublicClient,
  parseAbi,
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

const VERSION_ABI = parseAbi(["function VERSION() view returns (string)"]);

/** A chain whose only contracts are `holds`, and `SAFE` when `version` is
 *  given: a Safe of that release, on `singleton` (by default one the module
 *  does not know). It answers nothing but code, storage and `VERSION()`. */
const chainHolding = (
  holds: Address[],
  version?: string,
  singleton: Address = zeroAddress,
) =>
  createPublicClient({
    transport: custom({
      request: async ({ method, params }) => {
        if (method === "eth_getBlockByNumber")
          return {
            number: "0x10",
            hash: `0x${"ab".repeat(32)}`,
            timestamp: "0x65000000",
          };
        const [address] = params as [string];
        const is = (a: string) => a.toLowerCase() === address.toLowerCase();
        if (method === "eth_getCode")
          return holds.some(is) || (version && is(SAFE)) ? "0x6080" : "0x";
        if (method === "eth_getStorageAt")
          return `0x${singleton.slice(2).toLowerCase().padStart(64, "0")}`;
        if (method === "eth_call") {
          const { to } = (params as [{ to: string }])[0];
          if (!version || to.toLowerCase() !== SAFE.toLowerCase())
            throw new Error("execution reverted");
          return encodeFunctionResult({
            abi: VERSION_ABI,
            functionName: "VERSION",
            result: version,
          });
        }
        throw new Error(`RPC ${method}`);
      },
    }),
  }) as PublicClient;

const release = (name: string) =>
  MULTISEND_RELEASES.find((r) => r.release === name)!;

const EVERY_MULTISEND = MULTISEND_RELEASES.flatMap((r) => [
  r.multiSend,
  r.multiSendCallOnly,
]);

describe("Safe > MultiSend of the Safe's own release", () => {
  it("batches a v1.4.1 Safe through the v1.4.1 MultiSend, though v1.5.0 is there", async () => {
    const deployment = await batchDeployment(
      chainHolding(EVERY_MULTISEND, "1.4.1"),
      TWO,
      SAFE,
    );
    expect(deployment.multiSendCallOnly).to.equal(R141.multiSendCallOnly);
    expect(deployment.multiSend).to.equal(R141.multiSend);
    expect(buildSafeTxContent(TWO, deployment).to).to.equal(
      R141.multiSendCallOnly,
    );
  });

  it("batches through the MultiSend of the Safe singleton's own deployment", async () => {
    for (const name of ["1.3.0", "1.3.0 eip155", "1.4.1", "1.5.0 CREATE2"]) {
      const own = release(name);
      for (const singleton of own.singletons) {
        const deployment = await batchDeployment(
          // The version answered is ignored: the singleton decides.
          chainHolding(EVERY_MULTISEND, "9.9.9", singleton),
          TWO,
          SAFE,
        );
        expect(buildSafeTxContent(TWO, deployment).to).to.equal(
          own.multiSendCallOnly,
        );
        expect(deployment.multiSend).to.equal(own.multiSend);
      }
    }
  });

  it("refuses where the singleton's deployment has no MultiSend, though its release's other one has", async () => {
    const deployment = await batchDeployment(
      chainHolding(
        [release("1.3.0").multiSendCallOnly],
        "1.3.0",
        release("1.3.0 eip155").singletons[0],
      ),
      TWO,
      SAFE,
    );
    expect(() => buildSafeTxContent(TWO, deployment)).to.throw(
      `the Safe v1.3.0 MultiSendCallOnly (${release("1.3.0 eip155").multiSendCallOnly}) has no code on this chain`,
    );
  });

  it("batches a Safe before v1.3.0 through the v1.3.0 MultiSend", async () => {
    const deployment = await batchDeployment(
      chainHolding(EVERY_MULTISEND, "1.1.1"),
      TWO,
      SAFE,
    );
    expect(deployment.multiSendCallOnly).to.equal(
      release("1.3.0").multiSendCallOnly,
    );
  });

  it("batches a v1.3.0 Safe on an unknown singleton through a v1.3.0 MultiSend the chain holds", async () => {
    const eip155 = release("1.3.0 eip155");
    const deployment = await batchDeployment(
      chainHolding([eip155.multiSendCallOnly, R141.multiSendCallOnly], "1.3.0"),
      TWO,
      SAFE,
    );
    expect(buildSafeTxContent(TWO, deployment).to).to.equal(
      eip155.multiSendCallOnly,
    );
  });

  it("refuses a v1.4.1 Safe's batch where only another release's MultiSend has code", async () => {
    const deployment = await batchDeployment(
      chainHolding(
        [
          CANONICAL_DEPLOYMENT.multiSend,
          CANONICAL_DEPLOYMENT.multiSendCallOnly,
        ],
        "1.4.1",
      ),
      TWO,
      SAFE,
    );
    expect(() => buildSafeTxContent(TWO, deployment)).to.throw(
      `the Safe v1.4.1 MultiSendCallOnly (${R141.multiSendCallOnly} or ${release("1.4.1 zksync").multiSendCallOnly}) has no code on this chain`,
    );
  });

  it("refuses the batch of a Safe whose release has no MultiSend it knows", async () => {
    const deployment = await batchDeployment(
      chainHolding(EVERY_MULTISEND, "2.0.0"),
      TWO,
      SAFE,
    );
    expect(() => buildSafeTxContent(TWO, deployment)).to.throw(
      "Safe v2.0.0 has no MultiSendCallOnly this module knows",
    );
  });

  it("batches a v1.5.0 Safe, or none, through the v1.5.0 MultiSend", async () => {
    for (const safe of [SAFE, undefined]) {
      const deployment = await batchDeployment(
        chainHolding(EVERY_MULTISEND, "1.5.0"),
        TWO,
        safe,
      );
      expect(deployment.multiSendCallOnly).to.equal(
        CANONICAL_DEPLOYMENT.multiSendCallOnly,
      );
    }
  });

  it("needs no MultiSend for a single call", async () => {
    const deployment = await batchDeployment(chainHolding([]), [{ to: A }]);
    expect(deployment).to.equal(CANONICAL_DEPLOYMENT);
  });

  it("refuses a batch where no MultiSend has code", async () => {
    const deployment = await batchDeployment(chainHolding([]), TWO);
    expect(() => buildSafeTxContent(TWO, deployment)).to.throw(
      `the Safe v1.5.0 MultiSendCallOnly (${CANONICAL_DEPLOYMENT.multiSendCallOnly}) has no code`,
    );
  });

  it("decodes and trusts a v1.4.1 call-only batch in the review", async () => {
    const deployment = await batchDeployment(
      chainHolding([R141.multiSend, R141.multiSendCallOnly], "1.4.1"),
      TWO,
      SAFE,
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
    expect(assessSafeTx(SAFE, tx, calls)).to.eql([]);
  });

  it("decodes and trusts a v1.4.1 full MultiSend batch in the review", () => {
    const tx = { ...buildSafeTx(TWO, 0n), to: R141.multiSend };
    const signable = transactionSignable(1, SAFE, tx);
    expectKind(signable, "transaction");
    const calls = decodeSafeTxCalls(signable);
    expect(calls[0].decoded.status).to.equal("decoded");
    expect(assessSafeTx(SAFE, tx, calls)).to.eql([]);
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
        checks: assessSafeTx(SAFE, tx, calls).map((f) => f.check),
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
