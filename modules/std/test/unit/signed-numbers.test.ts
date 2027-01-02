import { describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { encodeAbiParameters } from "viem";

const { registry } = createEvml();
async function run(script: string) {
  const output: string[] = [];
  await new Interpreter(registry, {
    account: "0x1111111111111111111111111111111111111111",
    onOutput: (line) => output.push(line),
  }).interpret(script);
  return output;
}

describe("signed numbers in checked arithmetic", () => {
  it("keeps a positive int through a lens and assignment", async () => {
    expect(
      await run(`set $x @abi.decode("int8" @abi.encode("int8" 1) [$])
print @calc($x - 2)`),
    ).toEqual(["-1"]);
  });

  it("marks the signed fields before destructuring or selecting an array element", async () => {
    const data = encodeAbiParameters([{ type: "int256[]" }], [[1n]]);
    expect(
      await run(`set [$x $y] @abi.decode("int96,uint256" @abi.encode("int96,uint256" 1 2))
print @calc($x - $y)
print @calc(@abi.decode("int256[]" ${data} [[$]]) - 2)`),
    ).toEqual(["-1", "-1"]);
  });

  it("checks unsigned values and the result of exact @num conversion as unsigned", async () => {
    for (const value of [
      '@abi.decode("uint256" @abi.encode("uint256" 1) [$])',
      "@num(@calc(-1 + 2))",
    ]) {
      await expect(run(`print @calc(${value} - 2)`)).rejects.toThrow("uint256");
    }
    expect(await run("print @calc(@calc(-1 + 2) - 2)")).toEqual(["-1"]);
  });
});
