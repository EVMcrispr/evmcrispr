import "../setup";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { stageTiming } from "@evmcrispr/sdk";
import { runBoxes } from "@evmcrispr/test-utils/evml";

const MANAGER = "0x2222222222222222222222222222222222222222";
const TARGET = "0x3333333333333333333333333333333333333333";
const ADMIN = "0xc125218F4Df091eE40624784caF7F47B9738086f";
const NOBODY = "0x0000000000000000000000000000000000000000";
const now = () => Math.floor(Date.now() / 1000);

describe("ACL > boxes", () => {
  const timing = { ...stageTiming };
  beforeAll(() => {
    stageTiming.every = 5;
  });
  afterAll(() => {
    Object.assign(stageTiming, timing);
  });

  it("waits for a scheduled operation", async () => {
    let at = 0;
    const { last, details } = await runBoxes(
      `load acl\nacl:schedule ${MANAGER} ${TARGET} "mint(address,uint256)" ${ADMIN} 1`,
      {
        reads: {
          "getSchedule(bytes32) view returns (uint48)": () =>
            (at ||= now() + 2),
        },
      },
    );
    expect(details).toContain("Scheduled");
    expect(last).toMatchObject({
      title: `Schedule mint on ${TARGET}`,
      state: "done",
      detail: "Ready. Run `acl:execute-scheduled` next",
    });
  });

  const TRANSFER = `load acl\nacl:begin-default-admin-transfer ${TARGET} ${ADMIN}`;

  it("ends an admin transfer with the date it can be accepted on", async () => {
    const { last } = await runBoxes(TRANSFER, {
      reads: {
        "pendingDefaultAdmin() view returns (address,uint48)": [
          ADMIN,
          2_000_000_000,
        ],
      },
    });
    expect(last).toMatchObject({
      title: `Transfer the admin role to ${ADMIN}`,
      state: "done",
      detail:
        "Started, the new admin accepts it after the delay. Acceptable from 18 May 2033, 03:33 UTC",
    });
  });

  it("tells an accepted transfer from a cancelled one", async () => {
    const run = (admin: string) =>
      runBoxes(TRANSFER, {
        reads: {
          "pendingDefaultAdmin() view returns (address,uint48)": [NOBODY, 0],
          "defaultAdmin() view returns (address)": admin,
        },
      });
    expect((await run(ADMIN)).last.detail).toBe("Accepted by the new admin");
    expect((await run(MANAGER)).last).toMatchObject({
      state: "stopped",
      detail: "Cancelled on-chain",
    });
  });

  const DELAY = `load acl\nacl:change-default-admin-delay ${TARGET} 5d`;

  it("ends a change of the admin delay with the date it applies from", async () => {
    const { last } = await runBoxes(DELAY, {
      reads: {
        "pendingDefaultAdminDelay() view returns (uint48,uint48)": [
          432_000, 2_000_000_000,
        ],
      },
    });
    expect(last).toMatchObject({
      title: `Change the admin transfer delay of ${TARGET}`,
      state: "done",
      detail: "Scheduled. Applies from 18 May 2033, 03:33 UTC",
    });
  });

  it("tells a delay that applies already from a cancelled change", async () => {
    const run = (current: number) =>
      runBoxes(DELAY, {
        reads: {
          "pendingDefaultAdminDelay() view returns (uint48,uint48)": [0, 0],
          "defaultAdminDelay() view returns (uint48)": current,
        },
      });
    expect((await run(432_000)).last).toMatchObject({
      state: "done",
      detail: "The new delay applies",
    });
    expect((await run(86_400)).last).toMatchObject({
      state: "stopped",
      detail: "Cancelled on-chain",
    });
  });
});
