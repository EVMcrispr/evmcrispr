import type { Module } from "@evmcrispr/sdk";
import {
  defineCommand,
  defineModule,
  ProjectionError,
  rethrowUnanswered,
} from "@evmcrispr/sdk";
import { createPublicClient, custom, parseAbi } from "viem";
import { mainnet } from "viem/chains";
import { createEvml } from "../../../../src/evml/tag";

export const ACCOUNT = "0x000000000000000000000000000000000000dEaD";
const abi = parseAbi(["function name() view returns (string)"]);

const command = (name: string, run: (module: Module) => Promise<void>) => ({
  description: name,
  load: async () => ({
    default: defineCommand({ name, description: name, args: [], run }),
  }),
});

/** A chain whose calls are answered by a fork that cannot run them, or by a
 *  contract that reverts. */
export function projecting({ reverts = false } = {}) {
  const transport = custom(
    {
      request: async ({ method }: { method: string }) => {
        if (method === "eth_chainId") return "0x1";
        if (method === "eth_getBlockByNumber")
          return {
            number: "0x1",
            hash: `0x${"11".repeat(32)}`,
            timestamp: "0x1",
          };
        if (method === "eth_call")
          throw reverts
            ? Object.assign(new Error("execution reverted"), {
                code: 3,
                data: "0x",
              })
            : new ProjectionError(
                "stub-vm cannot read eth_call here. Use anvil",
                {
                  reason: "missing-capability",
                  operation: "eth_call",
                  backend: "stub-vm",
                  chainId: 1,
                },
              );
        throw new Error(`unexpected RPC call: ${method}`);
      },
    },
    { retryCount: 0 },
  );
  const evml = createEvml({
    account: ACCOUNT,
    chainId: 1,
    transports: { 1: transport, 100: transport },
  });
  evml.use(
    defineModule({
      name: "stub",
      commands: {
        decorated: {
          description: "Names a contract when it can.",
          load: async () => ({
            default: defineCommand({
              name: "decorated",
              description: "Names a contract when it can.",
              args: [],
              async run(module) {
                const client = await module.getClient();
                // The broadest of catches, as a label has.
                await client
                  .readContract({ address: ACCOUNT, abi, functionName: "name" })
                  .catch(() => undefined);
              },
            }),
          }),
        },
        direct: command("direct", async () => {
          throw new ProjectionError("no backend", { reason: "route" });
        }),
        // Goes on with a client of its own, as `sim:fork` does.
        fork: command("fork", async (module) => {
          module.context.setClient(
            createPublicClient({
              chain: mainnet,
              transport: module.context.watchReads!(transport),
            }),
          );
        }),
        refusing: {
          description: "Refuses without a name.",
          load: async () => ({
            default: defineCommand({
              name: "refusing",
              description: "Refuses without a name.",
              args: [],
              async run(module) {
                const client = await module.getClient();
                try {
                  await client.readContract({
                    address: ACCOUNT,
                    abi,
                    functionName: "name",
                  });
                } catch (error) {
                  rethrowUnanswered(error);
                }
              },
            }),
          }),
        },
      },
    }),
  );
  return evml;
}
