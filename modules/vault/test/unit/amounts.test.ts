import { describe, it } from "bun:test";
import { expect } from "@evmcrispr/test-utils";
import { rejectNative } from "../../src/utils/amounts";
import { SDAI, ZERO_ADDRESS } from "../fixtures";

function expectThrow(fn: () => any, messagePart: string): void {
  let error: Error | null = null;
  try {
    fn();
  } catch (err: any) {
    error = err;
  }
  expect(error, "Exception not thrown").not.to.be.null;
  expect(error!.message).to.include(messagePart);
}

describe("Vault > utils > amounts", () => {
  it("rejects the zero address as a vault", () => {
    expectThrow(() => rejectNative(ZERO_ADDRESS), "native token has no vault");
  });

  it("accepts a real vault address", () => {
    rejectNative(SDAI);
  });
});
