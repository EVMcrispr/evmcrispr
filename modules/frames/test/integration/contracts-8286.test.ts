import { afterAll, beforeAll, expect, it } from "bun:test";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  type Address,
  createTestClient,
  encodeAbiParameters,
  encodeDeployData,
  encodeFunctionData,
  encodePacked,
  getAddress,
  getContractAddress,
  type Hex,
  http,
  padHex,
  parseAbi,
  publicActions,
  toHex,
  walletActions,
  zeroHash,
} from "viem";
import { compileFrameContract } from "../../scripts/compile";
import * as artifacts from "../../src/contracts/artifacts";

function localClient(url: string) {
  return createTestClient({
    mode: "anvil",
    transport: http(url),
    pollingInterval: 10,
  })
    .extend(publicActions)
    .extend(walletActions);
}
let node: LocalNode, client: ReturnType<typeof localClient>;
let pq: Address;
let owner: Address, factory: Address, validator: Address, executor: Address;
const {
  frameAccount8286Abi: accountAbi,
  frameAccountFactory8286Abi: factoryAbi,
} = artifacts;
const config = (signer: Address) =>
  encodeAbiParameters([{ type: "address" }], [signer]);
const batch = padHex("0x01", { dir: "right" });
const standalone = padHex("0x0201", { dir: "right" });
const run = parseAbi(["function callbacks() view returns (uint256)"]);

async function send(
  from: Address,
  to: Address | undefined,
  data: Hex,
  success = true,
) {
  const hash = await client.sendTransaction({
    chain: null,
    account: from,
    to,
    data,
    gas: 8000000n,
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  expect(receipt.status).toBe(success ? "success" : "reverted");
  return receipt;
}
async function deploy(code: Hex) {
  return getAddress((await send(owner, undefined, code)).contractAddress!);
}
beforeAll(async () => {
  node = await startNode();
  client = localClient(node.url);
  owner = (await client.getAddresses())[0]!;
  factory = await deploy(artifacts.frameAccountFactory8286Bytecode);
  validator = await deploy(artifacts.secp256k1FrameValidatorBytecode);
  pq = await deploy(artifacts.leanSphincsFrameValidatorBytecode);
  executor = await deploy(
    compileFrameContract(
      "Executor",
      `pragma solidity 0.8.28;
 contract Executor {
   uint256 public callbacks;
   function isModuleType(uint256 id) external pure returns(bool) { return id==2; }
   function onInstall(bytes calldata data) external {
     // Installation must finish before this module can move funds.
     (bool authorized,) = msg.sender.call(abi.encodeWithSignature(
       "executeFromExecutor(bytes32,bytes)", bytes32(0), abi.encodePacked(address(123456), uint256(1))
     ));
     require(!authorized);
     callbacks = abi.decode(data,(uint256));
   }
   function onUninstall(bytes calldata data) external { callbacks += abi.decode(data,(uint256)); }
 }`,
    ).bytecode,
  );
});
afterAll(() => node?.kill());

async function create(salt: bigint, route = 0) {
  const args = [route, validator, config(owner), salt] as const;
  const address = await client.readContract({
    address: factory,
    abi: factoryAbi,
    functionName: "getAddress",
    args,
  });
  const data = encodeFunctionData({
    abi: factoryAbi,
    functionName: "createAccount",
    args,
  });
  const receipt = await send(owner, factory, data);
  expect(receipt.logs).toHaveLength(2);
  await client.impersonateAccount({ address });
  await client.setBalance({ address, value: 10n ** 18n });
  return {
    address,
    abi: accountAbi,
    reuse: (ok: boolean) => send(owner, factory, data, ok),
  };
}
const change = (
  install: boolean,
  kind: bigint,
  module: Address,
  data: Hex = "0x",
) =>
  encodeFunctionData({
    abi: accountAbi,
    functionName: install ? "installModule" : "uninstallModule",
    args: [kind, module, data],
  });

it("binds route, validator, key and salt to the full deployment, with reproducible helper and runtime code", async () => {
  const account = await create(1n, 1);
  const { address } = account;
  const initCode = encodeDeployData({
    abi: accountAbi,
    bytecode: artifacts.frameAccount8286Bytecode,
    args: [1, validator, config(owner)],
  });
  expect(address).toBe(
    getContractAddress({
      from: factory,
      opcode: "CREATE2",
      salt: toHex(1n, { size: 32 }),
      bytecode: initCode,
    }),
  );
  expect(
    await client.readContract({ ...account, functionName: "executionRoute" }),
  ).toBe(1);
  expect(
    await client.readContract({
      ...account,
      functionName: "getFrameValidators",
    }),
  ).toEqual([validator]);
  expect(
    await client.readContract({
      ...account,
      functionName: "validatorConfig",
      args: [validator],
    }),
  ).toBe(config(owner));
  expect((await account.reuse(true)).logs).toHaveLength(0);
  expect(await client.getCode({ address: factory })).toBe(
    artifacts.frameAccountFactory8286DeployedBytecode,
  );
  for (const [from, helperCode, template, references] of [
    [
      address,
      artifacts.frameAccount8286HelperRuntime,
      artifacts.frameAccount8286DeployedBytecode,
      artifacts.frameAccount8286ImmutableReferences,
    ],
    [
      validator,
      artifacts.secp256k1FrameValidatorHelperRuntime,
      artifacts.secp256k1FrameValidatorDeployedBytecode,
      artifacts.secp256k1FrameValidatorImmutableReferences,
    ],
    [
      pq,
      artifacts.leanSphincsFrameValidatorHelperRuntime,
      artifacts.leanSphincsFrameValidatorDeployedBytecode,
      artifacts.leanSphincsFrameValidatorImmutableReferences,
    ],
  ] as const) {
    const helper = getContractAddress({ from, nonce: 1n });
    expect(await client.getCode({ address: helper })).toBe(helperCode);
    let code: Hex = template;
    for (const { start, length } of references) {
      code = `0x${code.slice(2, 2 + 2 * start)}${padHex(helper.toLowerCase() as Address, { size: length }).slice(2)}${code.slice(2 + 2 * (start + length))}`;
    }
    expect(await client.getCode({ address: from })).toBe(code);
  }
});

it("rejects invalid route, wrong type, empty code, malformed data or zero signer atomically", async () => {
  for (const [route, module, data] of [
    [0, pq, padHex("0x01", { size: 35 })],
    [0, pq, padHex("0x01", { size: 37 })],
    [0, pq, padHex("0x00", { size: 36 })],
    [
      0,
      pq,
      encodeAbiParameters([{ type: "bytes" }], [padHex("0x01", { size: 36 })]),
    ],
    [2, validator, config(owner)],
    [0, executor, config(owner)],
    [0, owner, config(owner)],
    [0, validator, "0x"],
    [0, validator, zeroHash],
    [0, validator, `${config(owner)}00`],
  ] as const) {
    const args = [route, module, data, 2n] as const;
    const address = await client.readContract({
      address: factory,
      abi: factoryAbi,
      functionName: "getAddress",
      args,
    });
    await send(
      owner,
      factory,
      encodeFunctionData({
        abi: factoryAbi,
        functionName: "createAccount",
        args,
      }),
      false,
    );
    expect(await client.getCode({ address })).toBeUndefined();
  }
});

it("only accepts type 11 and keeps the full 36-byte leanSPHINCS key on each account", async () => {
  for (const [salt, dir] of [
    [7n, "right"],
    [8n, "left"],
  ] as const) {
    const key = padHex("0x01", { size: 36, dir });
    const args = [0, pq, key, salt] as const;
    const address = await client.readContract({
      address: factory,
      abi: factoryAbi,
      functionName: "getAddress",
      args,
    });
    await send(
      owner,
      factory,
      encodeFunctionData({
        abi: factoryAbi,
        functionName: "createAccount",
        args,
      }),
    );
    expect(
      await client.readContract({
        address,
        abi: accountAbi,
        functionName: "validatorConfig",
        args: [pq],
      }),
    ).toBe(key);
    await client.impersonateAccount({ address });
    await client.setBalance({ address, value: 10n ** 18n });
    await send(address, address, change(true, 2n, pq, key), false);
  }
});

it("limits module changes to self and refuses reuse after validator or key changes", async () => {
  const account = await create(3n);
  const { address } = account;
  const additional = await deploy(artifacts.secp256k1FrameValidatorBytecode);
  const add = change(true, 11n, additional, config(owner));
  const remove = change(false, 11n, validator);
  await send(owner, address, add, false);
  await send(owner, address, remove, false);
  await send(
    address,
    address,
    change(true, 11n, validator, config(owner)),
    false,
  );
  await send(
    address,
    address,
    change(true, 11n, executor, config(owner)),
    false,
  );
  await send(
    address,
    address,
    change(true, 2n, validator, config(owner)),
    false,
  );
  await send(address, address, change(true, 1n, validator), false);
  await send(address, address, add);
  await account.reuse(false);
  await send(address, address, remove);
  await send(address, address, remove, false);
  expect(
    await client.readContract({
      ...account,
      functionName: "getFrameValidators",
    }),
  ).toEqual([additional]);
  expect(
    await client.readContract({
      ...account,
      functionName: "validatorConfig",
      args: [validator],
    }),
  ).toBe("0x");
  await account.reuse(false);
  await send(address, address, change(false, 11n, additional));
  await account.reuse(false);
  await send(
    address,
    address,
    change(true, 11n, validator, config(additional)),
  );
  await account.reuse(false);
  await send(address, address, remove);
  await send(address, address, change(true, 11n, validator, config(owner)));
  await account.reuse(true);
});

it("runs executor callbacks, confines execution to the installed type and keeps frame modes out of dispatch", async () => {
  const account = await create(4n);
  const { address } = account;
  await client.impersonateAccount({ address: executor });
  await client.setBalance({ address: executor, value: 10n ** 18n });
  const singleData = encodePacked(
    ["address", "uint256", "bytes"],
    [owner, 1n, "0x"],
  );
  const execute = (mode: Hex, asExecutor = true, data = singleData) =>
    encodeFunctionData({
      abi: accountAbi,
      functionName: asExecutor ? "executeFromExecutor" : "execute",
      args: [mode, data],
    });
  const callbacks = () =>
    client.readContract({
      abi: run,
      address: executor,
      functionName: "callbacks",
    });
  const balance = () => client.getBalance({ address });
  await send(executor, address, execute(zeroHash), false);
  await send(owner, address, execute(zeroHash, false), false);
  await send(
    address,
    address,
    change(true, 2n, executor, toHex(7n, { size: 32 })),
  );
  expect(await callbacks()).toBe(7n);
  await account.reuse(false);
  for (const type of [2n, 11n]) {
    expect(
      await client.readContract({
        ...account,
        functionName: "isModuleInstalled",
        args: [type, executor, "0x"],
      }),
    ).toBe(type === 2n);
  }
  await send(executor, address, execute(standalone), false);
  await send(address, address, execute(standalone, false), false);
  const before = await balance();
  await send(executor, address, execute(zeroHash));
  expect(await balance()).toBe(before - 1n);
  const calls = encodeAbiParameters(
    [
      {
        type: "tuple[]",
        components: [
          { type: "address" },
          { type: "uint256" },
          { type: "bytes" },
        ],
      },
    ],
    [
      [
        [owner, 2n, "0x"],
        [owner, 3n, "0x"],
      ],
    ],
  );
  const receipt = await send(address, address, execute(batch, false, calls));
  expect(await balance()).toBe(
    before - 6n - receipt.gasUsed * receipt.effectiveGasPrice,
  );
  await send(
    address,
    address,
    change(false, 2n, executor, toHex(3n, { size: 32 })),
  );
  expect(await callbacks()).toBe(10n);
  await send(executor, address, execute(zeroHash), false);
  await account.reuse(true);
});

it("reports strict mode support and fails closed outside a frame transaction", async () => {
  const account = await create(5n);
  for (const prefix of [
    "0x00",
    "0x01",
    "0x0200",
    "0x0201",
    "0x0300",
    "0x0301",
    "0x0001",
    "0x030101",
    "0xff",
  ] as const) {
    expect(
      await client.readContract({
        ...account,
        functionName: "supportsExecutionMode",
        args: [padHex(prefix, { dir: "right" })],
      }),
    ).toBe(
      ["0x00", "0x01", "0x0200", "0x0201", "0x0300", "0x0301"].includes(prefix),
    );
  }
  for (const id of [1n, 2n, 3n, 11n]) {
    expect(
      await client.readContract({
        ...account,
        functionName: "supportsModule",
        args: [id],
      }),
    ).toBe(id === 2n || id === 11n);
  }
  for (const mode of [0, 1, 2, 3, 4, 255]) {
    expect(
      await client.readContract({
        ...account,
        functionName: "supportsApprovalMode",
        args: [mode],
      }),
    ).toBe(mode > 0 && mode < 4);
  }
  const selection = encodeAbiParameters(
    [{ type: "address" }, { type: "bytes" }],
    [validator, "0x"],
  );
  await expect(
    client.simulateContract({
      address: account.address,
      account: owner,
      abi: accountAbi,
      functionName: "verify",
      args: [selection],
    }),
  ).rejects.toThrow(/Unauthorized/);
});

it("reverts direct approval calls before the helper can approve as itself", async () => {
  const account = await create(6n);
  const helper = getContractAddress({ from: account.address, nonce: 1n });
  // Anvil also fails if it reaches the unsupported APPROVE opcode. Require
  // a deliberate REVERT, so this test distinguishes the two outcomes.
  const trace = (await client.request({
    method: "debug_traceCall" as never,
    params: [{ to: helper, data: "0x03" }, "latest", {}] as never,
  })) as { structLogs: { op: string }[] };
  expect(trace.structLogs.at(-1)?.op).toBe("REVERT");
});
