import { describe, it } from "bun:test";
import { abiBindingKey, BindingsSpace } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import { custom, http, parseAbi, toHex } from "viem";
import { gnosis } from "viem/chains";
import { createEvml } from "../../../src/evml/tag";
import { Interpreter } from "../../../src/interpreter/Interpreter";

const transportUrl = (client: any): string | undefined =>
  client?.transport?.url;

describe("interpreter > transports", () => {
  it("reads the initial chain through the host's transport", async () => {
    const evm = new Interpreter(createEvml().registry, {
      chainId: gnosis.id,
      transports: { [gnosis.id]: http("http://127.0.0.1:1/initial") },
    });
    expect(transportUrl(await evm.getClient())).to.equal(
      "http://127.0.0.1:1/initial",
    );
  });

  it("keeps using the host's transports after a switch", async () => {
    const evm = new Interpreter(createEvml().registry, {
      chainId: gnosis.id,
      transports: {
        [gnosis.id]: http("http://127.0.0.1:1/initial"),
        1: http("http://127.0.0.1:1/mainnet"),
      },
    });
    evm.switchChainId(1);
    expect(transportUrl(await evm.getClient())).to.equal(
      "http://127.0.0.1:1/mainnet",
    );
  });
});

it("reads the ABI bound to the active chain and address across a scoped switch", async () => {
  const target = "0x000000000000000000000000000000000000dEaD";
  const output: string[] = [];
  const transport = custom({
    async request({ method }) {
      if (method === "eth_call") return toHex(1, { size: 32 });
      if (method === "eth_getBlockByNumber")
        return {
          number: "0x10",
          hash: toHex(1, { size: 32 }),
          timestamp: "0x65000000",
        };
      throw new Error(method);
    },
  });
  const evm = new Interpreter(createEvml().registry, {
    transports: { 1: transport, [gnosis.id]: transport },
    onOutput: (line) => output.push(line),
  });
  for (const [chain, type] of [
    [1, "bool"],
    [gnosis.id, "uint256"],
  ] as const)
    evm.bindingsManager.setBinding(
      abiBindingKey(chain, target),
      parseAbi([`function status() view returns (${type})`]),
      BindingsSpace.ABI,
      true,
    );
  await evm.interpret(`print ${target}::status()
switch gnosis (
  print ${target}::status()
)
print ${target}::status()`);
  expect(output).to.deep.equal(["true", "1", "true"]);
});
