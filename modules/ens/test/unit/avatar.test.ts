import { describe, expect, it } from "bun:test";
import { avatarInTime } from "../../src/utils";

describe("Ens > the avatar of a name", () => {
  it("is what its server answers", async () => {
    expect(await avatarInTime(Promise.resolve("ipfs://a"), "a.eth", 20)).toBe(
      "ipfs://a",
    );
  });

  it("is an error when the server never does", async () => {
    await expect(
      avatarInTime(new Promise(() => {}), "a.eth", 20),
    ).rejects.toThrow(
      "the server that keeps the avatar of a.eth does not answer",
    );
  });
});
