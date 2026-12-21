import { expect, it } from "bun:test";
import { loadFixture, sample } from "./samples";

it("a fixture miss cannot invoke a real execution client", async () => {
  const { seed } = await loadFixture("kernel");
  let calls = 0;
  await expect(
    sample(
      "missing",
      seed.alloc,
      ["0xff"],
      0,
      async () => {
        calls++;
        throw Error("unexpected external process");
      },
      false,
    ),
  ).rejects.toThrow(/fixture/i);
  expect(calls).toBe(0);
});

it("a known scenario with different signed inputs cannot fall back to execution", async () => {
  const { seed } = await loadFixture("kernel");
  await expect(
    sample(
      "control-kernel-owners-allowed",
      seed.alloc,
      ["0xff"],
      0,
      async () => {
        throw Error("unexpected external process");
      },
      false,
    ),
  ).rejects.toThrow(/Changed input for fixture/);
});

it("qualifies Kernel and Nexus from the same installed Frames7579 allocation", async () => {
  const { seed: kernel } = await loadFixture("kernel");
  const { seed: nexus } = await loadFixture("nexus");
  expect(kernel.account).not.toBe(nexus.account);
  expect(kernel.entryPoint).toBe(nexus.entryPoint);
  expect(kernel.genesisHash).toBe(nexus.genesisHash);
  expect(kernel.alloc).toEqual(nexus.alloc);
});
