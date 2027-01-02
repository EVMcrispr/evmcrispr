import { describe, expect, it } from "bun:test";
import type { PublicClient } from "viem";
import type { Module } from "../../src/Module";
import { Phrase, phrase } from "../../src/utils/phrase";
import {
  sighting,
  type TokenVote,
  tokenVoteStage,
} from "../../src/utils/stages";

const now = () => BigInt(Math.floor(Date.now() / 1000));
const client = {
  getBlock: async () => ({ timestamp: now() }),
} as unknown as PublicClient;

const read = async (vote: Partial<TokenVote>) => {
  const stage = await tokenVoteStage(client, {
    open: true,
    passed: false,
    yes: 31n,
    no: 69n,
    threshold: 50n,
    one: 100n,
    turnout: 100n,
    minTurnout: 100n,
    quorum: true,
    ends: now() + 30n,
    next: phrase("Execute it"),
    ...vote,
  });
  const detail = await Phrase.read(stage.detail as Phrase, {} as Module);
  return { detail, end: stage.end, done: stage.amount?.[0] };
};

describe("a token vote", () => {
  it("says what it has of what it needs, and fills with what it lacks most", async () => {
    expect(await read({})).toEqual({
      detail: "31% of the 50% support needed",
      end: undefined,
      done: 62,
    });
    expect(
      await read({
        name: "Vote 4",
        yes: 80n,
        no: 20n,
        turnout: 10n,
        quorum: false,
      }),
    ).toEqual({
      detail: "Vote 4: 80% support, quorum not reached yet",
      end: undefined,
      done: 10,
    });
    expect((await read({ yes: 0n, no: 0n })).detail).toBe(
      "0% of the 50% support needed",
    );
  });

  it("compares the votes themselves, not the percentages it shows", async () => {
    expect((await read({ yes: 4996n, no: 5004n })).detail).toBe(
      "49.9% of the 50% support needed",
    );
    expect((await read({ yes: 5004n, no: 4996n })).detail).toBe("50% support");
  });

  it("ends as its contract says", async () => {
    const over = { open: false, ends: now() - 1n };
    expect(await read({ ...over, passed: true, yes: 58n, no: 42n })).toEqual({
      detail: "Passed with 58% support. Execute it",
      end: "done",
      done: 100,
    });
    expect(await read({ ...over, name: "Vote 4" })).toMatchObject({
      detail: "Vote 4 was rejected with 31% support",
      end: "failed",
    });
    expect(await read({ ...over, quorum: false })).toMatchObject({
      detail: "Rejected: quorum not reached",
      end: "failed",
    });
    expect((await read({ ...over, open: true })).end).toBeUndefined();
  });
});

describe("a sighting", () => {
  it("takes three readings to miss what was never seen, and one after", () => {
    const never = sighting();
    expect([never.gone(), never.gone(), never.gone()]).toEqual([
      false,
      false,
      true,
    ]);
    const once = sighting();
    expect(once.gone()).toBe(false);
    once.seen();
    expect(once.gone()).toBe(true);
  });
});
