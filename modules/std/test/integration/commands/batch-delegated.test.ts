import "../../setup";
import { describe, expect, it } from "bun:test";
import {
  ANVIL_POLLING_MS,
  getPublicClient,
  getTransports,
} from "@evmcrispr/test-utils";
import { evml } from "@evmcrispr/test-utils/evml";
import { type Address, createWalletClient, custom, http, parseAbi } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { gnosis } from "viem/chains";
import { anvilUrl } from "../../../../../scripts/anvil-config";
import {
  DELEGATOR_ADDRESS,
  DELEGATOR_BYTECODE,
  delegationDesignator,
} from "../../../../sim/src/lib/delegate";

const WXDAI = "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d";
const DEAD = "0x000000000000000000000000000000000000dEaD";
const ERC20 = parseAbi([
  "function allowance(address,address) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
]);

/** A wallet that sends transactions but has no EIP-5792 batches: it
 *  answers `wallet_sendCalls` as such wallets do. */
function walletWithoutBatches() {
  const account = privateKeyToAccount(generatePrivateKey());
  const node = http(anvilUrl())({ chain: gnosis });
  const client = createWalletClient({
    account,
    chain: gnosis,
    pollingInterval: ANVIL_POLLING_MS,
    transport: custom({
      async request({ method, params }) {
        if (method === "wallet_sendCalls")
          throw Object.assign(
            new Error(
              "The method wallet_sendCalls does not exist / is not available",
            ),
            { code: -32601 },
          );
        if (method === "wallet_switchEthereumChain") return null;
        return node.request({ method, params });
      },
    }),
  });
  return { account: account.address, client };
}

async function fund(account: Address) {
  await getPublicClient().request({
    method: "anvil_setBalance" as never,
    params: [account, "0x8ac7230489e80000"] as never, // 10 xDAI
  });
}

async function delegate(account: Address) {
  const client = getPublicClient();
  const code = await client.getCode({ address: DELEGATOR_ADDRESS });
  if (!code || code === "0x")
    await client.request({
      method: "anvil_setCode" as never,
      params: [DELEGATOR_ADDRESS, DELEGATOR_BYTECODE] as never,
    });
  await client.request({
    method: "anvil_setCode" as never,
    params: [account, delegationDesignator(DELEGATOR_ADDRESS)] as never,
  });
}

const script = `batch (
  exec ${WXDAI} "approve(address,uint256)" ${DEAD} 1e18
  exec ${WXDAI} "deposit()" --value 1e18
)`;

const run = (account: Address, wallet: ReturnType<typeof createWalletClient>) =>
  evml
    .with({ account, chainId: gnosis.id, transports: getTransports() })
    .script(script)
    .execute(wallet, { prepareChains: false });

describe("Std > commands > batch, from a wallet without EIP-5792", () => {
  it("runs the batch in one transaction through the account's EIP-7702 delegation", async () => {
    const { account, client } = walletWithoutBatches();
    await fund(account);
    await delegate(account);
    const before = await getPublicClient().getTransactionCount({
      address: account,
    });

    await run(account, client);

    const publicClient = getPublicClient();
    const read = (functionName: "allowance" | "balanceOf", args: Address[]) =>
      publicClient.readContract({
        address: WXDAI,
        abi: ERC20,
        functionName,
        args: args as never,
      });
    expect(await read("allowance", [account, DEAD])).toBe(10n ** 18n);
    // The deposit's xDAI came from the account's own balance.
    expect(await read("balanceOf", [account])).toBe(10n ** 18n);
    expect(await publicClient.getTransactionCount({ address: account })).toBe(
      before + 1,
    );
  }, 60000);

  it("says what to do for an account without a delegation", async () => {
    const { account, client } = walletWithoutBatches();
    await fund(account);
    await expect(run(account, client)).rejects.toThrow(
      "has no EIP-7702 delegation that runs one",
    );
  }, 60000);
});
