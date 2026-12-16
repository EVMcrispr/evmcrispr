import { describe, expect, it } from "bun:test";
import { isCid } from "../../src/utils/verifiedIpfs";

describe("isCid", () => {
  it("accepts a CIDv0 and a base32 CIDv1", () => {
    expect(isCid("QmaEV6GJaqvXwjheUSWcbAe6VmeGKyvz2Zt6YTJS8WPn7c")).toBe(true);
    expect(
      isCid("bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi"),
    ).toBe(true);
  });

  it("answers false, without throwing, for anything else", () => {
    for (const s of [
      undefined,
      "",
      "Qm",
      "hello",
      "not-a-cid",
      "0x1234",
      "b",
      "z",
      "f",
      "fzz",
      "bafy!!!",
      "zQm",
      "b".repeat(10_000),
      // Refused before decoding: base58 decodes in quadratic time.
      `z${"2".repeat(1_000_000)}`,
      // A path inside a CID is not a CID.
      "QmaEV6GJaqvXwjheUSWcbAe6VmeGKyvz2Zt6YTJS8WPn7c/file",
    ]) {
      expect(() => isCid(s)).not.toThrow();
      expect(isCid(s)).toBe(false);
    }
  });
});
