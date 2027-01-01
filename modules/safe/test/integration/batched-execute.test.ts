import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import {
  type BatchedAction,
  isWalletAction,
  type TransactionAction,
} from "@evmcrispr/sdk";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import { evml, registerAllModules } from "@evmcrispr/test-utils/evml";
import LegacyHandler from "@safe-global/safe-contracts/build/artifacts/contracts/handler/CompatibilityFallbackHandler.sol/CompatibilityFallbackHandler.json";
import LegacyMultiSend from "@safe-global/safe-contracts/build/artifacts/contracts/libraries/MultiSend.sol/MultiSend.json";
import LegacySingleton from "@safe-global/safe-contracts/build/artifacts/contracts/SafeL2.sol/SafeL2.json";
import Handler from "@safe-global/safe-smart-account/build/artifacts/contracts/handler/CompatibilityFallbackHandler.sol/CompatibilityFallbackHandler.json";
import MultiSend from "@safe-global/safe-smart-account/build/artifacts/contracts/libraries/MultiSend.sol/MultiSend.json";
import MultiSendCallOnly from "@safe-global/safe-smart-account/build/artifacts/contracts/libraries/MultiSendCallOnly.sol/MultiSendCallOnly.json";
import Migration from "@safe-global/safe-smart-account/build/artifacts/contracts/libraries/SafeMigration.sol/SafeMigration.json";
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
  type Hex,
  http,
  keccak256,
  type PublicClient,
  parseAbi,
  toHex,
  zeroAddress,
} from "viem";
import Safe from "../../src";
import { CANONICAL_DEPLOYMENT, CREATE2_DEPLOYMENT } from "../../src/addresses";
import {
  encodeSafeDeployment,
  safeInitializer,
} from "../../src/utils/deployment";
import { safeAbi } from "../../src/utils/reads";

const chainId = 31337;
registerAllModules();
const tag = createEvml()
  .use(Safe)
  .use({ name: "sim", load: evml.registry.get("sim")! });
let process: LocalNode;
let transport: ReturnType<typeof http>;
let client: PublicClient;
let wallet: ReturnType<typeof createWalletClient>;
let owner: Address;
let stranger: Address;

const compile = async (script: string) => {
  const logs: string[] = [];
  const actions = await new Interpreter(tag.registry, {
    account: owner,
    chainId,
    onLog: (message) => logs.push(message),
    transports: { [chainId]: transport },
  }).interpret(`load safe\n${script}`);
  return { actions, logs };
};

const submit = async (action: TransactionAction) => {
  const hash = await wallet.sendTransaction({
    account: owner,
    chain: null,
    to: action.to,
    data: action.data,
    value: action.value,
    gas: 5_000_000n,
  });
  return client.waitForTransactionReceipt({ hash });
};

const PROXY_CREATION = parseAbi([
  "event ProxyCreation(address indexed proxy, address singleton)",
]);

const newSafe = async (
  of: Address,
  salt: bigint,
  others: Address[] = [],
  threshold = 1n,
): Promise<Address> => {
  const { actions } = await compile(
    `safe:new ${[of, ...others].join(" ")} --threshold ${threshold} --salt ${salt}`,
  );
  const receipt = await submit(actions[0] as TransactionAction);
  for (const log of receipt.logs)
    try {
      return decodeEventLog({ abi: PROXY_CREATION, ...log }).args.proxy;
    } catch {}
  throw new Error("no Safe was created");
};

const ownersOf = (safe: Address) =>
  client.readContract({
    address: safe,
    abi: safeAbi,
    functionName: "getOwners",
  });

const nonceOf = (safe: Address) =>
  client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" });

/** The Safe transaction hash an execution is expected to emit. */
const expectedHash = (action: TransactionAction) =>
  action.receiptCheck!.eventIdentifier as string;

/** Send the calls of a batch one by one, as its sender would. */
const submitEach = async (batch: BatchedAction) => {
  for (const action of batch.actions) {
    const receipt = await submit(action);
    expect(receipt.status).toBe("success");
    expect(
      receipt.logs.flatMap((log) => [...log.topics, log.data]).join(),
    ).toContain(expectedHash(action).slice(2));
  }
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
      [deployment.multiSend, MultiSend],
      [deployment.multiSendCallOnly, MultiSendCallOnly],
    ] as const)
      await client.request({
        method: "anvil_setCode",
        params: [address, artifact.deployedBytecode],
      } as never);
  }
});

afterAll(() => process?.kill());

describe("safe:execute inside a batch (isolated local chain)", () => {
  it("uses the Safe as sender when a proposal deploys through a factory", async () => {
    registerAllModules();
    const safe = await newSafe(owner, 88n);
    const salt = `0x${"33".repeat(32)}`;
    for (const command of [
      `contracts:deploy 0x6080 --create2 ${salt} => [$target]`,
      `proxies:clone ${stranger} --salt ${salt} => [$target]`,
    ]) {
      const interpreter = new Interpreter(evml.registry, {
        account: owner,
        chainId,
        transports: { [chainId]: transport },
      });
      const actions = await interpreter.interpret(`load contracts
load proxies
load safe
safe:execute ${safe} (
  ${command}
)`);
      expect(actions).toHaveLength(1);
      expect((actions[0] as TransactionAction).to).toBe(safe);
    }
  });

  it("does not export proposals that would drop a sender or a transaction option", async () => {
    const safe = await newSafe(owner, 87n);
    for (const [option, reason] of [
      [`--from ${owner}`, "sender"],
      ["--gas 100000", "per-call gas"],
      ["--nonce 0", "per-call nonce"],
    ]) {
      await expect(
        compile(`safe:propose-offline ${safe} (
  send ${stranger} --value 0 ${option}
) --nonce 1 => [$tx]`),
      ).rejects.toThrow(reason);
    }
  });

  it("runs each execution of a Safe one nonce after the previous one", async () => {
    const safe = await newSafe(owner, 1n);
    const { actions } = await compile(
      `batch (
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
)`,
    );
    expect(actions).toHaveLength(1);
    const batch = actions[0] as BatchedAction;
    expect(batch.type).toBe("batched");
    expect(batch.from.toLowerCase()).toBe(owner.toLowerCase());
    expect(batch.actions).toHaveLength(2);
    // Same calls, different nonce: the two hashes differ.
    expect(expectedHash(batch.actions[0])).not.toBe(
      expectedHash(batch.actions[1]),
    );
    await submitEach(batch);
    expect(await nonceOf(safe)).toBe(2n);
  });

  it("executes a transaction prepared for the nonce the batch reaches", async () => {
    const safe = await newSafe(owner, 2n);
    const prepared = `safe:propose-offline ${safe} (
  send ${stranger} --value 0
) --nonce 1 => [$tx]`;
    // Alone it is one nonce early.
    await expect(
      compile(`${prepared}\nsafe:execute ${safe} $tx`),
    ).rejects.toThrow(/future-nonce/);
    const { actions } = await compile(
      `${prepared}
batch (
  safe:execute ${safe} (
    send ${owner} --value 0
  )
  safe:execute ${safe} $tx
)`,
    );
    const batch = actions.at(-1) as BatchedAction;
    expect(batch.actions).toHaveLength(2);
    await submitEach(batch);
    expect(await nonceOf(safe)).toBe(2n);
  });

  it("counts executions per Safe", async () => {
    const one = await newSafe(owner, 3n);
    const other = await newSafe(owner, 4n);
    const { actions } = await compile(
      `batch (
  safe:execute ${one} (
    send ${stranger} --value 0
  )
  safe:execute ${other} (
    send ${stranger} --value 0
  )
)`,
    );
    await submitEach(actions[0] as BatchedAction);
    expect(await nonceOf(one)).toBe(1n);
    expect(await nonceOf(other)).toBe(1n);
  });

  it("refuses a cancel past the nonce the batch reaches", async () => {
    const safe = await newSafe(owner, 5n);
    const { actions } = await compile(
      `batch (
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
  safe:execute ${safe} cancel
)`,
    );
    await submitEach(actions[0] as BatchedAction);
    expect(await nonceOf(safe)).toBe(2n);
    await expect(
      compile(
        `batch (
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
  safe:execute ${safe} cancel --nonce 4
)`,
      ),
    ).rejects.toThrow(/current on-chain nonce 3; nonce 4 still waits/);
  });

  it("lets an owner Safe execute the transaction of the Safe it owns", async () => {
    const parent = await newSafe(owner, 6n);
    const child = await newSafe(parent, 7n);
    const { actions } = await compile(
      `safe:execute ${parent} (
  safe:execute ${child} (
    send ${stranger} --value 0
  )
)`,
    );
    expect(actions).toHaveLength(1);
    const receipt = await submit(actions[0] as TransactionAction);
    expect(receipt.status).toBe("success");
    expect(await nonceOf(parent)).toBe(1n);
    expect(await nonceOf(child)).toBe(1n);
  });

  it("builds each execution on the owners the previous one leaves", async () => {
    const safe = await newSafe(owner, 9n);
    // Removing the owner the first execution adds: it is one only then.
    const { actions } = await compile(
      `batch (
  safe:execute ${safe} (
    safe:add-owner ${stranger}
  ) --allow-new-owners ${stranger}
  safe:execute ${safe} (
    safe:remove-owner ${stranger}
  ) --allow-removed-owners ${stranger}
)`,
    );
    await submitEach(actions[0] as BatchedAction);
    expect(await ownersOf(safe)).toEqual([getAddress(owner)]);
    expect(await nonceOf(safe)).toBe(2n);
  });

  it("counts signatures against the threshold the previous one leaves", async () => {
    const safe = await newSafe(owner, 10n);
    await expect(
      compile(
        `batch (
  safe:execute ${safe} (
    safe:add-owner ${stranger} --threshold 2
  ) --allow-new-owners ${stranger} --allow-change-threshold-to 2
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
)`,
      ),
    ).rejects.toThrow(/insufficient-signatures.*1 of 2 required/);
  });

  it("counts an approval made earlier in the batch", async () => {
    const ownerSafe = await newSafe(owner, 11n);
    const safe = await newSafe(owner, 12n, [ownerSafe], 2n);
    const prepared = `safe:propose-offline ${safe} (
  send ${stranger} --value 0
) => [$tx]`;
    // The wallet alone is one of two.
    await expect(
      compile(`${prepared}\nsafe:execute ${safe} $tx`),
    ).rejects.toThrow(/insufficient-signatures/);
    const { actions } = await compile(
      `${prepared}
batch (
  safe:confirm-onchain ${safe} $tx --via ${ownerSafe}
  safe:execute ${safe} $tx
)`,
    );
    const batch = actions.at(-1) as BatchedAction;
    expect(batch.actions).toHaveLength(2);
    for (const action of batch.actions)
      expect((await submit(action)).status).toBe("success");
    expect(await nonceOf(ownerSafe)).toBe(1n);
    expect(await nonceOf(safe)).toBe(1n);
  });

  it("refuses to build on a transaction it cannot follow", async () => {
    const safe = await newSafe(owner, 13n);
    await expect(
      compile(
        `batch (
  safe:execute ${safe} (
    exec ${safe} "setup(address[],uint256,address,bytes,address,address,uint256,address)" [${owner}] 1 ${stranger} 0x ${stranger} ${stranger} 0 ${stranger}
  )
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
)`,
      ),
    ).rejects.toThrow(/a call before it in the batch fails.*GS200/s);
  });

  it("carries the nonce across a run that sends nothing", async () => {
    const safe = await newSafe(owner, 14n);
    const { actions } = await compile(
      `safe:execute ${safe} (
  send ${stranger} --value 0
)
safe:execute ${safe} (
  send ${stranger} --value 0
)`,
    );
    expect(actions).toHaveLength(2);
    const [first, second] = actions as TransactionAction[];
    expect(expectedHash(first)).not.toBe(expectedHash(second));
    for (const action of [first, second]) {
      const receipt = await submit(action);
      expect(
        receipt.logs.flatMap((log) => [...log.topics, log.data]).join(),
      ).toContain(expectedHash(action).slice(2));
    }
    expect(await nonceOf(safe)).toBe(2n);
  });

  it("prepares a transaction at the nonce the batch reaches, and executes it", async () => {
    const safe = await newSafe(owner, 15n);
    const { actions } = await compile(
      `batch (
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
  safe:propose-offline ${safe} (
    send ${owner} --value 0
  ) => [$tx]
  safe:execute ${safe} $tx
)`,
    );
    const batch = actions[0] as BatchedAction;
    expect(batch.actions).toHaveLength(2);
    await submitEach(batch);
    expect(await nonceOf(safe)).toBe(2n);
  });

  it("keeps a proposal's own executions out of the batch", async () => {
    const parent = await newSafe(owner, 16n);
    const child = await newSafe(parent, 17n);
    // The prepared transaction is sent later: the child's execution in it
    // takes no nonce from the batch.
    const { logs } = await compile(
      `batch (
  safe:propose-offline ${parent} (
    safe:execute ${child} (
      send ${stranger} --value 0
    )
  ) => [$tx]
  print @safe:nonce(${child})
)`,
    );
    expect(logs.at(-1)).toBe("0");
  });

  it("answers the read helpers with what the batch leaves", async () => {
    const safe = await newSafe(owner, 18n);
    const { logs } = await compile(
      `batch (
  safe:execute ${safe} (
    safe:add-owner ${stranger} --threshold 2
    safe:set-fallback-handler ${stranger}
  ) --allow-new-owners ${stranger} --allow-change-threshold-to 2 --allow-fallback-handler-to ${stranger}
  print @safe:owners(${safe})
  print @safe:threshold(${safe})
  print @safe:nonce(${safe})
  print @safe:isOwner(${stranger} ${safe})
  print @safe:fallbackHandler(${safe})
)`,
    );
    // The new owner first, as the Safe will list them.
    expect(logs.at(-5)).toMatch(
      new RegExp(`${getAddress(stranger)}.*${getAddress(owner)}`),
    );
    expect(logs.slice(-4)).toEqual(["2", "1", "true", getAddress(stranger)]);
    // The chain has seen none of it.
    expect(await ownersOf(safe)).toEqual([getAddress(owner)]);
  });

  it("reads a Safe after any call, but not inside its own block", async () => {
    const safe = await newSafe(owner, 19n);
    const { logs } = await compile(
      `batch (
  send ${stranger} --value 0
  print @safe:threshold(${safe})
)`,
    );
    expect(logs.at(-1)).toBe("1");
    // The Safe's own transaction is not in what its block reads.
    await expect(
      compile(
        `batch (
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
  safe:execute ${safe} (
    send ${stranger} --value 0
    print @safe:threshold()
  )
)`,
      ),
    ).rejects.toThrow(/cannot observe the effects of earlier actions/);
  });

  it("builds on what a call leaves, also when a module could act from it", async () => {
    const safe = await newSafe(owner, 20n);
    const enabled = await compile(
      `safe:execute ${safe} (
  exec ${safe} "enableModule(address)" ${stranger}
) --allow-new-modules ${stranger}`,
    );
    await submit(enabled.actions[0] as TransactionAction);
    // A module could change the Safe from inside the first execution: the
    // second is built on what that one leaves when it is made.
    const { actions: batched } = await compile(
      `batch (
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
)`,
    );
    await submitEach(batched[0] as BatchedAction);
    expect(await nonceOf(safe)).toBe(3n);
    // One execution alone builds as before.
    const { actions } = await compile(
      `safe:execute ${safe} (
  send ${stranger} --value 0
)`,
    );
    expect(actions).toHaveLength(1);
  });

  it("joins a smart batch as a fixed call", async () => {
    const safe = await newSafe(owner, 8n);
    const { actions } = await compile(
      `batch !(
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
)`,
    );
    const [batch] = actions as unknown as [
      { type: string; plan: { steps: { action: TransactionAction }[] } },
    ];
    expect(batch.type).toBe("smartBatch");
    expect(batch.plan.steps).toHaveLength(2);
    // The calls are the two executions, one nonce apart.
    for (const { action } of batch.plan.steps) {
      const receipt = await submit(action);
      expect(
        receipt.logs.flatMap((log) => [...log.topics, log.data]).join(),
      ).toContain(expectedHash(action).slice(2));
    }
    expect(await nonceOf(safe)).toBe(2n);
  });
});

describe("Safe upgrades on a local chain", () => {
  const d = CANONICAL_DEPLOYMENT;
  const legacy = "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762";
  const handler = "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99";
  const setCode = async (address: Address, code: string) =>
    client.request({
      method: "anvil_setCode",
      params: [address, code],
    } as never);

  const deployLegacy = async (
    of: Address,
    salt: bigint,
    fallback: Address = handler,
  ) => {
    const receipt = await submit(
      encodeSafeDeployment(
        d,
        safeInitializer([of], 1n, fallback),
        salt,
        legacy,
      ),
    );
    return decodeEventLog({ abi: PROXY_CREATION, ...receipt.logs.at(-1)! }).args
      .proxy;
  };

  const installMigration = async (
    singleton: Address,
    l2Singleton: Address,
    fallback: Address,
  ) => {
    // The constructor fills in the singleton and fallback handler immutables.
    const hash = await wallet.deployContract({
      account: owner,
      chain: null,
      abi: Migration.abi,
      bytecode: Migration.bytecode as Hex,
      args: [singleton, l2Singleton, fallback],
    });
    const { contractAddress } = await client.waitForTransactionReceipt({
      hash,
    });
    await setCode(
      d.migration,
      (await client.getCode({ address: contractAddress! }))!,
    );
  };

  beforeAll(async () => {
    await setCode(legacy, LegacySingleton.deployedBytecode);
    await setCode(handler, LegacyHandler.deployedBytecode);
    await setCode(
      "0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526",
      LegacyMultiSend.deployedBytecode,
    );
    await setCode(d.fallbackHandler, Handler.deployedBytecode);
    await installMigration(d.singleton, d.l2Singleton, d.fallbackHandler);
  });

  for (const [part, opts, plain, l2, fallback, salt] of [
    ["L2 singleton", "", d.singleton, legacy, d.fallbackHandler, 410n],
    [
      "plain singleton",
      " --l2 false",
      legacy,
      d.l2Singleton,
      d.fallbackHandler,
      411n,
    ],
    ["fallback handler", "", d.singleton, d.l2Singleton, handler, 412n],
  ] as const) {
    it(`stops before dispatch if SafeMigration would set the wrong ${part}`, async () => {
      const safe = await deployLegacy(owner, salt);
      const interpreter = new Interpreter(tag.registry, {
        account: owner,
        chainId,
        transports: { [chainId]: transport },
      });
      const original = await client.getCode({ address: d.migration });
      await installMigration(plain, l2, fallback);
      try {
        let sends = 0;
        await expect(
          interpreter.interpret(
            `load safe
safe:execute ${safe} (
  safe:upgrade${opts}
)`,
            async (action) => {
              sends++;
              return submit(action as TransactionAction);
            },
          ),
        ).rejects.toThrow("SafeMigration");
        expect(sends).toBe(0);
        expect(await nonceOf(safe)).toBe(0n);
      } finally {
        await setCode(d.migration, original!);
      }
    });
  }

  for (const wrapped of [false, true]) {
    for (const keep of [false, true]) {
      it(`upgrades ${wrapped ? "through an owner Safe" : "directly"} and ${keep ? "keeps" : "resets"} the handler`, async () => {
        const parent = wrapped
          ? await newSafe(owner, keep ? 401n : 402n)
          : owner;
        const safe = await deployLegacy(parent, keep ? 403n : 404n);
        const change = `safe:execute ${safe} (
  safe:upgrade${keep ? " --l2 false --keep-fallback-handler true" : ""}
  safe:enable-module ${stranger}
) --allow-new-modules ${stranger}`;
        const { actions } = await compile(
          wrapped ? `safe:execute ${parent} (\n${change}\n)` : change,
        );
        expect((await submit(actions[0] as TransactionAction)).status).toBe(
          "success",
        );
        const slot = async (slot: Hex) =>
          getAddress(
            `0x${(await client.getStorageAt({ address: safe, slot }))!.slice(-40)}`,
          );
        expect(await slot("0x0")).toBe(
          getAddress(keep ? d.singleton : d.l2Singleton),
        );
        expect(
          await slot(keccak256(toHex("fallback_manager.handler.address"))),
        ).toBe(getAddress(keep ? handler : d.fallbackHandler));
        expect(
          await client.readContract({
            address: safe,
            abi: parseAbi([
              "function isModuleEnabled(address) view returns (bool)",
            ]),
            functionName: "isModuleEnabled",
            args: [stranger],
          }),
        ).toBe(true);
        expect(await nonceOf(safe)).toBe(1n);
        if (wrapped) expect(await nonceOf(parent)).toBe(1n);
      });
    }
  }

  const through = async (safe: Address, onPrompt: () => void) => {
    const interpreter = new Interpreter(tag.registry, {
      account: owner,
      chainId,
      transports: { [chainId]: transport },
    });
    await interpreter.interpret(
      `load safe
safe:propose-offline ${safe} (
  send ${stranger} --value 0
) => [$tx]
safe:confirm-offline ${safe} $tx => [$signed]
safe:execute ${safe} $signed`,
      async (action) => {
        if (isWalletAction(action)) {
          onPrompt();
          return wallet.request({
            method: "eth_signTypedData_v4",
            params: [owner, action.params[1] as string],
          });
        }
        return submit(action as TransactionAction);
      },
    );
  };

  it("can still sign for an older Safe after keeping the legacy handler", async () => {
    const parent = await deployLegacy(owner, 405n);
    const safe = await deployLegacy(parent, 406n);
    const { actions } = await compile(
      `safe:execute ${parent} (\n  safe:upgrade --keep-fallback-handler true\n)`,
    );
    expect((await submit(actions[0] as TransactionAction)).status).toBe(
      "success",
    );
    let prompts = 0;
    await through(safe, () => prompts++);
    expect(prompts).toBe(1);
    expect(await nonceOf(safe)).toBe(1n);
  });

  for (const fallback of [zeroAddress, d.fallbackHandler]) {
    it(`refuses a legacy signature request when the owner uses ${fallback}`, async () => {
      const parent = await deployLegacy(owner, 407n, fallback);
      const safe = await deployLegacy(parent, 408n);
      let prompts = 0;
      await expect(through(safe, () => prompts++)).rejects.toThrow(
        "legacy EIP-1271",
      );
      expect(prompts).toBe(0);
      expect(await nonceOf(safe)).toBe(0n);
    });
  }
});
