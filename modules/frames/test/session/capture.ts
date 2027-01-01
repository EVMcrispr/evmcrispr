// Explicit maintenance command. Never imported by tests or by the operator.
import assert from "node:assert/strict";
import { padHex } from "viem";
import { openSession } from "../../scripts/session/operator";
import {
  nethermind,
  transitionFromState,
} from "../../scripts/session/transition";
import { loadFixture, nameOf, recording, sample } from "./samples";

assert(recording, "Explicit session recording required");
const client = await nethermind();
const first = padHex("0xbeef", { size: 20 });
const second = padHex("0xdead", { size: 20 });
const denied = padHex("0x9992", { size: 20 });
for (const profile of ["kernel", "nexus", "plain", "safe7579", "protected"]) {
  const qualified = await loadFixture(profile);
  const { seed } = qualified;
  const session = await openSession(":memory:", qualified, {
    ...client,
    async execute(initial, raw, revision) {
      return sample(
        nameOf(profile, revision, raw),
        initial,
        [raw],
        revision,
        () => transitionFromState(initial, [raw], undefined, revision),
      );
    },
  });
  try {
    for (const k1 of seed.validator
      ? [false, true]
      : profile === "kernel"
        ? [false, false]
        : [false]) {
      for (const rollback of [false, true]) {
        const intent = {
          sessionId: session.info().sessionId,
          account: seed.account,
          maxFeeWei: "10000000000000000",
          ...(k1
            ? { validator: seed.validator }
            : seed.threshold === 2
              ? { signers: seed.owners.slice(0, 2) }
              : {}),
          calls: [
            { to: first, value: "7" },
            {
              to: profile === "protected" && rollback ? denied : second,
              value: profile !== "protected" && rollback ? "13" : "12",
            },
          ],
        };
        const review = await session.prepare(intent);
        assert.equal(review.execution, rollback ? "reverted" : "success");
        const result = await session.commit(intent, review.digest);
        console.log(profile, result.revision, result.status, result.gasUsed);
      }
    }
  } finally {
    session.close();
  }
}
