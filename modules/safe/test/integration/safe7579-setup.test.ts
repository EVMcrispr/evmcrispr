import { expect, it } from "bun:test";
import { createEvml } from "@evmcrispr/core";
import { startNode } from "@evmcrispr/test-utils";
import Handler from "@safe-global/safe-smart-account/build/artifacts/contracts/handler/CompatibilityFallbackHandler.sol/CompatibilityFallbackHandler.json";
import MultiSend from "@safe-global/safe-smart-account/build/artifacts/contracts/libraries/MultiSendCallOnly.sol/MultiSendCallOnly.json";
import {
  type Address,
  concatHex,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  getContractAddress,
  type Hex,
  http,
  parseAbi,
  toFunctionSelector,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { installSelectorMock } from "../../../../packages/test-utils/src/onchain/mock";
import { deploySafe7579 } from "../../../../packages/test-utils/src/onchain/safe7579";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
import Accounts from "../../../accounts/src";
import { verifyAccount } from "../../../accounts/src/inspect";
import Contracts from "../../../contracts/src";
import Http from "../../../http/src";
import Lang from "../../../lang/src";
import Receipts from "../../../receipts/src";
import Safe from "../../src";
import {
  MULTISEND_CALL_ONLY as multi,
  COMPATIBILITY_FALLBACK_HANDLER as old,
} from "../../src/addresses";
import { importSafeTransaction } from "../../src/utils/offline";
import { buildSafeTx } from "../../src/utils/safeTx";

const adapter = "0x7579f2ad53b01c3d8779fe17928e0d48885b0003";
const abi = parseAbi([
  "function setFallbackHandler(address)",
  "function enableModule(address)",
  "function disableModule(address,address)",
  "function installModule(uint256,address,bytes)",
  "function initializeAccountWithValidators((address,bytes,uint256)[])",
  "function initializeAccount((address,bytes,uint256)[],(address,address[],uint8))",
  "function getMessageHash(bytes) view returns (bytes32)",
  "function isValidSignature(bytes32,bytes) view returns (bytes4)",
]);

it("the guide prepares only the reviewed three Safe self-calls and changes ERC-1271 framing after native threshold approval", async () => {
  const node = await startNode(["--chain-id", "1"]);
  try {
    const transport = http(node.url);
    const rpc = createPublicClient({ transport, pollingInterval: 50 });
    const local = createTestClient({ mode: "anvil", transport });
    const safe = await deploySafe7579(
      rpc,
      createWalletClient({ transport, account: fixtureOwner }),
      { missing: "plain" },
    );
    const { address } = safe;
    const child = (from: Address) => getContractAddress({ from, nonce: 1n });
    // Reproduce the release runtime from the local deployment, relocating
    // its DCUtil immutable. The guide checks the entire published code hash.
    const util = child(safe.adapter);
    const code = (await rpc.getCode({ address: safe.adapter }))!.replaceAll(
      util.slice(2).toLowerCase(),
      child(adapter).slice(2).toLowerCase(),
    ) as Hex;
    const install = async (address: Address, bytecode: string) =>
      local.setCode({ address, bytecode: bytecode as Hex });
    await install(old, Handler.deployedBytecode);
    await install(multi, MultiSend.deployedBytecode);
    await install(adapter, code);
    await install(child(adapter), (await rpc.getCode({ address: util }))!);
    const guide = Bun.file(
      new URL(
        "../../../../apps/evmcrispr-website/src/content/docs/guides/smart-accounts.md",
        import.meta.url,
      ),
    );
    const blocks = (await guide.text()).split("```evml\n");
    const source = blocks
      .find((b) => b.includes("safe:propose-offline $proposal"))
      ?.split("```")[0];
    expect(source).toBeDefined();
    async function run() {
      const output: string[] = [];
      const { executed } = await createEvml()
        .use(Safe, Contracts, Receipts, Lang, Accounts, Http)
        .with({
          chainId: 1,
          transports: { 1: transport },
          onOutput: (line) => output.push(line),
        })
        .script(
          source!.replace(
            "0x1111111111111111111111111111111111111111",
            address,
          ),
        )
        .execute(undefined, { prepareChains: false });
      expect(executed).toEqual([]);
      return output;
    }
    expect(await run()).toEqual([expect.stringMatching(/handler/i)]);
    const handler = (target: Address) => ({
      to: address,
      data: encodeFunctionData({
        abi,
        functionName: "setFallbackHandler",
        args: [target],
      }),
    });
    await safe.native(handler(old));
    const snapshot = await local.snapshot();
    await safe.native({
      to: address,
      data: encodeFunctionData({
        abi,
        functionName: "enableModule",
        args: [safe.adapter],
      }),
    });
    expect(await run()).toEqual([expect.stringMatching(/modules/i)]);
    await local.revert({ id: snapshot });
    for (const [target, runtime] of [
      [adapter, code],
      [multi, MultiSend.deployedBytecode],
      [child(adapter), (await rpc.getCode({ address: util }))!],
    ] as const) {
      await install(target, `${runtime}00`);
      expect(await run()).toEqual([expect.stringMatching(/code/i)]);
      await install(target, runtime);
    }
    // A previous launchpad-style initialization survives restoring the
    // old handler. Neither Safe module enumeration nor the current handler
    // exposes this state. An initialized empty list is also not fresh.
    for (const staged of [true, false]) {
      const before = await local.snapshot();
      await safe.native(handler(adapter));
      await safe.native({
        to: address,
        data: encodeFunctionData({
          abi,
          functionName: "initializeAccountWithValidators",
          args: [staged ? [[safe.validator, "0x", 1n]] : []],
        }),
      });
      await safe.native(handler(old));
      expect(await run()).toEqual([expect.stringMatching(/adapter state/i)]);
      await local.revert({ id: before });
    }
    // Hooks can also outlive both adapter roles, including on an adapter
    // whose linked lists have never been initialized.
    const hook = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    await installSelectorMock(rpc, hook, [
      {
        selector: toFunctionSelector("isModuleType(uint256)"),
        data: toHex(1n, { size: 32 }),
      },
      { selector: toFunctionSelector("onInstall(bytes)"), data: "0x" },
    ]);
    const self = (data: Hex) => safe.native({ to: address, data });
    for (const type of [4n, 8n, 9n]) {
      const before = await local.snapshot();
      await safe.native(handler(adapter));
      await self(
        encodeFunctionData({
          abi,
          functionName: "enableModule",
          args: [adapter],
        }),
      );
      const init =
        type === 4n
          ? "0x"
          : encodeAbiParameters(
              [{ type: "uint256" }, { type: "bytes" }],
              [type, "0x"],
            );
      await self(
        encodeFunctionData({
          abi,
          functionName: "installModule",
          args: [type, hook, init],
        }),
      );
      await self(
        encodeFunctionData({
          abi,
          functionName: "disableModule",
          args: ["0x0000000000000000000000000000000000000001", adapter],
        }),
      );
      await safe.native(handler(old));
      expect(await run()).toEqual([expect.stringMatching(/adapter state/i)]);
      await local.revert({ id: before });
    }
    const hash = await rpc.readContract({
      address,
      abi,
      functionName: "getMessageHash",
      args: [zeroHash],
    });
    const signatures = concatHex(
      await Promise.all(
        safe.owners
          .slice(0, 2)
          .sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1))
          .map((o) => o.sign({ hash })),
      ),
    );
    const validate = (data: Hex) =>
      rpc.readContract({
        address,
        abi,
        functionName: "isValidSignature",
        args: [zeroHash, data],
      });
    expect(await validate(signatures)).toBe("0x1626ba7e");
    const [json] = await run();
    const proposal = importSafeTransaction(json, 1, address);
    expect(proposal.signatures).toEqual([]);
    const expected = buildSafeTx(
      [
        handler(adapter),
        {
          to: address,
          data: encodeFunctionData({
            abi,
            functionName: "enableModule",
            args: [adapter],
          }),
        },
        {
          to: address,
          data: encodeFunctionData({
            abi,
            functionName: "initializeAccount",
            args: [[], [zeroAddress, [], 0]],
          }),
        },
      ],
      1n,
    );
    expect(proposal.tx).toEqual(expected);
    const confirm = async (input: string, index: number, opts: string) => {
      const output: string[] = [];
      await createEvml()
        .use(Safe)
        .with({
          chainId: 1,
          transports: { 1: transport },
          onOutput: (line) => output.push(line),
        })
        .script(`load safe
safe:confirm-offline $signed ${address} ${JSON.stringify(input)} ${opts}
print $signed`)
        .execute(
          createWalletClient({ transport, account: safe.owners[index] }),
          { prepareChains: false },
        );
      return output[0];
    };
    const reviewed = `--hash ${JSON.parse(json).safeTxHash} --allow-new-modules ${adapter} --allow-fallback-handler-to ${adapter}`;
    await expect(confirm(json, 0, "")).rejects.toThrow(
      /allow-new-modules|allow-fallback-handler/,
    );
    const signed = await confirm(await confirm(json, 0, reviewed), 1, reviewed);
    expect(importSafeTransaction(signed, 1, address).signatures).toHaveLength(
      2,
    );
    await createEvml()
      .use(Safe)
      .with({ chainId: 1, transports: { 1: transport } })
      .script(
        `load safe\nsafe:execute ${address} ${JSON.stringify(signed)} ${reviewed}`,
      )
      .execute(createWalletClient({ transport, account: safe.owners[2] }), {
        prepareChains: false,
      });
    const profile = await verifyAccount(rpc, 1, address);
    expect(profile.authority).toBe("safe-owners");
    expect(profile.threshold).toBe(2);
    await expect(validate(signatures)).rejects.toThrow();
    expect(await validate(concatHex([zeroAddress, signatures]))).toBe(
      "0x1626ba7e",
    );
  } finally {
    node.kill();
  }
}, 30000);
