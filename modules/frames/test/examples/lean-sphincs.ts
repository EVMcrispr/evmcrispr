// Use only the public test identity from test/eels/README.md. With --simulate
// we explicitly sign the reviewed examples, outside the simulation host.
import assert from "node:assert/strict";
import { startNode } from "@evmcrispr/test-utils";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import {
  finalizeProofFrameTransaction,
  leanSphincs,
  leanSphincsProvider,
  proofFrameCandidate,
} from "@evmcrispr/viem-frames";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
} from "viem";
import Sim from "../../../sim/src";
import {
  type FrameAccountHost,
  type ProofActionData,
  proofReview,
  referenceLeanSphincsAccount,
  withFrameAccounts,
} from "../../src";
import { leanSphincsTestSigner } from "../eels/signer";

const simulate = process.argv.includes("--simulate");
const signer = await leanSphincsTestSigner();
const adapter = leanSphincsProvider(signer);
const chainId = 31337;
const node = await startNode([
  "--chain-id",
  String(chainId),
  "--base-fee",
  "1",
  "--timestamp",
  "1800000000",
]);
try {
  const transport = http(node.url);
  const rpc = createPublicClient({ transport, cacheTime: 0, ccipRead: false });
  const test = createTestClient({ transport, mode: "anvil" });
  const [payer, target] = await createWalletClient({
    transport,
  }).getAddresses();
  if (!payer || !target) throw Error("Missing Anvil accounts");
  const wallet = createWalletClient({ transport, account: payer });
  let forbidden = 0;
  let verified = 0;
  const disabled = async () => {
    forbidden++;
    throw Error("Host signing and submission are disabled");
  };
  for (const route of [0, 1] as const) {
    const ref = referenceLeanSphincsAccount({
      chainId,
      publicKey: signer.publicKey,
      route,
    });
    const host: FrameAccountHost = {
      rpc,
      profiles: [ref.profile],
      leanSphincsPublicKey: adapter.leanSphincsPublicKey,
      async verifyLeanSphincs(...args) {
        const valid = await adapter.verifyLeanSphincs(...args);
        if (valid) verified++;
        return valid;
      },
      deployment: {
        profileId: proofFrameCandidate.id,
        specCommit: proofFrameCandidate.specCommit,
        fixtureRelease: "anvil-local-deploy-only",
        chainId: BigInt(chainId),
        genesisHash: (await rpc.getBlock({ blockNumber: 0n })).hash!,
        fork: { name: "local", timestamp: 0n },
        verifiers: [leanSphincs.verifier],
        rpcMethods: ["eth_chainId", "eth_getBlockByNumber"],
      },
      provider: disabled,
      rehearse: disabled,
      send: disabled,
      wait: disabled,
    };
    const outputs: string[] = [];
    const settings = {
      chainId,
      transports: { [chainId]: transport },
      account: payer,
      onOutput: (line: string) => {
        outputs.push(line);
        console.log(line);
      },
    };
    const evml = createEvml().use(withFrameAccounts(host));
    await evml
      .with(settings)
      .script(`load frames
print @frames:reference-account(${ref.validator} ${ref.initData} 0 ${route})
frames:new-account $a --validator ${ref.validator} --init-data ${ref.initData} --route ${route}
print $a
print @frames:inspect($a)`)
      .execute(wallet, { prepareChains: false });

    if (outputs[0] !== ref.account || outputs[1] !== ref.account)
      throw Error("Unexpected reference account address");
    if (simulate) {
      await test.setBalance({ address: ref.account, value: 10n ** 18n });
      await test.setNextBlockBaseFeePerGas({ baseFeePerGas: 1n });
      await test.mine({ blocks: 1 });
    }
    for (const rollback of simulate ? [false, true] : [false]) {
      const second = rollback
        ? `exec ${ref.account} "unknownMethod()"`
        : `send ${target} --value 12`;
      const body = `frames:tx --account ${ref.account} --validator ${ref.validator} --gas 78700 --state-gas 200000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  batch (
    send ${target} --value 7 --gas 95000
    ${second} --gas 95000
  )
)`;
      const interpreter = new Interpreter(evml.registry, settings);
      const [action] = await interpreter.interpret(`load frames\n${body}`);
      if (
        !action ||
        !("type" in action) ||
        action.type !== "module" ||
        action.module !== "frames" ||
        action.kind !== "erc8286"
      )
        throw Error("Expected an ERC-8286 review");
      console.dir(action.description, { depth: null });
      if (!simulate) continue;

      const review = proofReview(action.data as ProofActionData);
      const proofs = await adapter.provider(review);
      const { rawTransaction } = finalizeProofFrameTransaction(review, proofs);
      const balance = await rpc.getBalance({ address: target });
      const block = await rpc.getBlockNumber();
      for (const using of ["ethereumjs", "revm"]) {
        for (const signed of [false, true]) {
          const frames = withFrameAccounts(
            signed ? { ...host, simulation: { rawTransaction } } : host,
          );
          const fork = createEvml().use(Sim).use(frames);
          const runner = new Interpreter(fork.registry, settings);
          const logs: string[] = [];
          runner.registerLogListener((line) => logs.push(line));
          const count = verified;
          await runner.interpret(`load frames
load sim
sim:fork --using ${using} --on 31337 (
  ${body}
  sim:expect @bool(@balance(ETH ${target}) == ${balance + (rollback ? 0n : 19n)})
)`);
          assert.equal(verified, count + Number(signed));
          assert.equal(forbidden, 0);
          assert.equal(await rpc.getBlockNumber(), block);
          assert.equal(await rpc.getBalance({ address: target }), balance);
          assert(!logs.join("\n").includes(rawTransaction));
          const status = logs.find(
            (line) =>
              line.includes("Execution ") && line.includes("authorization"),
          );
          assert(status);
          assert(
            status.includes(
              rollback ? "Execution reverted" : "Execution success",
            ),
          );
          assert(
            status.includes(
              signed ? "authorization verified" : "authorization unknown",
            ),
          );
          assert(status.includes("relay eligibility unknown"));
          console.log(
            "route",
            route,
            using,
            signed ? "signed" : "unsigned preview · estimated gas and fees",
            review.txHash,
            status,
          );
        }
      }
    }
  }
} finally {
  node.kill();
}
