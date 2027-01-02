import { expect, test } from "bun:test";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { custom, encodeFunctionData, padHex, parseAbi } from "viem";

evml.use({ name: "proxies", load: () => import("../../src/index") });
const proxy = "0x1111111111111111111111111111111111111111";
const implementation = "0x2222222222222222222222222222222222222222";
const transport = custom(
  {
    async request({ method }) {
      if (method === "eth_getStorageAt") return padHex(proxy);
      if (method === "eth_getBlockByNumber")
        return { number: "0x10", timestamp: "0x65000000", hash: padHex(proxy) };
      if (method === "eth_getCode") return "0x";
      throw new Error(method);
    },
  },
  { retryCount: 0 },
);

for (const [type, arg, value] of [
  ["address", "@me", proxy],
  ["bytes", "0x1234", "0x1234"],
] as const)
  test(`encodes tagged ${type} arguments inside the initializer`, async () => {
    const interpreter = new Interpreter(evml.registry, {
      account: proxy,
      chainId: 1,
      transports: { 1: transport },
    });
    const [action] = await interpreter.interpret(`load proxies
proxies:upgrade @me to ${implementation} init(${type}) ${arg}`);
    const init = encodeFunctionData({
      abi: parseAbi([`function init(${type})`]),
      functionName: "init",
      args: [value],
    });
    expect(action).toMatchObject({
      to: proxy,
      data: encodeFunctionData({
        abi: parseAbi(["function upgradeToAndCall(address,bytes)"]),
        functionName: "upgradeToAndCall",
        args: [implementation, init],
      }),
    });
  });
