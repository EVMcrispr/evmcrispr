import { expect, it, spyOn } from "bun:test";
import { singleBlockCid } from "@evmcrispr/sdk/host";
import {
  createEvml,
  Interpreter,
  parseScript,
} from "@evmcrispr/test-utils/evml";

const script = 'set $std:ipfsJwt "test"\nprint @ipfs("hello")';
it("does not upload content while resolving an action list", async () => {
  const network = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ IpfsHash: await cid("hello") }),
  );
  try {
    await expect(createEvml().script(script).interpret()).rejects.toThrow(
      "dry run",
    );
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});
async function cid(text: string) {
  const result = await singleBlockCid(new TextEncoder().encode(text));
  if (!result) throw new Error("expected a single block");
  return result;
}

it("simulates a pin and a read without credentials or network access", async () => {
  const network = spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("network forbidden"),
  );
  const output: string[] = [];
  try {
    const interpreter = new Interpreter(createEvml().registry, {
      onOutput: (s) => output.push(s),
    });
    await interpreter.interpret("");
    await interpreter.interpretNodes(
      parseScript('set $cid @ipfs("hello")\nprint $cid\nprint @ipfs.get($cid)')
        .ast.body,
      true,
      { simulation: true },
    );
    expect(output).toEqual([await cid("hello"), "hello"]);
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});

it("checks the CID returned by the upload against the submitted text", async () => {
  const network = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ IpfsHash: await cid("different") }),
  );
  try {
    const tag = createEvml();
    await expect(tag.script(script).execute(undefined)).rejects.toThrow(
      "does not match",
    );
    network.mockResolvedValue(Response.json({}));
    await expect(tag.script(script).execute(undefined)).rejects.toThrow(
      "no CID",
    );
    const output: string[] = [];
    network.mockResolvedValue(Response.json({ IpfsHash: await cid("hello") }));
    await tag
      .with({ onOutput: (s) => output.push(s) })
      .script(script)
      .execute(undefined);
    expect(output).toEqual([await cid("hello")]);
  } finally {
    network.mockRestore();
  }
});
