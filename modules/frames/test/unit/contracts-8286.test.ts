import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { size } from "viem";
import { compileFrameContract } from "../../scripts/compile";
import * as artifacts from "../../src/contracts/artifacts";

for (const [name, abi, bytecode, deployedBytecode, immutableReferences] of [
  [
    "FrameAccount8286",
    artifacts.frameAccount8286Abi,
    artifacts.frameAccount8286Bytecode,
    artifacts.frameAccount8286DeployedBytecode,
    artifacts.frameAccount8286ImmutableReferences,
  ],
  [
    "FrameAccountFactory8286",
    artifacts.frameAccountFactory8286Abi,
    artifacts.frameAccountFactory8286Bytecode,
    artifacts.frameAccountFactory8286DeployedBytecode,
    artifacts.frameAccountFactory8286ImmutableReferences,
  ],
  [
    "validators/Secp256k1FrameValidator",
    artifacts.secp256k1FrameValidatorAbi,
    artifacts.secp256k1FrameValidatorBytecode,
    artifacts.secp256k1FrameValidatorDeployedBytecode,
    artifacts.secp256k1FrameValidatorImmutableReferences,
  ],
  [
    "validators/LeanSphincsFrameValidator",
    artifacts.leanSphincsFrameValidatorAbi,
    artifacts.leanSphincsFrameValidatorBytecode,
    artifacts.leanSphincsFrameValidatorDeployedBytecode,
    artifacts.leanSphincsFrameValidatorImmutableReferences,
  ],
  [
    "validators/ThresholdFrameValidator",
    artifacts.thresholdFrameValidatorAbi,
    artifacts.thresholdFrameValidatorBytecode,
    artifacts.thresholdFrameValidatorDeployedBytecode,
    artifacts.thresholdFrameValidatorImmutableReferences,
  ],
] as const) {
  it(`reproduces ${name}'s deployment and runtime from pinned sources`, () => {
    expect(bytecode).toMatch(/^0x[0-9a-f]+$/);
    const source = readFileSync(
      new URL(`../../contracts/${name}.sol`, import.meta.url),
      "utf8",
    );
    const build = compileFrameContract(name, source);
    expect(build).toEqual({
      abi,
      bytecode,
      deployedBytecode,
      immutableReferences,
    } as never);
    expect(size(build.deployedBytecode)).toBeLessThanOrEqual(24576);
    expect(size(build.bytecode)).toBeLessThanOrEqual(49152);
  }, 30000);
}

it("limits the import resolver to known contracts and dependency paths", () => {
  for (const path of [
    "../scripts/compile.ts",
    "@openzeppelin/contracts/../secret.sol",
    "FrameSponsor.sol",
  ]) {
    expect(() =>
      compileFrameContract("Probe", `import "${path}"; contract Probe {}`),
    ).toThrow(/cannot import/);
  }
});
