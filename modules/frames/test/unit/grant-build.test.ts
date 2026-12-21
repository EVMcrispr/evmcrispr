import { expect, it } from "bun:test";
import { getAbiItem, keccak256, toFunctionSelector, toHex } from "viem";
import { compileGrant } from "../../scripts/compile-grants";
import { grantRoot, managerAbi } from "../integration/grants";

it("matches the ERC-7201 root and the signed management ABI in the compiled helper", () => {
  const namespace = keccak256(toHex("evmcrispr.frames.validators.v1"));
  const root = toHex(
    BigInt(keccak256(toHex(BigInt(namespace) - 1n, { size: 32 }))) & ~255n,
    { size: 32 },
  );
  expect(root).toBe(grantRoot);
  const { abi, bytecode } = compileGrant("FrameGrantManager");
  expect(bytecode).toContain(root.slice(2));
  const entry = getAbiItem({ abi, name: "manage" });
  if (entry?.type !== "function") throw Error("Missing grant writer");
  expect(toFunctionSelector(entry)).toBe(
    toFunctionSelector(getAbiItem({ abi: managerAbi, name: "manage" })),
  );
});
