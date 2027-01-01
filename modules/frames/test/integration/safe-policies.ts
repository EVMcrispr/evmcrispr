import {
  type Address,
  encodeFunctionData,
  getContractAddress,
  type Hex,
  keccak256,
  type PublicClient,
  padHex,
  parseAbi,
  stringToHex,
  toFunctionSelector,
  type WalletClient,
} from "viem";
import type { deploySafe7579 } from "../../../../packages/test-utils/src/onchain/safe7579";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
import fixture from "../fixtures/safe-policies.json";

const abi = parseAbi([
  "constructor(uint256 delay,uint256 expiry)",
  "function configureImmediately((address target,bytes4 selector,uint8 operation,address policy,bytes data)[] configurations)",
  "function setModuleGuard(address)",
  "function setGuard(address)",
]);

export type PolicyRule = {
  target: Address;
  selector: Hex;
  operation: number;
  policy: Address;
  data: Hex;
};

/** Fresh local Safe only. The guard defaults to deny, including future admin calls.
 * Configure before enabling either guard. The two calls run on isolated Anvil. */
export async function installSafePolicies(
  client: PublicClient,
  owner: WalletClient,
  safe: Awaited<ReturnType<typeof deploySafe7579>>,
  recipient: Address | Address[],
  batches:
    | boolean
    | {
        controls: (guard: Address) => Promise<PolicyRule[]>;
      } = false,
) {
  const deploy = async (guard: boolean) => {
    const from = { chain: null, account: fixtureOwner };
    const hash = guard
      ? await owner.deployContract({
          ...from,
          abi,
          bytecode: fixture.guard as Hex,
          args: [3600n, 86400n],
        })
      : await owner.deployContract({
          ...from,
          abi: [],
          bytecode: fixture.native as Hex,
        });
    const { contractAddress, status } = await client.waitForTransactionReceipt({
      hash,
    });
    if (!contractAddress || status !== "success")
      throw Error("Safe policy deployment failed");
    return contractAddress;
  };
  const guard = await deploy(true);
  const policy = await deploy(false);
  const recipients = Array.isArray(recipient) ? recipient : [recipient];
  const rules: PolicyRule[] = recipients.map((target) => ({
    target,
    selector: "0x00000000",
    operation: 0,
    policy,
    data: "0x",
  }));
  let batchPolicy: Address | undefined;
  if (batches) {
    // The treasury executor uses executeReturn. The protected Safe uses execute.
    const selector = toFunctionSelector(
      batches === true
        ? "executeReturn((address,uint256,bytes)[])"
        : "execute((address,uint256,bytes)[])",
    );
    const helper = getContractAddress({ from: safe.adapter, nonce: 1n });
    const hash = await owner.deployContract({
      chain: null,
      account: fixtureOwner,
      abi: parseAbi(["constructor(address,address,address,address,bytes4)"]),
      bytecode: fixture.batch as Hex,
      args: [guard, safe.address, safe.adapter, helper, selector],
    });
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (!receipt.contractAddress || receipt.status !== "success")
      throw Error("Batch policy deployment failed");
    batchPolicy = receipt.contractAddress;
    rules.push({
      target: helper,
      selector,
      operation: 1,
      policy: batchPolicy,
      data: "0x",
    });
    if (batches !== true) rules.push(...(await batches.controls(guard)));
  }
  await safe.native({
    to: guard,
    data: encodeFunctionData({
      abi,
      functionName: "configureImmediately",
      args: [rules],
    }),
  });
  for (const [functionName, slot] of [
    ["setModuleGuard", "module_manager.module_guard.address"],
    ["setGuard", "guard_manager.guard.address"],
  ] as const) {
    await safe.native({
      to: safe.address,
      data: encodeFunctionData({ abi, functionName, args: [guard] }),
    });
    const installed = await client.getStorageAt({
      address: safe.address,
      slot: keccak256(stringToHex(slot)),
    });
    if (installed !== padHex(guard).toLowerCase())
      throw Error("Guard slot mismatch");
  }
  return { guard, batchPolicy };
}
