// Run from modules/frames with the disposable signer from test/eels/README.md.
// Only ordinary wallet deployments run on Anvil. Stop at the EVML review.
import { startNode } from "@evmcrispr/test-utils";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import {
  leanSphincs,
  leanSphincsProvider,
  proofFrameCandidate,
} from "@evmcrispr/viem-frames";
import { createPublicClient, createWalletClient, http } from "viem";
import { referenceLeanSphincsAccount, withFrameAccounts } from "../../src";
import { leanSphincsTestSigner } from "../eels/signer";

const signer = await leanSphincsTestSigner();
const chainId = 31337;
const node = await startNode(["--chain-id", String(chainId)]);
try {
  const transport = http(node.url);
  const rpc = createPublicClient({ transport, cacheTime: 0, ccipRead: false });
  const [payer, target] = await createWalletClient({
    transport,
  }).getAddresses();
  if (!payer || !target) throw Error("Missing Anvil accounts");
  const wallet = createWalletClient({ transport, account: payer });
  const disabled = async () => {
    throw Error("Review only");
  };
  for (const route of [0, 1] as const) {
    const ref = referenceLeanSphincsAccount({
      chainId,
      publicKey: signer.publicKey,
      route,
    });
    const frames = withFrameAccounts({
      rpc,
      profiles: [ref.profile],
      ...leanSphincsProvider(signer),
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
      rehearse: disabled,
      send: disabled,
      wait: disabled,
    });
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
    const evml = createEvml().use(frames);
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
    const interpreter = new Interpreter(evml.registry, settings);
    const [action] = await interpreter.interpret(`load frames
frames:tx --account ${ref.account} --validator ${ref.validator} --gas 78700 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  batch (
    send ${target} --value 1
    send ${target} --value 2
  )
)`);
    if (
      !action ||
      !("type" in action) ||
      action.type !== "module" ||
      action.kind !== "erc8286"
    )
      throw Error("Expected an ERC-8286 review");
    console.dir(action.description, { depth: null });
  }
} finally {
  node.kill();
}
