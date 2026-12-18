import "../../setup";
import { getTransports } from "@evmcrispr/test-utils";
import { describeParity } from "@evmcrispr/test-utils/onchain";
import { encodeFunctionData, http } from "viem";
import { helpers } from "../../../src/_generated";
import { eezBaseAbi } from "../../../src/abis";
import { EEZ_CHAINS } from "../../../src/constants";
import { eezForks, L1_ID, L2_ROLLUP_ID, sendAs, USER } from "../../forks";

/**
 * `@eez:proxy!` and `@eez:target!` against the registry on a fork of
 * Chiado, where the Assertions core is deployed at its canonical address.
 *
 * Both are plain registry reads, so the faces agree, with one declared
 * exception: the registry answers a non-proxy with zeroes where the
 * off-chain face refuses.
 */

const DEAD = "0x000000000000000000000000000000000000dEaD";
/** A rollup address whose L1 proxy the setup below makes sure exists. */
const KNOWN = "0x000000000000000000000000000000000000bEEF";
const { registry } = EEZ_CHAINS[L1_ID];
const fork = (await eezForks()).l1;
const l1 = fork.client;

const proxyOf = (target: `0x${string}`) =>
  l1.readContract({
    address: registry,
    abi: eezBaseAbi,
    functionName: "computeCrossChainProxyAddress",
    args: [target, L2_ROLLUP_ID],
  });

const ensureKnownProxy = async () => {
  const proxy = await proxyOf(KNOWN);
  const code = await l1.getCode({ address: proxy });
  if (code && code !== "0x") return;
  await sendAs(fork, USER, {
    to: registry,
    data: encodeFunctionData({
      abi: eezBaseAbi,
      functionName: "createCrossChainProxy",
      args: [KNOWN, L2_ROLLUP_ID],
    }),
  });
};
const knownProxy = await proxyOf(KNOWN);

describeParity("@eez", {
  module: "eez",
  helpers,
  chainId: L1_ID,
  transports: { ...getTransports(), [L1_ID]: http(fork.url) },
  client: l1,
  setup: ensureKnownProxy,
  cases: [
    {
      name: "proxy of a rollup contract",
      run: `@eez:proxy(chiadoX ${DEAD})`,
      compile: `@eez:proxy!(chiadoX ${DEAD})`,
    },
    {
      name: "target of a registered proxy",
      run: `@eez:target(gnosisChiado ${knownProxy})`,
      compile: `@eez:target!(gnosisChiado ${knownProxy})`,
    },
    {
      name: "round trip with a live target",
      run: `@eez:proxy(chiadoX @eez:target(gnosisChiado ${knownProxy}))`,
      compile: `@eez:proxy!(chiadoX @eez:target!(gnosisChiado ${knownProxy}))`,
    },
    {
      name: "a non-proxy resolves to the zero address instead of failing",
      helper: "target",
      run: `@eez:target(gnosisChiado ${DEAD})`,
      compile: `@eez:target!(gnosisChiado ${DEAD})`,
      runThrows: "not a cross-chain proxy",
    },
    {
      name: "refuses another chain's registry",
      helper: "target",
      run: `@eez:target(chiadoX ${DEAD})`,
      compile: `@eez:target!(chiadoX ${DEAD})`,
      refuses: "runs on",
    },
  ],
});
