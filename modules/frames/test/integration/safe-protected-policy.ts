import type { LocalNode } from "@evmcrispr/test-utils";
import {
  type Address,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  type Hex,
  http,
  keccak256,
  parseAbi,
  toFunctionSelector,
} from "viem";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
import policies from "../fixtures/safe-policies.json";
import { first, second } from "./native-fork";
import { abi, type SafeFixture } from "./safe-fork";
import { installSafePolicies, type PolicyRule } from "./safe-policies";

export const hookAbi = parseAbi([
  "constructor(address)",
  "event Pre(address indexed caller,uint256 value,bytes data)",
  "event Post(address indexed caller)",
  "function mode() view returns (uint8)",
  "function preCount() view returns (uint256)",
  "function postCount() view returns (uint256)",
  "function preCheck(address,uint256,bytes) returns (bytes)",
  "function postCheck(bytes)",
  "function setMode(uint8)",
  "error HookRejected(uint8 mode)",
]);
const guardHash =
  "0x7d74c54fec0c07abe122b052fb0e32425561505c915e0b957451d4b9775f455f";
const hookHash =
  "0xd200d92dadaaf64668877848121ec5a6efb5e359db450dc37ac89aaea4188801";

export async function installProtection(
  node: LocalNode,
  { safe, helper, helperHash }: SafeFixture,
  {
    activate = true,
    restore = true,
    extraRules,
  }: {
    activate?: boolean;
    restore?: boolean;
    extraRules?: (guard: Address) => Promise<PolicyRule[]>;
  } = {},
) {
  const transport = http(node.url);
  const client = createPublicClient({ transport, pollingInterval: 10 });
  if ((await client.getChainId()) !== 31337)
    throw Error("Expected local Anvil");
  const owner = createWalletClient({ transport, account: fixtureOwner });
  const from = { chain: null, account: fixtureOwner };
  const mined = async (hash: Hex) => {
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success")
      throw Error("Protection fixture transaction reverted");
    return receipt;
  };
  const hook = (
    await mined(
      await owner.deployContract({
        ...from,
        abi: hookAbi,
        bytecode: policies.hook as Hex,
        args: [safe.address],
      }),
    )
  ).contractAddress!;
  await safe.native({
    to: safe.address,
    data: encodeFunctionData({
      abi,
      functionName: "installModule",
      args: [4n, hook, "0x"],
    }),
  });
  // Avoid adding a separate module permission for a prefund transfer.
  await mined(
    await owner.writeContract({
      ...from,
      address: safe.entryPoint,
      abi: parseAbi(["function depositTo(address) payable"]),
      functionName: "depositTo",
      args: [safe.address],
      value: 10n ** 18n,
    }),
  );
  const controls = async (guard: Address) => {
    for (const [address, expected] of [
      [guard, guardHash],
      [hook, hookHash],
    ] as const) {
      const actual = keccak256((await client.getCode({ address }))!);
      if (actual !== expected)
        throw Error(`Unexpected control runtime ${actual}`);
    }
    const policy = (
      await mined(
        await owner.deployContract({
          ...from,
          abi: parseAbi([
            "constructor(address,address,address,address,bytes32,address,address)",
          ]),
          bytecode: policies.control as Hex,
          args: [
            guard,
            safe.address,
            safe.adapter,
            helper,
            helperHash,
            hook,
            safe.validator,
          ],
        }),
      )
    ).contractAddress!;
    const rule = (
      target: Address,
      signature: string,
      operation = 0,
    ): PolicyRule => ({
      target,
      selector: toFunctionSelector(signature),
      operation,
      policy,
      data: "0x",
    });
    const rules = [
      rule(hook, "preCheck(address,uint256,bytes)"),
      rule(hook, "postCheck(bytes)"),
      rule(
        safe.validator,
        "validateUserOp((address,uint256,bytes,bytes,bytes32,uint256,bytes32,bytes,bytes),bytes32)",
      ),
    ];
    if (activate) rules.push(rule(helper, "activate()", 1));
    if (restore) rules.push(rule(helper, "restore()", 1));
    if (extraRules) rules.push(...(await extraRules(guard)));
    return rules;
  };
  const { guard, batchPolicy } = await installSafePolicies(
    client,
    owner,
    safe,
    [first, second],
    { controls },
  );
  if (!batchPolicy) throw Error("Missing batch policy");
  const setMode = async (mode: number) => {
    await mined(
      await owner.writeContract({
        ...from,
        address: hook,
        abi: hookAbi,
        functionName: "setMode",
        args: [mode],
      }),
    );
  };
  return { guard, hook, batchPolicy, guardHash, hookHash, setMode };
}
