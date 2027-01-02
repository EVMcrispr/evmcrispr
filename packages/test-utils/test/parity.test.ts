import { expect, it } from "bun:test";
import { show } from "../src/onchain/decode";

it("identifies the kinds of identical hex values in nested mismatch messages", () => {
  const value = "0x1212121212121212121212121212121212121212";
  expect(show([{ kind: "Address", value }, [{ kind: "Bytes", value }]])).toBe(
    `[Address(${value}), [Bytes(${value})]]`,
  );
});
