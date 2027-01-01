import { progressOf } from "@evmcrispr/test-utils/evml";
import "../../setup";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Action } from "@evmcrispr/sdk";
import { BindingsSpace, phrase } from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import type { Log } from "viem";
import { base, mainnet } from "viem/chains";
import native from "../../../src/adapters/native";
import type { TransferStage } from "../../../src/adapters/types";
import { claimTiming } from "../../../src/commands/claim";
import { ambiguousTransfer } from "../../../src/utils/detect";
import { transferTiming } from "../../../src/utils/follow";
import { NotClaimableYet } from "../../../src/utils/wait";
import { USDC_MAINNET } from "../../fixtures";
import {
  ACCOUNT,
  ATTESTED_MESSAGE,
  BURN_HASH,
  createCctpRunner,
  MESSAGE,
} from "../../fixtures/cctp-transfer";
import { irisState } from "../../fixtures/msw-handlers";

// One box goes from the approval to the arrival.

const ATTESTATION = `0x${"ab".repeat(65)}`;
const pending = (delayReason?: string) => ({
  status: "pending_confirmations",
  message: MESSAGE,
  attestation: "PENDING",
  delayReason,
});
const attested = {
  status: "complete",
  message: ATTESTED_MESSAGE,
  attestation: ATTESTATION,
};
const mined = {
  status: "success",
  blockNumber: 1n,
  transactionHash: BURN_HASH,
};
const timing = { ...transferTiming };
const claims = { ...claimTiming };

/** A run whose sends are mined at once, and the snapshots of its boxes.
 *  `onDetail` sees each detail as it is shown. */
function runOn(
  chainId: number,
  script: string,
  {
    usedNonce = 0n as bigint | (() => bigint),
    onDetail = (_detail: string) => {},
    signal = undefined as AbortSignal | undefined,
    send = async (_action: Action): Promise<unknown> => mined,
  } = {},
) {
  const snapshots: Entry[] = [];
  const evm = createCctpRunner(chainId, usedNonce, (snapshot) => {
    snapshots.push(snapshot);
    onDetail(snapshot.detail ?? "");
  });
  return {
    snapshots,
    value: (name: string) => String(evm.getBinding(name, BindingsSpace.USER)),
    done: evm.interpret(`load bridges\n${script}`, send, { signal }),
  };
}
const ids = (snapshots: Entry[]) => new Set(snapshots.map((s) => s.id));
const details = (snapshots: Entry[]) => [
  ...new Set(snapshots.map((s) => s.detail)),
];

const BRIDGE = `bridges:bridge 100e6 ${USDC_MAINNET} to base --using CCTPv2`;

describe("Bridges > following a transfer", () => {
  beforeEach(() => {
    irisState.reset();
    transferTiming.every = 5;
    claimTiming.every = 5;
  });
  afterEach(() => {
    Object.assign(transferTiming, timing);
    Object.assign(claimTiming, claims);
  });

  it("goes from the approval to the attestation in one box", async () => {
    irisState.messages = [pending()];
    const { snapshots, done } = runOn(mainnet.id, BRIDGE, {
      onDetail: (detail) => {
        if (detail.startsWith("Waiting for Circle"))
          irisState.messages = [pending("insufficient_fee")];
        if (detail.startsWith("Delayed")) irisState.messages = [attested];
      },
    });
    await done;
    expect(ids(snapshots).size).toBe(1);
    expect(details(snapshots)).toEqual([
      "1 of 2, approve 100 USDC: waiting for wallet…",
      "1 of 2, approve 100 USDC: confirmed in block 1",
      "2 of 2, send: waiting for wallet…",
      "2 of 2, send: confirmed in block 1",
      "Waiting for Circle's attestation",
      "Delayed: the fee paid is too low for a fast transfer, so it waits for the source chain to finalize",
      "Attested. Run `bridges:claim` on Base to receive it",
    ]);
    const last = snapshots.at(-1)!;
    expect(last.title).toBe("Bridge 100 USDC Ethereum → Base (CCTP)");
    expect(last.state).toBe("done");
    expect(progressOf(last)).toEqual([3, 4]);
  });

  it("is waited for in its own box, and then read and claimed by name", async () => {
    irisState.messages = [pending()];
    const sent: Action[] = [];
    let used = 0n;
    const { snapshots, value, done } = runOn(
      mainnet.id,
      `${BRIDGE} --async true => [$transfer]
set $before @bridges:status($transfer)
wait for $transfer
set $after @bridges:status($transfer)
set $hash $transfer
switch base
bridges:claim $transfer`,
      {
        usedNonce: () => used,
        send: async (action) => {
          sent.push(action);
          if (sent.length === 4) used = 1n;
          return mined;
        },
        onDetail: (detail) => {
          if (detail.startsWith("Waiting for Circle"))
            setTimeout(() => {
              irisState.messages = [attested];
            }, 20);
        },
      },
    );
    await done;
    const titles = new Set(snapshots.map((s) => s.title));
    expect([...titles].filter((t) => t.startsWith("Bridge"))).toHaveLength(1);
    expect(["$before", "$after", "$hash"].map(value)).toEqual([
      "pending",
      "claimable",
      BURN_HASH,
    ]);
    expect([...titles].some((t) => t.startsWith("Claim"))).toBe(true);
  });

  it("says it was received when someone claimed it meanwhile", async () => {
    irisState.messages = [attested];
    const { snapshots, done } = runOn(mainnet.id, BRIDGE, { usedNonce: 1n });
    await done;
    expect(snapshots.at(-1)).toMatchObject({
      state: "done",
      detail: "Received 100 USDC",
    });
    expect(progressOf(snapshots.at(-1)!)).toEqual([4, 4]);
  });

  it("follows in a box of its own after a batch", async () => {
    irisState.messages = [attested];
    const { snapshots, done } = runOn(
      mainnet.id,
      `batch (\n  ${BRIDGE} --async true\n)`,
    );
    await done;
    const [batch, own] = [...ids(snapshots)];
    expect(snapshots.at(-1)).toMatchObject({
      id: own,
      parent: batch,
      state: "done",
      detail: "Attested. Run `bridges:claim` on Base to receive it",
    });
  });

  it("stops following when the run is cancelled, the transfer going on", async () => {
    irisState.messages = [pending()];
    const controller = new AbortController();
    const { snapshots, done } = runOn(mainnet.id, `${BRIDGE} --async true`, {
      signal: controller.signal,
      onDetail: (detail) => {
        if (detail.startsWith("Waiting for Circle")) controller.abort();
      },
    });
    // Everything was sent: the run succeeded and only stops following.
    await done;
    expect(snapshots.at(-1)).toMatchObject({
      state: "stopped",
      detail: "Stopped following",
    });
  });

  it("goes on once it can be claimed, and not before", async () => {
    irisState.messages = [pending()];
    const seen: string[] = [];
    const { value, done } = runOn(
      mainnet.id,
      `${BRIDGE} => [$transfer]\nset $after @bridges:status($transfer)`,
      {
        onDetail: (detail) => {
          seen.push(detail);
          if (detail.startsWith("Waiting for Circle"))
            setTimeout(() => {
              irisState.messages = [attested];
            }, 20);
        },
      },
    );
    await done;
    expect(value("$after")).toBe("claimable");
    expect(seen.some((d) => d.startsWith("Waiting for Circle"))).toBe(true);
  });

  it("stops the script when the run is cancelled while it waits", async () => {
    irisState.messages = [pending()];
    const controller = new AbortController();
    const { done } = runOn(mainnet.id, `${BRIDGE}\nset $after 1`, {
      signal: controller.signal,
      onDetail: (detail) => {
        if (detail.startsWith("Waiting for Circle")) controller.abort();
      },
    });
    await expect(done).rejects.toThrow("ancelled");
  });

  it("opens no box of its own when the actions are only collected", async () => {
    const snapshots: Entry[] = [];
    const evm = createCctpRunner(mainnet.id, 0n, (s) => snapshots.push(s));
    const actions = await evm.interpret(`load bridges\n${BRIDGE}`);
    expect(actions).toHaveLength(2);
    expect(snapshots).toEqual([]);
  });

  it("claims in a box that starts where the transfer is", async () => {
    irisState.messages = [attested];
    let claimed = false;
    // The node answers "not received" once more after the claim is mined.
    let stale = 1;
    const { snapshots, done } = runOn(
      base.id,
      `bridges:claim ${BURN_HASH} --from-chain mainnet`,
      {
        usedNonce: () => (claimed && stale-- <= 0 ? 1n : 0n),
        send: async () => {
          claimed = true;
          return mined;
        },
      },
    );
    await done;
    expect(ids(snapshots).size).toBe(1);
    expect(snapshots[0]).toMatchObject({
      title: "Claim 100 USDC Ethereum → Base (CCTP)",
    });
    expect(snapshots[0].detail).toBe("Waiting for wallet…");
    expect(progressOf(snapshots[0])).toEqual([2, 3]);
    expect(snapshots.at(-1)).toMatchObject({
      state: "done",
      detail: "Received 100 USDC",
    });
    expect(progressOf(snapshots.at(-1)!)).toEqual([3, 3]);
  });

  it("does not guess when a transaction holds several transfers", () => {
    const log = (topic: string) =>
      ({
        topics: [topic],
        address: "0x4200000000000000000000000000000000000016",
      }) as unknown as Log;
    const passed =
      "0x02a52367d10742d8032712c1bb8e0144ff1ec5ffda1ed7d70bb05a2744955054";
    const src = (logs: Log[]) => ({
      chainId: base.id,
      hash: BURN_HASH,
      logs,
    });
    expect(ambiguousTransfer(native, src([log(passed)]))).toBe(false);
    expect(ambiguousTransfer(native, src([log(passed), log(passed)]))).toBe(
      true,
    );
  });
});

describe("Bridges > a claim made too early", () => {
  const original = { buildClaim: native.buildClaim, stage: native.stage };
  const CLAIM = `bridges:claim ${BURN_HASH} --from-chain mainnet --using NativeBridge`;
  const soon = (seconds: number): TransferStage => ({
    over: 0,
    detail: phrase("Proven. Waiting to finalize"),
    eta: {
      label: "Finalizable in",
      due: "Finalizable any moment",
      until: Math.floor(Date.now() / 1000) + seconds,
    },
  });
  /** A claim that is early once, by `seconds`. */
  function early(seconds: number) {
    let calls = 0;
    native.buildClaim = async () => {
      if (calls++ === 0)
        throw new NotClaimableYet(
          "this withdrawal was proven",
          soon(seconds),
          "2.5 ETH",
        );
      return {
        actions: [{ to: ACCOUNT, data: "0x" }],
        step: { does: "finalize it", noun: "finalization" },
        before: 1,
        amount: "2.5 ETH",
      };
    };
    native.stage = async () => ({
      over: 1,
      end: "done",
      detail: phrase("Finalized. 2.5 ETH received"),
    });
  }
  beforeEach(() => {
    transferTiming.every = 5;
    claimTiming.every = 5;
  });
  afterEach(() => {
    Object.assign(native, original);
    Object.assign(transferTiming, timing);
    Object.assign(claimTiming, claims);
  });

  it("waits with a countdown when it is due within the hour", async () => {
    early(1);
    const { snapshots, done } = runOn(base.id, CLAIM);
    await done;
    expect(ids(snapshots).size).toBe(1);
    expect(snapshots.some((s) => s.eta?.label === "Finalizable in")).toBe(true);
    // Its bar is as long while it counts down as once it is sent.
    const lengths = snapshots.map((s) => s.steps?.length);
    expect(new Set(lengths)).toEqual(new Set([lengths.at(-1)]));
    expect(details(snapshots)).toEqual([
      "Proven. Waiting to finalize",
      "Waiting for wallet…",
      "Confirmed in block 1",
      "Finalized. 2.5 ETH received",
    ]);
    expect(snapshots.at(-1)).toMatchObject({
      title: "Claim 2.5 ETH Ethereum → Base (native)",
      state: "done",
    });
  });

  it("fails with the date when it is further away", async () => {
    early(2 * 3600);
    const { snapshots, done } = runOn(base.id, CLAIM);
    await expect(done).rejects.toThrow("this withdrawal was proven");
    expect(snapshots).toEqual([]);
  });

  it("stops waiting when the run is cancelled", async () => {
    early(600);
    const controller = new AbortController();
    const { done } = runOn(base.id, CLAIM, {
      signal: controller.signal,
      onDetail: () => controller.abort(),
    });
    await expect(done).rejects.toThrow("cancelled");
  });
});
