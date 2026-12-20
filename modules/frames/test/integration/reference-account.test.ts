import { afterEach, beforeEach, expect, it } from "bun:test";
import type { ModuleAction, ModuleActionDescription } from "@evmcrispr/sdk";
import {
  COMPOSABLE_EXECUTOR_ADDRESS,
  PARAM_TYPE,
  rawParam,
  staticCallParam,
} from "@evmcrispr/sdk/onchain";
import {
  encodeComposable,
  encodeErc7579Execution,
  targetParam,
} from "@evmcrispr/sdk/onchain/compiler";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import {
  leanSphincsProvider,
  type ProofFrameReview,
  proofFrameCandidate,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  concatHex,
  createPublicClient,
  createTestClient,
  createWalletClient,
  custom,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  getContractAddress,
  type Hex,
  http,
  padHex,
  type Transport,
  toFunctionSelector,
  zeroAddress,
  zeroHash,
} from "viem";
import { compileFrameContract } from "../../scripts/compile";
import {
  type FrameAccountHost,
  type ProofActionData,
  proofReview,
  referenceFrameAccount,
  referenceLeanSphincsAccount,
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
  async function run(source = deploy, scriptTransport: Transport = transport) {
    const output: string[] = [];
    await createEvml()
      .use(withFrameAccounts(host))
      .with({
        chainId,
        transports: { [chainId]: scriptTransport },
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
    account = ref.account,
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
  async function interpret(source: string) {
    const runner = new Interpreter(
      createEvml().use(withFrameAccounts(host)).registry,
      {
        account: wallet.account.address,
        chainId,
        transports: { [chainId]: transport },
      },
    );
    const actions = await runner.interpret(`load frames
${source}`);
    expect(actions).toHaveLength(1);
    return actions[0] as ModuleAction<ProofActionData>;
  }
  return { host, run, rpc, test, send, change, count, reviews, interpret };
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
      migration: {
        account: {
          reference: true,
          validators: [{ address: validator, scheme: "secp256k1", signer }],
          executorCount: "0",
          classical: "present",
          recovery: "unknown",
        },
      },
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

async function deployDirectly(route: 0 | 1 = 0) {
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
      args: [route, validator, initData, 0n],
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
    const [inspection] = await run(`print @frames:inspect(${account})`);
    const migration = JSON.parse(inspection!).migration;
    expect(migration?.account.executorCount).toBe(kind === 2n ? "1" : "0");
    if (kind === 11n) expect(migration.account.validators[1].scheme).toBeNull();
    expect(migration.blockers.join(" ")).toMatch(
      kind === 2n ? /executor/i : /validator/i,
    );
    await expect(run()).rejects.toThrow(/configuration/);
    await expect(run(proof)).rejects.toThrow(/rehears/i);
    await change(false, kind, extra!);
  }
});

// Anvil can run ordinary CREATE2 and account calls. Capture the signed proof
// locally, substituting only the external signer and draft client callbacks.
const publicKey = padHex("0x1234", { size: 36 });
const otherKey = padHex("0x5678", { size: 36 });
function configurePQ(route: 0 | 1) {
  const { host, reviews } = fixture;
  const pq = referenceLeanSphincsAccount({ chainId, publicKey, route });
  const events: string[] = [];
  let reviewed: ProofFrameReview;
  const identity = {
    publicKey,
    async sign(message: Hex) {
      events.push("sign");
      expect(message).toBe(`${reviewed.sigHash}00000000`);
      return padHex("0xff", { size: 5646 });
    },
    async verify(key: Hex, message: Hex) {
      events.push("verify");
      return key === publicKey && message === `${reviewed.sigHash}00000000`;
    },
  };
  Object.assign(host, leanSphincsProvider(identity));
  host.profiles = [pq.profile];
  host.deployment.verifiers = [
    proofFrameCandidate.provisionalVerifiers.leanSPHINCS,
  ];
  host.rehearse = async (review) => {
    expect(reviews.length).toBeGreaterThan(0);
    reviewed = review;
    events.push("rehearse");
    return true;
  };
  host.send = async (_, review) => {
    events.push("submit");
    return review.txHash;
  };
  host.wait = async () => "dropped";
  const create = `frames:new-account $pq --validator ${pq.validator} --init-data ${publicKey} --route ${route}`;
  const use = (address = pq.account) =>
    transaction(address, `exec ${signer} "add(uint256)" 1`).replace(
      "--gas 90000",
      `--validator ${pq.validator} --gas 78700`,
    );
  return { pq, create, use, events, identity, review: () => reviewed };
}

for (const route of [0, 1] as const) {
  it(`route ${route} deploys and reuses a leanSPHINCS account, then reviews and signs with the selected public key`, async () => {
    const { run, count, reviews } = fixture;
    const { pq, create, use, events, review } = configurePQ(route);
    const [bound, inspection] = await run(`${create}
print $pq
print @frames:inspect($pq)`);
    expect(bound).toBe(pq.account);
    expect(JSON.parse(inspection!)).toMatchObject({
      executionRoute: route,
      migration: {
        account: {
          reference: true,
          classical: "none-observed",
          executorCount: "0",
        },
      },
      validators: [
        {
          address: pq.validator,
          installed: true,
          scheme: "leanSPHINCS",
          signer: publicKey,
        },
      ],
    });
    await run(create);
    expect(await count()).toBe(3);
    await expect(run(use())).rejects.toThrow(/dropped/);
    expect(events).toEqual(["rehearse", "sign", "verify", "submit"]);
    const description = reviews[0]!;
    expect(description.detail).toContain(publicKey);
    expect(description.meta).toContain("1000000000000000");
    expect(description.steps[0]!.label).toContain("leanSPHINCS");
    expect(description.notes.join(" ")).not.toContain("secp256k1");
    expect(review().request.frames).toMatchObject([
      {
        mode: 3,
        target: "0x00000000000000000000000000000000000081a3",
        key: publicKey,
        proofLength: 5646,
        limits: { execution: 21300n },
      },
      { mode: 1, limits: { execution: 78700n } },
      { mode: 2, target: route ? pq.account : signer },
    ]);
  }, 30000);

  it(
    `route ${route} uses the installed PQ pin at the existing account address and rejects signer or helper drift`,
    () => checkInstalledPQ(route),
    30000,
  );
}

it("distinguishes an absent requested validator from a conflicting enumeration", async () => {
  const { run, rpc } = fixture;
  const { pq, create } = configurePQ(0);
  await run(create);
  const inspect = `print @frames:inspect(${pq.account} ${validator})`;
  const [absent] = await run(inspect);
  const probes = {
    enumerationComplete: true,
    requestedValidator: validator,
    validators: [
      { address: pq.validator, installed: true },
      { address: validator, installed: false },
    ],
  };
  const clean = JSON.parse(absent!);
  expect(clean).toMatchObject(probes);
  expect(clean.migration.account.classical).toBe("none-observed");

  // Keep the installation probes unchanged but list the absent validator.
  const [conflict] = await run(
    inspect,
    custom({
      async request(args) {
        if (
          args.method === "eth_call" &&
          args.params[0].data === toFunctionSelector("getFrameValidators()")
        )
          return encodeAbiParameters(
            [{ type: "address[]" }],
            [[pq.validator, validator]],
          );
        return rpc.request(args);
      },
    }),
  );
  const disputed = JSON.parse(conflict!);
  expect(disputed).toMatchObject(probes);
  expect(disputed.migration.account.classical).toBe("unknown");
  expect(disputed.migration.blockers.join(" ")).toMatch(/validators/);
});

it("checks PQ deployment pins and host identity before any wallet request or review", async () => {
  const { run, host, count, reviews } = fixture;
  const { pq, create, use, identity, events } = configurePQ(0);
  identity.publicKey = otherKey;
  await expect(run(create)).rejects.toThrow(/key|signer/i);
  identity.publicKey = publicKey;
  host.deployment.verifiers = [
    proofFrameCandidate.provisionalVerifiers.secp256k1,
  ];
  await expect(run(create)).rejects.toThrow(/verifier/i);
  host.deployment.verifiers = [
    proofFrameCandidate.provisionalVerifiers.leanSPHINCS,
  ];
  host.profiles = [
    {
      ...pq.profile,
      validators: [
        { ...pq.profile.validators[0]!, scheme: "secp256k1", signer },
      ],
    },
  ];
  await expect(run(create)).rejects.toThrow(/profile/i);
  expect(await count()).toBe(0);
  host.profiles = [pq.profile];
  await run(create);
  identity.publicKey = otherKey;
  await expect(run(use())).rejects.toThrow(/key|signer/i);
  identity.publicKey = publicKey;
  const verify = host.verifyLeanSphincs;
  delete host.verifyLeanSphincs;
  await expect(run(use())).rejects.toThrow(/verif/i);
  host.verifyLeanSphincs = verify;
  host.deployment.verifiers = [];
  await expect(run(use())).rejects.toThrow(/verifier/i);
  expect(reviews).toHaveLength(0);
  expect(events).toEqual([]);
}, 30000);

async function checkInstalledPQ(route: 0 | 1) {
  const { host, change, test, run, reviews } = fixture;
  const { account, profile } = referenceFrameAccount({
    chainId,
    signer,
    route,
  });
  await deployDirectly(route);
  const { pq, create, use, events } = configurePQ(route);
  await run(create);
  const both = [...profile.validators, ...pq.profile.validators];
  host.profiles = [pq.profile, { ...profile, validators: both }];
  host.deployment.verifiers = Object.values(
    proofFrameCandidate.provisionalVerifiers,
  );
  await expect(run(use(account))).rejects.toThrow(/installed/i);
  await change(true, 11n, pq.validator, publicKey, account);
  for (const [index, scheme, key] of [
    [0, "leanSPHINCS", publicKey],
    [1, "secp256k1", signer],
  ] as const) {
    host.profiles = [
      {
        ...profile,
        validators: both.map((pin, i) =>
          i === index ? { ...pin, scheme, signer: key } : pin,
        ),
      },
    ];
    await expect(run(use(account))).rejects.toThrow(/scheme|profile/i);
  }
  expect(reviews).toHaveLength(0);
  host.profiles = [pq.profile, { ...profile, validators: both }];
  const helper = getContractAddress({ from: pq.validator, nonce: 1n });
  const snapshot = await test.snapshot();
  host.revalidate = async (_, stage) => {
    if (stage === "send")
      await test.setCode({ address: helper, bytecode: "0x6000" });
  };
  await expect(run(use(account))).rejects.toThrow(/revalidation/);
  expect(events).toEqual(["rehearse", "sign", "verify"]);
  await expect(run(use(account))).rejects.toThrow(/code/);
  await expect(run(create)).rejects.toThrow(/code/);
  await expect(run(`print @frames:inspect(${account})`)).rejects.toThrow(
    /code/,
  );
  await test.revert({ id: snapshot });
  host.revalidate = async (review, stage) => {
    if (stage === "sign") {
      await change(false, 11n, pq.validator, "0x", account);
      await change(true, 11n, pq.validator, otherKey, account);
      await test.setNonce({
        address: account,
        nonce: Number(review.request.nonce),
      });
    }
  };
  await expect(run(use(account))).rejects.toThrow(/revalidation/);
  await expect(run(use(account))).rejects.toThrow(/signer/);
  expect(events).toEqual(["rehearse", "sign", "verify", "rehearse"]);
}

it("stops a PQ request on cancellation, stale nonce or key rotation before submission", async () => {
  const { run, host, test } = fixture;
  const { pq, create, use, events, identity } = configurePQ(1);
  await run(create);
  for (const change of ["cancel", "nonce", "key"]) {
    const control = new AbortController();
    host.signal = control.signal;
    host.revalidate = async (review, stage) => {
      if (stage !== "send") return;
      if (change === "cancel") control.abort();
      if (change === "key") identity.publicKey = otherKey;
      if (change === "nonce")
        await test.setNonce({
          address: pq.account,
          nonce: Number(review.request.nonce) + 1,
        });
    };
    await expect(run(use())).rejects.toThrow(
      change === "cancel" ? /cancel|abort/i : /revalidation/,
    );
    expect(events.splice(0)).toEqual(["rehearse", "sign", "verify"]);
  }
}, 30000);

it("checks the account helper before trusting the reference signer", async () => {
  await deployDirectly();
  const { test, run } = fixture;
  await test.setCode({
    address: getContractAddress({ from: account, nonce: 1n }),
    bytecode: "0x6000",
  });
  await expect(run(`print @frames:inspect(${account})`)).rejects.toThrow(
    /code/,
  );
});

async function lifecycle(route: 0 | 1 = 0) {
  const { host, run, change } = fixture;
  const old = referenceFrameAccount({ chainId, signer, route });
  await deployDirectly(route);
  const { pq, create, events, identity } = configurePQ(route);
  await run(create);
  host.deployment.verifiers = Object.values(
    proofFrameCandidate.provisionalVerifiers,
  );
  const profile = {
    ...old.profile,
    validators: [...old.profile.validators, ...pq.profile.validators],
  };
  host.profiles = [profile];
  const tx = (
    body: string,
    by: Address = validator,
  ) => `frames:tx --account ${old.account} --validator ${by} --gas 78000 --state-gas 650000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  ${body}
)`;
  const add = `frames:install-validator ${pq.validator} ${publicKey}`;
  const drop = `frames:uninstall-validator ${validator}`;
  const seed = () => change(true, 11n, pq.validator, publicKey, old.account);
  return { pq, old, tx, add, drop, seed, events, identity, profile };
}

for (const route of [0, 1] as const) {
  it(`route ${route} reviews one self-directed validator call with independent execution and state limits`, async () => {
    const { interpret } = fixture;
    const { pq, old, tx, seed } = await lifecycle(route);
    const { account } = old;
    for (const install of [true, false]) {
      if (!install) await seed();
      const target = install ? pq.validator : validator;
      const cmd = install
        ? "frames:install-validator $pqValidator $pqConfig"
        : "frames:uninstall-validator $old";
      const action = await interpret(`set $pqValidator ${pq.validator}
set $pqConfig ${publicKey}
set $old ${validator}
${tx(`${cmd} --gas 200000`, install ? validator : pq.validator)}`);
      const data = encodeFunctionData({
        abi: frameAccount8286Abi,
        functionName: install ? "installModule" : "uninstallModule",
        args: [11n, target, install ? publicKey : "0x"],
      });
      expect(action.data.body).toMatchObject([
        {
          mode: "sender",
          target: account,
          data,
          value: 0n,
          gas: 200000n,
          stateGas: 650000n,
        },
      ]);
      const frames = proofReview(action.data).request.frames;
      expect(frames).toHaveLength(3);
      expect(frames[1]!.limits.execution).toBe(78000n);
      expect(frames[2]).toMatchObject({
        mode: 2,
        target: account,
        data: route
          ? encodeFunctionData({
              abi: frameAccount8286Abi,
              functionName: "execute",
              args: [
                zeroHash,
                encodePacked(
                  ["address", "uint256", "bytes"],
                  [account, 0n, data],
                ),
              ],
            })
          : data,
      });
      const label = action.description.steps[2]!.label;
      expect(label).toMatch(
        install ? /install.*leanSPHINCS/i : /uninstall.*secp256k1/i,
      );
      expect(label).toContain(target);
      expect(label).toContain(install ? publicKey : signer);
      expect(action.description.notes.join(" ")).toMatch(/ECDSA/);
    }
  }, 30000);
}

it("only accepts standalone validator commands from a configured proof transaction", async () => {
  const { interpret } = fixture;
  const { add, drop, tx } = await lifecycle();
  for (const source of [
    add,
    drop,
    `frames:tx --account ${signer} --gas 90000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (\n${add}\n)`,
    tx(`frames:default (\n${add}\n)`),
    tx(`batch (\n${add}\n)`),
    tx(`${add}\n${add}`),
    tx(`${add}\n${drop}`),
    tx(`${add}\nexec ${signer} "application()"`),
  ])
    await expect(interpret(source)).rejects.toThrow(
      /standalone|configured|only.*frames:tx/i,
    );
});

it("requires a fresh destination, exact reviewed configuration and matching host key and helper", async () => {
  const { interpret, host, test } = fixture;
  const { add, tx, pq, profile, identity } = await lifecycle();
  for (const bad of ["0x01", otherKey, padHex("0x00", { size: 36 })])
    await expect(interpret(tx(add.replace(publicKey, bad)))).rejects.toThrow(
      /config|key/i,
    );
  await expect(
    interpret(tx(add.replace(pq.validator, signer))),
  ).rejects.toThrow(/pin|validator/i);
  for (const validators of [
    ref.profile.validators,
    [...profile.validators, ...pq.profile.validators],
  ]) {
    host.profiles = [{ ...profile, validators }];
    await expect(interpret(tx(add))).rejects.toThrow(/pin|profile/i);
  }
  host.profiles = [profile];
  identity.publicKey = otherKey;
  await expect(interpret(tx(add))).rejects.toThrow(/signer|key/i);
  identity.publicKey = publicKey;
  for (const address of [
    pq.validator,
    getContractAddress({ from: pq.validator, nonce: 1n }),
  ]) {
    const id = await test.snapshot();
    await test.setCode({ address, bytecode: "0x6000" });
    await expect(interpret(tx(add))).rejects.toThrow(/code/i);
    await test.revert({ id });
  }
});

it("rejects raw installation calldata for a different public key", async () => {
  const { interpret } = fixture;
  const { tx, pq } = await lifecycle();
  const data = encodeFunctionData({
    abi: frameAccount8286Abi,
    functionName: "installModule",
    args: [11n, pq.validator, otherKey],
  });
  await expect(interpret(tx(`send ${account} --data ${data}`))).rejects.toThrow(
    /configuration differs from the pinned signer/i,
  );
});

it("requires an explicit, installed surviving authority, including for direct and wrapped raw calls", async () => {
  const { interpret, host } = fixture;
  const { add, drop, tx, seed, pq, profile } = await lifecycle();
  const raw = `exec ${account} "uninstallModule(uint256,address,bytes)" 11 ${validator} @bytes("" utf8)`;
  const data = encodeFunctionData({
    abi: frameAccount8286Abi,
    functionName: "uninstallModule",
    args: [11n, validator, "0x"],
  });
  for (const call of [raw, drop])
    await expect(interpret(tx(call))).rejects.toThrow(/surviv|authoriz|last/i);
  await expect(interpret(tx(drop, pq.validator))).rejects.toThrow(/installed/i);
  await seed();
  await expect(interpret(tx(add))).rejects.toThrow(/installed/i);
  host.profiles = [{ ...profile, defaultValidator: pq.validator }];
  await expect(
    interpret(tx(drop).replace(` --validator ${validator}`, "")),
  ).rejects.toThrow(/explicit|--validator/i);
  const accepted = await interpret(tx(raw, pq.validator));
  expect(accepted.description.steps[2]!.label).toMatch(/uninstall/i);
  for (const body of [
    `${raw}\n${raw}`,
    `batch (\n${raw}\nexec ${signer} "other()"\n)`,
    `batch !(\n${raw}\n)`,
    ...[account, zeroAddress].map(
      (to) =>
        `exec ${account} "execute(bytes32,bytes)" ${zeroHash} ${encodePacked(["address", "uint256", "bytes"], [to, 0n, data])}`,
    ),
  ])
    await expect(interpret(tx(body, pq.validator))).rejects.toThrow(
      /standalone|nested|wrap/i,
    );
});

it("stops a removal on rejected authorization, cancellation or target drift before signing or submission", async () => {
  const { run, host, test, change } = fixture;
  const { seed, drop, tx, pq, events } = await lifecycle();
  await seed();
  const script = tx(drop, pq.validator);
  const rehearse = host.rehearse;
  host.rehearse = async () => false;
  await expect(run(script)).rejects.toThrow(/rehears/i);
  expect(events).toEqual([]);
  host.rehearse = rehearse;
  for (const stage of ["cancel", "sign", "send"]) {
    const id = await test.snapshot();
    const control = new AbortController();
    host.signal = control.signal;
    host.revalidate = async (review, step) => {
      if (stage === "cancel") control.abort();
      if (step !== stage) return;
      await change(false, 11n, validator);
      await change(true, 11n, validator, padHex("0x22"));
      await test.setNonce({
        address: account,
        nonce: Number(review.request.nonce),
      });
    };
    await expect(run(script)).rejects.toThrow(
      stage === "cancel" ? /cancel|abort/i : /revalidation/,
    );
    expect(events.splice(0)).toEqual(
      stage === "send" ? ["rehearse", "sign", "verify"] : ["rehearse"],
    );
    await test.revert({ id });
  }
}, 30000);

it("keeps safe low-level calls and rejects hidden validator changes through batch and composable execution", async () => {
  const { interpret } = fixture;
  const { tx } = await lifecycle(1);
  const { account } = referenceFrameAccount({ chainId, signer, route: 1 });
  const data = encodeFunctionData({
    abi: frameAccount8286Abi,
    functionName: "uninstallModule",
    args: [11n, validator, "0x"],
  });
  for (const to of [signer, account, zeroAddress] as const) {
    const batch = encodeErc7579Execution([
      { to: signer, data: "0x" },
      { to, data },
    ]);
    const smart = encodeComposable(
      [
        {
          functionSig: data.slice(0, 10) as Hex,
          inputParams: [targetParam(to), rawParam(`0x${data.slice(10)}`)],
          outputParams: [],
        },
      ],
      "executor",
    );
    for (const [target, bytes] of [
      [account, batch],
      [COMPOSABLE_EXECUTOR_ADDRESS, smart],
    ] as const) {
      const result = interpret(tx(`send ${target} --data ${bytes}`));
      if (to === signer) expect((await result).data.body[0]!.data).toBe(bytes);
      else await expect(result).rejects.toThrow(/nested|standalone|wrap/i);
    }
  }
});

it("rejects a validator change whose target resolves to the account at runtime", async () => {
  const { interpret, rpc } = fixture;
  const { tx, old } = await lifecycle(1);
  const lookup = {
    abi: frameAccountFactory8286Abi,
    functionName: "getAddress",
    args: [1, validator, initData, 0n],
  } as const;
  expect(await rpc.readContract({ address: factory, ...lookup })).toBe(
    old.account,
  );
  const data = encodeComposable(
    [
      {
        functionSig: toFunctionSelector(
          "uninstallModule(uint256,address,bytes)",
        ),
        inputParams: [
          {
            ...staticCallParam(factory, encodeFunctionData(lookup)),
            paramType: PARAM_TYPE.Target,
          },
          rawParam(
            encodeAbiParameters(
              [{ type: "uint256" }, { type: "address" }, { type: "bytes" }],
              [11n, validator, "0x"],
            ),
          ),
        ],
        outputParams: [],
      },
    ],
    "executor",
  );
  await expect(
    interpret(tx(`send ${COMPOSABLE_EXECUTOR_ADDRESS} --data ${data}`)),
  ).rejects.toThrow(/nested smart account changes require standalone review/i);
});

it("preserves safe self reads and external calls in raw single and batch execution", async () => {
  const { interpret } = fixture;
  const { tx } = await lifecycle();
  const read = encodeFunctionData({
    abi: frameAccount8286Abi,
    functionName: "getFrameValidators",
  });
  for (const calls of [
    [{ to: account, data: read }],
    [
      { to: zeroAddress, data: read },
      { to: signer, data: "0x" },
    ],
  ] as const) {
    const data = encodeErc7579Execution(calls);
    const action = await interpret(tx(`send ${account} --data ${data}`));
    expect(action.data.body[0]!.data).toEqual(data);
  }
});

it("reviews the inverse installation from a pinned leanSPHINCS signer with strict ABI address configuration", async () => {
  const { interpret, change } = fixture;
  const { tx, pq, seed, drop } = await lifecycle();
  await seed();
  await change(false, 11n, validator);
  await expect(interpret(tx(drop, pq.validator))).rejects.toThrow(
    /not installed/i,
  );
  const restore = (config: Hex) =>
    interpret(
      tx(`frames:install-validator ${validator} ${config}`, pq.validator),
    );
  for (const config of [
    zeroHash,
    padHex("0x22"),
    `0xff${initData.slice(4)}`,
  ] as const)
    await expect(restore(config)).rejects.toThrow(/configuration/i);
  const restored = await restore(initData);
  expect(restored.description.steps[2]!.label).toContain(signer);
  expect(restored.description.notes.join(" ")).toMatch(/add.*ECDSA/i);
});
