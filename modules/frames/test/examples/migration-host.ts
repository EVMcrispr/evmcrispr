import assert from "node:assert/strict";
import type { ModuleAction } from "@evmcrispr/sdk";
import { silentReport } from "@evmcrispr/sdk/host";
import {
  COMPOSABLE_EXECUTOR_ADDRESS as executor,
  COMPOSABLE_STORAGE_ADDRESS as storage,
} from "@evmcrispr/sdk/onchain";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import {
  finalizeProofFrameTransaction,
  leanSphincs,
  type leanSphincsProvider,
  type ProofFrameReview,
  proofFrameCandidate,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeFunctionData,
  type Hex,
  http,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import composable from "../../../../packages/test-utils/src/onchain/fixtures/erc8211.json";
import { createRevmBackend } from "../../../sim/src/lib/revm-backend";
import * as frames from "../../src";
import { frameAccount8286Abi as abi } from "../../src/contracts/artifacts";

const chainId = 31337;
const { seven, box, sevenRuntime, boxRuntime } = frames.frameMigrationFixture;
export function localMigrationNode() {
  return startNode([
    "--chain-id",
    "31337",
    "--base-fee",
    "1",
    "--timestamp",
    "1800000000",
  ]);
}
export async function migrationHost(
  node: LocalNode,
  route: 0 | 1,
  old: PrivateKeyAccount,
  adapter: ReturnType<typeof leanSphincsProvider>,
  refuse: () => Promise<never>,
) {
  const ref = frames.referenceFrameAccount({
    chainId,
    signer: old.address,
    route,
  });
  const pq = frames.referenceLeanSphincsAccount({
    chainId,
    publicKey: adapter.leanSphincsPublicKey(),
    route,
  });
  const { account } = ref;
  const transport = http(node.url);
  const rpc = createPublicClient({
    transport,
    cacheTime: 0,
    pollingInterval: 10,
    ccipRead: false,
  });
  const test = createTestClient({ transport, mode: "anvil" });
  const [payer] = await createWalletClient({ transport }).getAddresses();
  const wallet = createWalletClient({ transport, account: payer });
  const settings = {
    chainId,
    transports: { [chainId]: transport },
    account: payer,
  };
  const host: frames.FrameAccountHost = {
    rpc,
    profiles: [ref.profile, pq.profile],
    deployment: {
      profileId: proofFrameCandidate.id,
      specCommit: proofFrameCandidate.specCommit,
      chainId: 31337n,
      fixtureRelease: "local",
      genesisHash: (await rpc.getBlock({ blockNumber: 0n })).hash!,
      fork: { name: "local", timestamp: 0n },
      verifiers: [
        leanSphincs.verifier,
        proofFrameCandidate.provisionalVerifiers.secp256k1,
      ],
      rpcMethods: ["eth_chainId", "eth_getBlockByNumber"],
    },
    leanSphincsPublicKey: adapter.leanSphincsPublicKey,
    verifyLeanSphincs: adapter.verifyLeanSphincs,
    provider: refuse,
    rehearse: refuse,
    send: refuse,
    wait: refuse,
  };
  await createEvml()
    .use(frames.withFrameAccounts(host))
    .with(settings)
    .script(
      "load frames\n" +
        [ref, pq]
          .map(
            (r, i) =>
              `frames:new-account $a${i} --validator ${r.validator} --init-data ${r.initData} --route ${route}`,
          )
          .join("\n"),
    )
    .execute(wallet, { prepareChains: false });
  await test.setBalance({ address: account, value: 10n ** 18n });
  await test.setCode({
    address: executor,
    bytecode: composable.executor as Hex,
  });
  await test.setCode({ address: storage, bytecode: composable.storage as Hex });
  await test.setCode({ address: seven, bytecode: sevenRuntime });
  await test.setCode({
    address: box,
    bytecode: boxRuntime,
  });
  await test.impersonateAccount({ address: account });
  try {
    const hash = await wallet.sendTransaction({
      chain: null,
      account,
      to: account,
      data: encodeFunctionData({
        abi,
        functionName: "installModule",
        args: [2n, executor, "0x"],
      }),
      gas: 800000n,
    });
    assert.equal(
      (await rpc.waitForTransactionReceipt({ hash })).status,
      "success",
    );
  } finally {
    await test.stopImpersonatingAccount({ address: account });
  }
  await test.setNextBlockBaseFeePerGas({ baseFeePerGas: 1n });
  await test.mine({ blocks: 1 });
  host.profiles = [
    {
      ...ref.profile,
      validators: [...ref.profile.validators, ...pq.profile.validators],
    },
  ];
  async function run(script: string, h = host) {
    const outputs: string[] = [];
    const interpreter = new Interpreter(
      createEvml().use(frames.withFrameAccounts(h)).registry,
      { ...settings, onOutput: (s) => outputs.push(s) },
    );
    const actions = await interpreter.interpret(`load frames\n${script}`);
    return { actions, outputs };
  }
  const { actions } =
    await run(`frames:tx --account ${account} --validator ${ref.validator} --gas 400000 --state-gas 650000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
 batch !(
  exec ${seven} "seven() returns (uint256)" -> [$seven]
  exec ${box} "put(uint256)" $seven
 )
)`);
  assert.equal(actions.length, 1);
  const action = actions[0] as ModuleAction<frames.ProofActionData>;
  async function sign(
    review: ProofFrameReview,
    scheme: "leanSPHINCS" | "secp256k1",
  ) {
    if (scheme === "leanSPHINCS")
      return finalizeProofFrameTransaction(
        review,
        await adapter.provider(review),
      ).rawTransaction;
    assert.equal(scheme, "secp256k1");
    const sig = await old.sign({ hash: review.sigHash });
    return finalizeProofFrameTransaction(review, [
      `0x0${Number.parseInt(sig.slice(-2), 16) - 27}${sig.slice(2, -2)}`,
    ]).rawTransaction;
  }
  async function fork(
    createBackend: typeof createRevmBackend,
    blockNumber: bigint,
  ) {
    const backend = await createBackend({
      chainId,
      upstreamRpcUrl: node.url,
      blockNumber: Number(blockNumber),
    });
    return () => backend.simContext!(action, { report: silentReport });
  }
  async function prepare(createBackend = createRevmBackend): Promise<{
    steps: Awaited<ReturnType<typeof frames.prepareFrameMigration>>["steps"];
    migration: frames.FrameMigration;
    rawTransactions: Hex[];
  }> {
    const batch = action.data;
    const { steps, ...snapshot } = await frames.prepareFrameMigration(
      host,
      batch,
    );

    const rawTransactions = await Promise.all(
      steps.map(({ review, scheme }) => sign(review, scheme)),
    );
    const migration: frames.FrameMigration = {
      batch,
      ...snapshot,
      rawTransactions,
      openFork: (_branch, n) => fork(createBackend, n),
    };
    return { migration, steps, rawTransactions };
  }
  return {
    host,
    run,
    prepare,
    batch: action.data,
    payer,
    async seed(data: Hex, to?: Address) {
      const hash = await wallet.sendTransaction({
        chain: null,
        gas: 11000000n,
        data,
        to,
      });
      const receipt = await rpc.waitForTransactionReceipt({ hash });
      assert.equal(receipt.status, "success");
      return receipt.contractAddress;
    },
    sign,
    fork,
    ref,
    pq,
  };
}
export type MigrationHost = Awaited<ReturnType<typeof migrationHost>>;
