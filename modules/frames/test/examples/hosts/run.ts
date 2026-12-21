import assert from "node:assert/strict";
import { resolve } from "node:path";
import { startNode } from "@evmcrispr/test-utils";
import { createEvml } from "@evmcrispr/test-utils/evml";
import { leanSphincs, proofFrameCandidate } from "@evmcrispr/viem-frames";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
} from "viem";
import {
  type LocalFrameConfig,
  localFrameReader,
  referenceLeanSphincsAccount,
} from "../../../src";
import { leanSphincsTestSigner } from "../../eels/signer";

const browser = process.argv[2] === "terminal";
assert(browser || process.argv[2] === "cli", "Pass cli or terminal");
const root = resolve(import.meta.dir, "../../../../..");
const scripts: string[] = [];
const signer = await leanSphincsTestSigner();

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
  const route = browser ? 1 : 0;
  const ref = referenceLeanSphincsAccount({
    chainId,
    publicKey: signer.publicKey,
    route,
  });
  const config: LocalFrameConfig = {
    rpcUrl: node.url,
    publicKey: signer.publicKey,
    profiles: [ref.profile],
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
  };
  const outputs: string[] = [];
  const settings = {
    chainId,
    transports: { [chainId]: transport },
    account: payer,
    onOutput: (line: string) => {
      outputs.push(line);
    },
  };
  const evml = createEvml().use(localFrameReader(config));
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
  await test.setBalance({ address: ref.account, value: 10n ** 18n });
  await test.setNextBlockBaseFeePerGas({ baseFeePerGas: 1n });
  await test.mine({ blocks: 1 });
  for (const rollback of [false, true]) {
    const second = rollback
      ? `exec ${ref.account} "unknownMethod()"`
      : `send ${target} --value 12`;
    const body = `frames:tx --account ${ref.account} --validator ${ref.validator} --gas 78700 --state-gas 200000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  batch (
    send ${target} --value 7 --gas 95000
    ${second} --gas 95000
  )
)`;

    scripts.push(`load frames\n${body}`);
  }
  const child = Bun.spawn(
    browser
      ? [
          "node_modules/.bin/playwright",
          "test",
          "frames.spec.ts",
          "--workers=1",
        ]
      : ["bun", "--no-env-file", "test/frames-local.ts"],
    {
      cwd: resolve(root, browser ? "apps/evmcrispr-terminal" : "packages/cli"),
      env: {
        ...process.env,
        FRAMES_EXAMPLE: JSON.stringify({ scripts, target, config }, (_, v) =>
          typeof v === "bigint" ? `${String(v)}n` : v,
        ),
        EVMCRISPR_FRAMES_HOST: resolve(import.meta.dir, "terminal.ts"),
        VITE_PUBLIC_EXPERIMENTAL: "true",
      },
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  process.exitCode = await child.exited;
} finally {
  node.kill();
}
