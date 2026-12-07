import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createServer } from "node:net";
import { createEvml, Interpreter } from "@evmcrispr/core";
import type { BatchedAction, TransactionAction } from "@evmcrispr/sdk";
import MultiSend from "@safe-global/safe-smart-account/build/artifacts/contracts/libraries/MultiSend.sol/MultiSend.json";
import MultiSendCallOnly from "@safe-global/safe-smart-account/build/artifacts/contracts/libraries/MultiSendCallOnly.sol/MultiSendCallOnly.json";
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
import { CANONICAL_DEPLOYMENT, CREATE2_DEPLOYMENT } from "../../src/addresses";
import { safeAbi } from "../../src/utils/reads";

const chainId = 31337;
const tag = createEvml().use(Safe);
let process: ReturnType<typeof Bun.spawn>;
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
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  process = Bun.spawn(
    [
      "anvil",
      "--port",
      String(port),
      "--chain-id",
      String(chainId),
      "--silent",
    ],
    { stdout: "ignore", stderr: "pipe" },
  );
  transport = http(`http://127.0.0.1:${port}`, { retryCount: 0 });
  client = createPublicClient({ transport });
  for (let attempt = 0; ; attempt++) {
    try {
      await client.getChainId();
      break;
    } catch (error) {
      if (attempt > 50) throw error;
      await Bun.sleep(40);
    }
  }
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
    const prepared = `safe:propose-offline $tx ${safe} (
  send ${stranger} --value 0
) --nonce 1`;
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
    ).rejects.toThrow(/nonce the earlier executions reach 3/);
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
    const prepared = `safe:propose-offline $tx ${safe} (
  send ${stranger} --value 0
)`;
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
    ).rejects.toThrow(/cannot be told before it runs/);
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
  safe:propose-offline $tx ${safe} (
    send ${owner} --value 0
  )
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
  safe:propose-offline $tx ${parent} (
    safe:execute ${child} (
      send ${stranger} --value 0
    )
  )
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

  it("still refuses a read after actions it cannot follow", async () => {
    const safe = await newSafe(owner, 19n);
    await expect(
      compile(
        `batch (
  send ${stranger} --value 0
  print @safe:threshold(${safe})
)`,
      ),
    ).rejects.toThrow(/cannot observe the effects of earlier actions/);
    // Nor inside the Safe's own block, whose earlier lines are not recorded.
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

  it("refuses to build on a call a module of the Safe could act from", async () => {
    const safe = await newSafe(owner, 20n);
    const enabled = await compile(
      `safe:execute ${safe} (
  exec ${safe} "enableModule(address)" ${stranger}
) --allow-new-modules ${stranger}`,
    );
    await submit(enabled.actions[0] as TransactionAction);
    // The first execution calls another contract: a module could change
    // the Safe from inside it, so the second has nothing sure to build on.
    await expect(
      compile(
        `batch (
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
  safe:execute ${safe} (
    send ${stranger} --value 0
  )
)`,
      ),
    ).rejects.toThrow(/while the Safe has a module enabled/);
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
