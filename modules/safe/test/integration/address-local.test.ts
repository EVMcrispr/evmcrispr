import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { encodeAction, type TransactionAction } from "@evmcrispr/sdk";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import SafeToL2Setup from "@safe-global/safe-smart-account/build/artifacts/contracts/libraries/SafeToL2Setup.sol/SafeToL2Setup.json";
import Factory from "@safe-global/safe-smart-account/build/artifacts/contracts/proxies/SafeProxyFactory.sol/SafeProxyFactory.json";
import PlainSingleton from "@safe-global/safe-smart-account/build/artifacts/contracts/Safe.sol/Safe.json";
import Singleton from "@safe-global/safe-smart-account/build/artifacts/contracts/SafeL2.sol/SafeL2.json";
import {
  type Address,
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  getAddress,
  http,
  type PublicClient,
  parseAbi,
} from "viem";
import Safe from "../../src";
import {
  CANONICAL_DEPLOYMENT,
  CREATE2_DEPLOYMENT,
  SAFE_DEPLOYMENTS,
  type SafeDeployment,
  SENTINEL,
  safeDeployment,
} from "../../src/addresses";
import { safeAbi } from "../../src/utils/reads";
import {
  buildSafeTx,
  encodeExecTransaction,
  preValidatedSignature,
} from "../../src/utils/safeTx";

const chainId = 31337;
const tag = createEvml().use(Safe);
let process: LocalNode;
let transport: ReturnType<typeof http>;
let client: PublicClient;
let wallet: ReturnType<typeof createWalletClient>;
let owner: Address;
let stranger: Address;

const compile = async (script: string, selectedChain = chainId) => {
  const logs: string[] = [];
  const actions = await new Interpreter(tag.registry, {
    account: owner,
    chainId: selectedChain,
    onLog: (message) => logs.push(message),
    transports: { [selectedChain]: transport },
  }).interpret(`load safe\n${script}`);
  return { actions, logs };
};

const submit = async (action: TransactionAction, sender = owner) => {
  const hash = await wallet.sendTransaction({
    account: sender,
    chain: null,
    to: action.to,
    data: action.data,
    value: action.value,
    gas: 5_000_000n,
  });
  return client.waitForTransactionReceipt({ hash });
};

beforeAll(async () => {
  process = await startNode(["--chain-id", String(chainId)]);
  transport = http(process.url, { retryCount: 0 });
  client = createPublicClient({ transport });
  [owner, stranger] = (await client.request({
    method: "eth_accounts",
  } as never)) as Address[];
  wallet = createWalletClient({ account: owner, transport });
  for (const deployment of [CANONICAL_DEPLOYMENT, CREATE2_DEPLOYMENT]) {
    for (const [address, artifact] of [
      [deployment.proxyFactory, Factory],
      [deployment.l2Singleton, Singleton],
      [deployment.singleton, PlainSingleton],
      [deployment.toL2Setup, SafeToL2Setup],
    ] as const)
      await client.request({
        method: "anvil_setCode",
        params: [address, artifact.deployedBytecode],
      } as never);
  }
});

afterAll(() => process?.kill());

/** Leave only `deployment`'s singleton on the chain: the code that decides
 *  which deployment a chain holds. */
const hold = async (deployment: SafeDeployment) => {
  for (const other of SAFE_DEPLOYMENTS)
    await client.request({
      method: "anvil_setCode",
      params: [
        other.singleton,
        other === deployment ? PlainSingleton.deployedBytecode : "0x",
      ],
    } as never);
};

describe("safe:new and @safe:address (isolated local chain)", () => {
  for (const [part, label] of [
    ["proxyFactory", "factory"],
    ["singleton", "singleton"],
    ["toL2Setup", "SafeToL2Setup"],
    ["l2Singleton", "L2 singleton"],
  ] as const)
    it(`refuses an incomplete deployment missing the ${label}`, async () => {
      await hold(CANONICAL_DEPLOYMENT);
      const address = CANONICAL_DEPLOYMENT[part];
      const code = await client.getCode({ address });
      expect(code).toBeDefined();
      await client.request({
        method: "anvil_setCode",
        params: [address, "0x"],
      } as never);
      try {
        const interpreter = new Interpreter(tag.registry, {
          account: owner,
          chainId,
          transports: { [chainId]: transport },
        });
        let sends = 0;
        await expect(
          interpreter.interpret(
            `load safe\nsafe:new ${owner} --salt 12345`,
            async (action) => {
              sends++;
              return submit(action as TransactionAction);
            },
          ),
        ).rejects.toThrow(label);
        expect(sends).toBe(0);
      } finally {
        await client.request({
          method: "anvil_setCode",
          params: [address, code],
        } as never);
      }
    });

  for (const deployment of SAFE_DEPLOYMENTS) {
    const name = deployment === CANONICAL_DEPLOYMENT ? "canonical" : "CREATE2";
    for (const nonce of [0n, 42n]) {
      it(`matches factory deployment on a chain holding the ${name} deployment, nonce ${nonce}`, async () => {
        await hold(deployment);
        const { actions, logs } = await compile(
          `print @safe:address(${owner} ${nonce})
safe:new ${owner} --salt ${nonce}`,
        );
        const predicted = logs[0] as Address;
        expect(await client.getCode({ address: predicted })).toBeUndefined();
        // Paying for deployment does not make the payer an owner.
        const receipt = await submit(actions[0] as TransactionAction, stranger);
        expect(receipt.status).toBe("success");
        const created = receipt.logs.find(
          (log) =>
            log.address.toLowerCase() === deployment.proxyFactory.toLowerCase(),
        )!;
        const event = decodeEventLog({
          abi: parseAbi([
            "event ProxyCreation(address indexed proxy, address singleton)",
          ]),
          data: created.data,
          topics: created.topics,
        });
        expect(event.args.proxy.toLowerCase()).toBe(predicted.toLowerCase());
        expect(
          await client.readContract({
            address: predicted,
            abi: safeAbi,
            functionName: "getOwners",
          }),
        ).toEqual([getAddress(owner)]);
        expect(
          await client.readContract({
            address: predicted,
            abi: safeAbi,
            functionName: "getThreshold",
          }),
        ).toBe(1n);
        // Chain 31337 is not Ethereum mainnet: SafeToL2Setup switched the
        // Safe created with the plain singleton to the L2 one.
        expect(
          getAddress(
            `0x${(await client.getStorageAt({ address: predicted, slot: "0x0" }))!.slice(-40)}`,
          ),
        ).toBe(getAddress(deployment.l2Singleton));
        expect(logs[1]).toBe(`Deploying new Safe at ${predicted}`);
        // A Safe is read as the deployment its singleton belongs to, even
        // on a chain that holds the other one too.
        await hold(
          deployment === CANONICAL_DEPLOYMENT
            ? CREATE2_DEPLOYMENT
            : CANONICAL_DEPLOYMENT,
        );
        expect(await safeDeployment(client, predicted)).toBe(deployment);
      });
    }
  }

  it("keeps predicting the original address after ownership changes", async () => {
    await hold(CANONICAL_DEPLOYMENT);
    const script = `print @safe:address(${owner} 42)`;
    const safe = (await compile(script)).logs[0] as Address;
    const change = encodeAction(safe, "swapOwner(address,address,address)", [
      SENTINEL,
      owner,
      stranger,
    ]);
    const action = encodeExecTransaction(
      safe,
      buildSafeTx([change], 0n),
      preValidatedSignature(owner),
    );
    expect((await submit(action)).status).toBe("success");
    expect(
      await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "getOwners",
      }),
    ).toEqual([getAddress(stranger)]);
    expect((await compile(script)).logs[0]).toBe(safe);
  });
});
