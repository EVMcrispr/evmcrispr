import { describe, expect, it } from "bun:test";
import { utcLabel } from "@evmcrispr/sdk";
import { base, mainnet } from "viem/chains";
import {
  opTargetChain,
  type ProofFacts,
  type WithdrawalFacts,
  withdrawalPhase,
} from "../../src/adapters/lib/opWithdrawal";
import { OP_ROUTES } from "../../src/addresses";

const FACTORY = "0x43edB88C4B80fDD2AdFF2412A7BebF9dF42cB40e";

describe("Bridges > OP Stack withdrawals > target chain", () => {
  it("names the dispute game factory the portal accepts", async () => {
    const asked: unknown[] = [];
    const l1 = {
      readContract: async (args: any) => {
        asked.push(args.address);
        return FACTORY;
      },
    } as any;
    const route = OP_ROUTES[base.id];

    const chain = await opTargetChain(l1, base, route);

    // viem's op-stack actions read it from here to find the proof; without
    // it they threw before any withdrawal could be proven.
    expect(chain.contracts.disputeGameFactory[mainnet.id].address).toBe(
      FACTORY,
    );
    expect(asked).toEqual([route.portal]);
    expect(chain.contracts.portal[mainnet.id].address).toBe(route.portal);
    expect(chain.contracts.l1StandardBridge[mainnet.id].address).toBe(
      route.l1Bridge,
    );
    expect((chain as { id?: number }).id).toBe(base.id);
  });
});

const DAY = 86_400;
const T0 = 1_797_436_379; // a game created on 16 Dec 2026, 15:52:59 UTC
const ALICE = "0x00000000000000000000000000000000000A11cE" as const;
const BOB = "0x0000000000000000000000000000000000000B0b" as const;
const GAME = "0x9318a81C1D69164035819bb60dCFef744409Ff05" as const;

const proof = (more: Partial<ProofFacts> = {}): ProofFacts => ({
  submitter: ALICE,
  game: GAME,
  provenAt: T0 + 600,
  gameCreatedAt: T0,
  gameStatus: 0,
  gameResolvedAt: 0,
  proper: true,
  finalizable: false,
  ...more,
});
// Base, December 2026: 1 day after a proof, no finality delay, games that
// say when they resolve.
const onBase = (proofs: ProofFacts[], more: Partial<WithdrawalFacts> = {}) => ({
  finalized: false,
  proofs,
  proofMaturity: DAY,
  finalityDelay: 0,
  ...more,
});
// OP Mainnet: 7 days after a proof, 3.5 days after its game resolves,
// games whose clock runs 3.5 days.
const onOp = (proofs: ProofFacts[]) =>
  onBase(proofs, { proofMaturity: 7 * DAY, finalityDelay: 302_400 });

describe("Bridges > OP Stack withdrawals > phase", () => {
  it("is finalized once the portal says so", () => {
    expect(withdrawalPhase(onBase([proof()], { finalized: true }))).toEqual({
      kind: "finalized",
    });
  });

  it("needs a proof when there is none", () => {
    expect(withdrawalPhase(onBase([]))).toEqual({
      kind: "needs-proof",
      reproving: false,
    });
  });

  it("finalizes with whichever proof the portal accepts, whoever sent it", () => {
    const phase = withdrawalPhase(
      onBase([proof(), proof({ submitter: BOB, finalizable: true })]),
    );
    expect(phase).toEqual({ kind: "ready-to-finalize", submitter: BOB });
  });

  it("on Base, waits for the game when it resolves after the proof matures", () => {
    const resolves = T0 + 5 * DAY;
    const phase = withdrawalPhase(
      onBase([proof({ gameExpectedResolution: resolves })]),
    );
    expect(phase).toEqual({
      kind: "waiting-to-finalize",
      provenAt: T0 + 600,
      maturesAt: T0 + 600 + DAY + 1,
      resolvesAt: resolves,
      finalizableAt: resolves,
    });
  });

  it("waits for the proof when it matures after its game resolves", () => {
    const phase = withdrawalPhase(
      onBase([proof({ gameStatus: 2, gameResolvedAt: T0 + 3600 })]),
    );
    expect(phase).toMatchObject({ finalizableAt: T0 + 600 + DAY + 1 });
  });

  it("on OP Mainnet, counts the clock and the finality delay of the game", () => {
    const phase = withdrawalPhase(onOp([proof({ gameMaxClock: 302_400 })]));
    // Resolves 3.5 days after it was created, valid 3.5 days later: before
    // the proof's 7 days are over.
    expect(phase).toMatchObject({
      resolvesAt: T0 + 2 * 302_400,
      finalizableAt: T0 + 600 + 7 * DAY + 1,
    });
  });

  it("gives no date when the game does not say when it resolves", () => {
    const phase = withdrawalPhase(onBase([proof()]));
    expect(phase).toMatchObject({
      kind: "waiting-to-finalize",
      finalizableAt: undefined,
    });
  });

  it("proves again when every proof's game was invalidated or lost", () => {
    const phase = withdrawalPhase(
      onBase([
        proof({ proper: false }),
        proof({ submitter: BOB, gameStatus: 1 }),
      ]),
    );
    expect(phase).toEqual({ kind: "needs-proof", reproving: true });
  });

  it("keeps waiting on a proof that still counts beside one that does not", () => {
    const phase = withdrawalPhase(
      onBase([
        proof({ proper: false }),
        proof({ submitter: BOB, gameExpectedResolution: T0 + DAY * 2 }),
      ]),
    );
    expect(phase).toMatchObject({
      kind: "waiting-to-finalize",
      finalizableAt: T0 + DAY * 2,
    });
  });

  it("writes dates in UTC", () => {
    expect(utcLabel(T0 + 5 * DAY)).toBe("21 Dec 2026, 15:52 UTC");
  });
});
