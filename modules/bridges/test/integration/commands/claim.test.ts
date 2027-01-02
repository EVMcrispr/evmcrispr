import "../../setup";
import { beforeEach, describe, it } from "bun:test";
import type { Action } from "@evmcrispr/sdk";
import { isTransactionAction } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import { decodeFunctionData, parseAbi, toHex } from "viem";
import { base, mainnet } from "viem/chains";
import { decodeCctpMessage } from "../../../src/adapters/lib/cctpMessage";
import { CCTP_MESSAGE_TRANSMITTER } from "../../fixtures";
import {
  ATTESTED_MESSAGE,
  BURN_HASH,
  createCctpRunner,
  DEST_DOMAIN,
  MESSAGE,
} from "../../fixtures/cctp-transfer";
import { irisState } from "../../fixtures/msw-handlers";
import { server } from "../../setup";

const transmitterAbi = parseAbi([
  "function receiveMessage(bytes message, bytes attestation) returns (bool)",
]);

const ATTESTATION = `0x${"ab".repeat(65)}`;
const replaceWord = (
  message: string,
  start: number,
  size: number,
  value: bigint,
) =>
  message.slice(0, 2 + start * 2) +
  toHex(value, { size }).slice(2) +
  message.slice(2 + (start + size) * 2);

// `claim` and `@bridges:status` examples are hand-written in claim.md and
// status.md (below the HAND-WRITTEN marker): both need a real source
// transaction hash, which a docCase can't execute against.

describe("Bridges > commands > claim (CCTPv2)", () => {
  beforeEach(() => irisState.reset());

  it("builds receiveMessage with Circle's attestation once it is complete", async () => {
    irisState.messages = [
      {
        status: "complete",
        message: ATTESTED_MESSAGE,
        attestation: ATTESTATION,
      },
    ];

    // The burn targets Base, so the claim runs there.
    const evm = createCctpRunner(base.id);
    const actions: Action[] = await evm.interpret(`load bridges
bridges:claim ${BURN_HASH} --from-chain mainnet`);

    const txs = actions.filter(isTransactionAction);
    expect(txs).to.have.length(1);
    expect(txs[0].to).to.eq(CCTP_MESSAGE_TRANSMITTER);

    const call = decodeFunctionData({
      abi: transmitterAbi,
      data: txs[0].data!,
    });
    expect(call.functionName).to.eq("receiveMessage");
    expect(call.args[0]).to.eq(ATTESTED_MESSAGE);
    expect(call.args[1]).to.eq(ATTESTATION);

    // Sanity: the message really does target Base.
    expect(decodeCctpMessage(MESSAGE).destinationDomain).to.eq(DEST_DOMAIN);
  });

  for (const [field, message] of [
    ["amount", replaceWord(ATTESTED_MESSAGE, 148 + 68, 32, 99n)],
    ["recipient", replaceWord(ATTESTED_MESSAGE, 148 + 36, 32, 1n)],
    ["destination", replaceWord(ATTESTED_MESSAGE, 8, 4, 99n)],
    ["source messenger", replaceWord(ATTESTED_MESSAGE, 44, 32, 1n)],
    ["hook data", `${ATTESTED_MESSAGE}${"00".repeat(32)}abcd`],
  ] as const) {
    it(`refuses an attestation for a different ${field}`, async () => {
      irisState.messages = [
        { status: "complete", message, attestation: ATTESTATION },
      ];
      const error = await createCctpRunner(base.id)
        .interpret(`load bridges
bridges:claim ${BURN_HASH} --from-chain mainnet`)
        .then(
          () => "",
          (e: Error) => e.message,
        );
      expect(error).to.include("does not match");
    });
  }

  for (const [field, message] of [
    ["fee", replaceWord(ATTESTED_MESSAGE, 148 + 164, 32, 1n)],
    ["finality", replaceWord(ATTESTED_MESSAGE, 144, 4, 1999n)],
  ] as const) {
    it(`checks the executed ${field} against the burn`, async () => {
      irisState.messages = [
        { status: "complete", message, attestation: ATTESTATION },
      ];
      const error = await createCctpRunner(base.id)
        .interpret(`load bridges
bridges:claim ${BURN_HASH} --from-chain mainnet`)
        .then(
          () => "",
          (e: Error) => e.message,
        );
      expect(error).to.include("fee and finality limits");
    });
  }

  it("selects the right burn when Circle filled in the expiration block", async () => {
    const attested = ATTESTED_MESSAGE + toHex(100n, { size: 32 }).slice(2);
    const other = replaceWord(attested, 148 + 68, 32, 99n);
    irisState.messages = [other, attested].map((message) => ({
      status: "complete",
      message,
      attestation: ATTESTATION,
    }));
    const actions = await createCctpRunner(base.id).interpret(`load bridges
bridges:claim ${BURN_HASH} --from-chain mainnet`);
    const [tx] = actions.filter(isTransactionAction);
    const call = decodeFunctionData({ abi: transmitterAbi, data: tx.data! });
    expect(call.args[0]).to.equal(attested);
  });

  it("requests a new attestation only in a live direct claim", async () => {
    irisState.messages = [
      {
        status: "complete",
        message: ATTESTED_MESSAGE + toHex(1n, { size: 32 }).slice(2),
        attestation: ATTESTATION,
      },
    ];
    let posts = 0;
    server.use(
      http.post("https://iris-api.circle.com/v2/reattest/:nonce", () => {
        posts++;
        return HttpResponse.json({});
      }),
    );
    try {
      const command = `bridges:claim ${BURN_HASH} --from-chain mainnet`;
      const runner = createCctpRunner(base.id);
      const send = async () => {
        throw new Error("unexpected wallet request");
      };
      const error = async (result: Promise<unknown>) =>
        result.then(
          () => "",
          (e: Error) => e.message,
        );
      expect(
        await error(runner.interpret(`load bridges\n${command}`)),
      ).to.include("expired");
      expect(posts).to.equal(0);
      expect(
        await error(
          runner.interpret(`load bridges\nbatch (\n  ${command}\n)`, send),
        ),
      ).to.include("expired");
      expect(posts).to.equal(0);
      const controller = new AbortController();
      const cancelled = createCctpRunner(base.id, () => {
        controller.abort();
        return 0n;
      });
      expect(
        await error(
          cancelled.interpret(`load bridges\n${command}`, send, {
            signal: controller.signal,
          }),
        ),
      ).to.include("cancelled");
      expect(posts).to.equal(0);
      expect(
        await error(runner.interpret(`load bridges\n${command}`, send)),
      ).to.include("asked to sign");
      expect(posts).to.equal(1);
    } finally {
      server.resetHandlers();
    }
  });

  it("detects the adapter from the source receipt without --using", async () => {
    irisState.messages = [
      {
        status: "complete",
        message: ATTESTED_MESSAGE,
        attestation: ATTESTATION,
      },
    ];
    const evm = createCctpRunner(base.id);
    const actions = await evm.interpret(`load bridges
bridges:claim ${BURN_HASH} --from-chain mainnet`);
    expect(actions.filter(isTransactionAction)).to.have.length(1);
  });

  it("refuses to claim before the attestation is ready", async () => {
    irisState.messages = [
      {
        status: "pending_confirmations",
        message: ATTESTED_MESSAGE,
        attestation: "PENDING",
      },
    ];
    const evm = createCctpRunner(base.id);
    let error: Error | undefined;
    try {
      await evm.interpret(`load bridges
bridges:claim ${BURN_HASH} --from-chain mainnet`);
    } catch (err) {
      error = err as Error;
    }
    expect(error?.message).to.include("hasn't attested this transfer yet");
  });

  it("refuses a transfer the destination already received", async () => {
    irisState.messages = [
      {
        status: "complete",
        message: ATTESTED_MESSAGE,
        attestation: ATTESTATION,
      },
    ];
    const evm = createCctpRunner(base.id, 1n);
    let error: Error | undefined;
    try {
      await evm.interpret(`load bridges
bridges:claim ${BURN_HASH} --from-chain mainnet`);
    } catch (err) {
      error = err as Error;
    }
    expect(error?.message).to.include("already received on Base");
  });

  it("says why Circle is holding a transfer back", async () => {
    irisState.messages = [
      {
        status: "pending_confirmations",
        message: MESSAGE,
        attestation: "PENDING",
        delayReason: "insufficient_fee",
      },
    ];
    const evm = createCctpRunner(base.id);
    let error: Error | undefined;
    try {
      await evm.interpret(`load bridges
bridges:claim ${BURN_HASH} --from-chain mainnet`);
    } catch (err) {
      error = err as Error;
    }
    expect(error?.message).to.include(
      "the fee paid is too low for a fast transfer",
    );
  });

  it("rejects claiming on the wrong chain", async () => {
    irisState.messages = [
      {
        status: "complete",
        message: ATTESTED_MESSAGE,
        attestation: ATTESTATION,
      },
    ];
    const evm = createCctpRunner(mainnet.id); // the burn targets Base
    let error: Error | undefined;
    try {
      await evm.interpret(`load bridges
bridges:claim ${BURN_HASH} --from-chain mainnet`);
    } catch (err) {
      error = err as Error;
    }
    expect(error?.message).to.include(
      "this CCTP transfer targets Base; switch to it before claiming",
    );
  });

  it("rejects a transferId that is not a transaction hash", async () => {
    const evm = createCctpRunner(base.id);
    let error: Error | undefined;
    try {
      await evm.interpret(`load bridges
bridges:claim 0xdeadbeef --from-chain mainnet`);
    } catch (err) {
      error = err as Error;
    }
    expect(error?.message).to.include(
      "<transferId> must be the source-chain transaction hash",
    );
  });
});
