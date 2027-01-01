import { describe, expect, it, spyOn } from "bun:test";
import { evml } from "@evmcrispr/core";
import {
  createWalletClient,
  custom,
  encodeFunctionData,
  hashDomain,
  hashStruct,
  parseAbi,
  stringToHex,
  type TypedDataDefinition,
  toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { mainnet } from "viem/chains";

const account = privateKeyToAccount(toHex(1n, { size: 32 }));
const transport = custom({
  request: async () => {
    throw new Error("RPC forbidden");
  },
});
describe("generic local-first helpers", () => {
  it("decodes a supplied ABI without RPC, ENS, or HTTP", async () => {
    const abi = parseAbi(["function transfer(address,uint256)"]);
    const data = encodeFunctionData({
      abi,
      functionName: "transfer",
      args: [account.address, 123n],
    });
    const fetch = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("HTTP forbidden"),
    );
    const logs: string[] = [];
    try {
      await evml
        .with({ transports: { 1: transport }, onLog: (s) => logs.push(s) })
        .script(
          `set $decoded @abi.decodeCall(${account.address} ${data} ${JSON.stringify(JSON.stringify(abi))})\nprint $decoded`,
        )
        .execute(undefined);
      expect(logs.join("\n")).toContain("transfer(address,uint256)");
      expect(logs.join("\n")).toContain("123");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
  it("sends the UTF-8 bytes of literal text to personal_sign through the default wallet handler", async () => {
    const asked: unknown[] = [];
    const wallet = createWalletClient({
      account: account.address,
      chain: mainnet,
      transport: custom({
        request: async ({ method, params }) => {
          if (method === "eth_chainId") return "0x1";
          if (method !== "personal_sign") throw new Error(method);
          asked.push(params);
          return account.signMessage({ message: { raw: params[0] } });
        },
      }),
    });
    for (const message of ["0x4142", "café ☕", ""]) {
      await evml
        .with({ transports: { 1: transport } })
        .script(`sign ${JSON.stringify(message)} => [$sig]`)
        .execute(wallet);
      expect(asked.pop()).toEqual([stringToHex(message), account.address]);
    }
  });

  it("never asks for a different signature when typed input is empty or loses precision", async () => {
    const data =
      '{"domain":{},"types":{"Test":[{"name":"amount","type":"uint256"}]},"primaryType":"Test","message":{"amount":9007199254740993}}';
    for (const [args, reason] of [
      ['"hello" --typed ""', "sign takes a message, or --typed"],
      [`--typed '${data}'`, "decimal string"],
      [
        `--typed '${data.replace("9007199254740993", "42.00000000000000001")}'`,
        "decimal string",
      ],
    ] as const) {
      let asked = false;
      const run = evml
        .with({ account: account.address, transports: { 1: transport } })
        .script(`sign ${args} => [$sig]`)
        .execute(undefined, {
          handlers: {
            wallet: async () => {
              asked = true;
              return "0x";
            },
          },
        });
      await expect(run).rejects.toThrow(reason);
      expect(asked).toBe(false);
    }
  });

  it("prints accurate hashes before signing even when EIP712Domain is implicit", async () => {
    const typed: TypedDataDefinition = {
      domain: { name: "Test", chainId: 1 },
      types: { Test: [{ name: "value", type: "uint256" }] },
      primaryType: "Test",
      message: { value: "9007199254740993" },
    };
    const domainHash = hashDomain({
      domain: { name: "Test", chainId: 1n },
      types: {
        EIP712Domain: [
          { name: "name", type: "string" },
          { name: "chainId", type: "uint256" },
        ],
      },
    });
    const messageHash = hashStruct({
      data: { value: 9007199254740993n },
      primaryType: "Test",
      types: { Test: [{ name: "value", type: "uint256" }] },
    });
    const logs: string[] = [];
    await evml
      .with({
        account: account.address,
        transports: { 1: transport },
        onLog: (s) => logs.push(s),
      })
      .script(`sign --typed ${JSON.stringify(JSON.stringify(typed))} => [$sig]`)
      .execute(undefined, {
        handlers: {
          wallet: async (action) => {
            const shown = logs.join("\n");
            expect(shown).toContain(`Domain hash \`${domainHash}\``);
            expect(shown).toContain(`Message hash \`${messageHash}\``);
            expect(JSON.parse(action.params[1])).toEqual(typed);
            return account.signTypedData(typed);
          },
        },
      });
  });
});
