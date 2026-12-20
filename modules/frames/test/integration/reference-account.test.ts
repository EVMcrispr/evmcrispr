import { afterEach, beforeEach, expect, it } from "bun:test";
import type { ModuleActionDescription } from "@evmcrispr/sdk";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import { createEvml } from "@evmcrispr/test-utils/evml";
import { proofFrameCandidate } from "@evmcrispr/viem-frames";
import {
  type Address,
  concatHex,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeFunctionData,
  getContractAddress,
  type Hex,
  http,
  padHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { compileFrameContract } from "../../scripts/compile";
import {
  type FrameAccountHost,
  referenceFrameAccount,
  withFrameAccounts,
} from "../../src";
import { DETERMINISTIC_DEPLOYER } from "../../src/addresses";
import {
  frameAccount8286Abi,
  frameAccountFactory8286Abi,
  frameAccountFactory8286Bytecode,
  secp256k1FrameValidatorBytecode,
} from "../../src/contracts/artifacts";

const chainId = 31337;
const signer = "0x1111111111111111111111111111111111111111";
const ref = referenceFrameAccount({ chainId, signer });
const { account, validator, initData, factory } = ref;
const deploy = `frames:new-account $a --validator ${validator} --init-data ${initData}`;
const transaction = (from: Address, body: string) =>
  `frames:tx --account ${from} --max-fee 1000000000000000 --max-priority-fee-per-gas 1 --gas 90000 (
  ${body}
)`;
const proof = transaction(account, `exec ${signer} "add(uint256)" 1`);
const unexpected = async () => {
  throw Error("No proof submission on Anvil");
};
async function setup(url: string) {
  const transport = http(url);
  const rpc = createPublicClient({
    transport,
    cacheTime: 0,
    pollingInterval: 10,
    ccipRead: false,
  });
  const test = createTestClient({ transport, mode: "anvil" });
  const wallet = createWalletClient({
    transport,
    account: (await createWalletClient({ transport }).getAddresses())[0]!,
  });
  const host: FrameAccountHost = {
    rpc,
    profiles: [ref.profile],
    deployment: {
      profileId: proofFrameCandidate.id,
      specCommit: proofFrameCandidate.specCommit,
      fixtureRelease: "anvil-local-deploy-only",
      chainId: BigInt(chainId),
      genesisHash: (await rpc.getBlock({ blockNumber: 0n })).hash!,
      fork: { name: "local", timestamp: 0n },
      verifiers: [proofFrameCandidate.provisionalVerifiers.secp256k1],
      rpcMethods: ["eth_chainId", "eth_getBlockByNumber"],
    },
    rehearse: unexpected,
    provider: unexpected,
    send: unexpected,
    wait: unexpected,
  };
  const reviews: ModuleActionDescription[] = [];
  async function run(source = deploy) {
    const output: string[] = [];
    await createEvml()
      .use(withFrameAccounts(host))
      .with({
        chainId,
        transports: { [chainId]: transport },
        onOutput: (s) => output.push(s),
      })
      .script(`load frames\n${source}`)
      .execute(wallet, {
        prepareChains: false,
        handlers: {
          module(action, ctx) {
            reviews.push(action.description);
            return ctx.approveReviewed!(action);
          },
        },
      });
    return output;
  }
  async function send(
    to: Address | undefined,
    data: Hex,
    from = wallet.account.address,
  ) {
    const hash = await wallet.sendTransaction({
      account: from,
      to,
      data,
      chain: null,
    });
    const receipt = await rpc.waitForTransactionReceipt({ hash });
    expect(receipt.status).toBe("success");
    return receipt.contractAddress;
  }
  async function change(
    install: boolean,
    id: bigint,
    address: Address,
    data: Hex = "0x",
  ) {
    await test.impersonateAccount({ address: account });
    await test.setBalance({ address: account, value: 10n ** 18n });
    await send(
      account,
      encodeFunctionData({
        abi: frameAccount8286Abi,
        functionName: install ? "installModule" : "uninstallModule",
        args: [id, address, data],
      }),
      account,
    );
  }
  const count = () =>
    rpc.getTransactionCount({ address: wallet.account.address });
  return { host, run, rpc, test, send, change, count, reviews };
}
let node: LocalNode, fixture: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  node = await startNode(["--timestamp", "1700000000"]);
  fixture = await setup(node.url);
});
afterEach(() => node?.kill());

it("deploys once through EVML and matches the live factory and validator discovery on both routes", async () => {
  const { host, rpc, run, count } = fixture;
  const salt = 2n ** 255n;
  const second = referenceFrameAccount({ chainId, signer, route: 1, salt });
  host.profiles = [ref.profile, second.profile];
  for (const [which, extra, args, value] of [
    [ref, "", "", 0n],
    [second, ` --route 1 --salt ${salt}`, ` ${salt} 1`, salt],
  ] as const) {
    const source = `${deploy}${extra}
print $a
print @frames:reference-account(${validator} ${initData}${args})
print @frames:inspect($a)`;
    const [bound, prediction, inspection] = await run(source);
    const expected = await rpc.readContract({
      address: factory,
      abi: frameAccountFactory8286Abi,
      functionName: "getAddress",
      args: [which.profile.route, validator, initData, value],
    });
    expect(bound).toBe(expected);
    expect(prediction).toBe(expected);
    expect(JSON.parse(inspection!)).toMatchObject({
      accountCodeHash: which.profile.accountCodeHash,
      executionRoute: which.profile.route,
      validators: [{ address: validator, installed: true }],
    });
    expect(await rpc.getTransactionCount({ address: which.account })).toBe(2);
    await run(source);
  }
  expect(await count()).toBe(4);
}, 30000);

it("checks host, signer and deployment pins before any wallet request", async () => {
  const { host, run, count } = fixture;
  const pin = host.deployment;
  for (const invalid of [
    { chainId: 1n },
    { genesisHash: padHex("0xff") },
    { verifiers: [] },
    { fork: { name: "local", timestamp: 2n ** 60n } },
  ]) {
    host.deployment = { ...pin, ...invalid };
    await expect(run()).rejects.toThrow(/chain|genesis|verifier|fork/i);
  }
  host.deployment = pin;
  await expect(run(deploy.replace(initData, padHex("0xff")))).rejects.toThrow(
    /profile/,
  );
  const first = ref.profile.validators[0]!;
  for (const wrong of [
    { accountCodeHash: zeroHash },
    { validators: [{ ...first, signer: validator }] },
    { validators: [{ ...first, codeHash: zeroHash }] },
  ]) {
    host.profiles = [{ ...ref.profile, ...wrong }];
    await expect(run()).rejects.toThrow(/profile/);
  }
  expect(await count()).toBe(0);
});

it("checks a second node's genesis even when the host RPC has matching pins", async () => {
  const { host, run, count } = fixture;
  const other = await startNode(["--timestamp", "1600000000"]);
  try {
    const { rpc, deployment } = (await setup(other.url)).host;
    host.rpc = rpc;
    host.deployment = deployment;
    await expect(run()).rejects.toThrow(/genesis/);
    expect(await count()).toBe(0);
  } finally {
    other.kill();
  }
});

it("rejects foreign code even during partial deployment, resumes valid deployments, and checks both helpers on reuse", async () => {
  const { run, test, count, send, rpc } = fixture;
  const corrupt = async (address: Address, code: Hex = "0x6000") => {
    const snapshot = await test.snapshot();
    const before = await count();
    await test.setCode({ address, bytecode: code });
    await expect(run()).rejects.toThrow(/code|deployer|runtime/);
    expect(await count()).toBe(before);
    await test.revert({ id: snapshot });
  };
  await corrupt(DETERMINISTIC_DEPLOYER, "0x");
  await corrupt(DETERMINISTIC_DEPLOYER);
  await corrupt(factory);
  await corrupt(account);
  await corrupt(validator);
  await send(
    DETERMINISTIC_DEPLOYER,
    concatHex([zeroHash, secp256k1FrameValidatorBytecode]),
  );
  const helper = getContractAddress({ from: validator, nonce: 1n });
  await corrupt(helper);
  await run();
  expect(await count()).toBe(3);
  for (const address of [
    account,
    validator,
    factory,
    helper,
    getContractAddress({ from: account, nonce: 1n }),
  ]) {
    expect(await rpc.getCode({ address })).toBeDefined();
    await corrupt(address);
  }
}, 30000);

it("rejects a zero SENDER target before review only on contract dispatch", async () => {
  const { host, run, reviews } = fixture;
  const contract = referenceFrameAccount({ chainId, signer, route: 1 });
  host.profiles = [ref.profile, contract.profile];
  host.rehearse = async () => false;
  await run(`${deploy} --route 1`);
  await run();

  const zero = `exec ${zeroAddress} "executionRoute()"`;
  await expect(run(transaction(contract.account, zero))).rejects.toThrow(
    /zero address/i,
  );
  expect(reviews).toHaveLength(0);

  const self = `exec ${contract.account} "executionRoute()"`;
  const body = `${self}
  frames:default (
    ${zero}
  )`;
  await expect(run(transaction(contract.account, body))).rejects.toThrow(
    /rehears/i,
  );
  await expect(run(transaction(account, zero))).rejects.toThrow(/rehears/i);
  expect(
    reviews.map(({ steps }) => steps.slice(2).map(({ call }) => call?.to)),
  ).toEqual([[contract.account, zeroAddress], [zeroAddress]]);
}, 30000);

async function deployDirectly() {
  const { send } = fixture;
  for (const code of [
    frameAccountFactory8286Bytecode,
    secp256k1FrameValidatorBytecode,
  ])
    await send(DETERMINISTIC_DEPLOYER, concatHex([zeroHash, code]));
  await send(
    factory,
    encodeFunctionData({
      abi: frameAccountFactory8286Abi,
      functionName: "createAccount",
      args: [0, validator, initData, 0n],
    }),
  );
}

it("refuses a stale signer after rehearsal even when both code hashes remain unchanged", async () => {
  await deployDirectly();
  const { host, run, change, rpc, test } = fixture;
  host.rehearse = async (review) => {
    expect(review.request.nonce).toBe(2n);
    await change(false, 11n, validator);
    await change(true, 11n, validator, padHex("0xff"));
    // Undo the impersonated transactions' nonce increments to isolate signer drift.
    await test.setNonce({ address: account, nonce: 2 });
    return true;
  };
  await expect(run(proof)).rejects.toThrow(/revalidation/);
  expect(
    await rpc.getTransactionCount({ address: account, blockTag: "pending" }),
  ).toBe(2);
  await expect(run(proof)).rejects.toThrow(/signer/);
  await expect(run()).rejects.toThrow(/signer|configuration/);
});

it("allows other installed modules when sending but refuses to bind changed authorities as a fresh deployment", async () => {
  const { host, send, change, run } = fixture;
  await deployDirectly();
  const extra = await send(
    undefined,
    compileFrameContract(
      "Module",
      `pragma solidity 0.8.28;
 contract Module {
 function isModuleType(uint256) external pure returns(bool) {return true;}
 function onInstall(bytes calldata) external pure {}
 function onUninstall(bytes calldata) external pure {}
 }`,
    ).bytecode,
  );
  host.rehearse = async () => false;
  for (const kind of [2n, 11n]) {
    await change(true, kind, extra!);
    await expect(run()).rejects.toThrow(/configuration/);
    await expect(run(proof)).rejects.toThrow(/rehears/i);
    await change(false, kind, extra!);
  }
});
