/**
 * Chain and RPC endpoint configuration, kept free of browser globals so it
 * can be imported from the EVML Web Worker (wagmi.ts touches `window` at
 * module scope and must stay main-thread only).
 */
import type { ChainDef, ModuleChainDef } from "@evmcrispr/core";
import { isChainGatewayDef, toViemChain } from "@evmcrispr/core";
import {
  experimentalModuleChains,
  moduleChains,
} from "@evmcrispr/modules/chains";
import { isExperimentalEnabled } from "@evmcrispr/sdk/host";
import type { Chain, Transport } from "viem";
import { defineChain, http } from "viem";
import {
  abstract,
  apeChain,
  arbitrum,
  arbitrumNova,
  arbitrumSepolia,
  arcTestnet,
  aurora,
  avalanche,
  base,
  baseSepolia,
  berachain,
  bitTorrent,
  blast,
  bob,
  boba,
  bsc,
  celo,
  coreDao,
  cronos,
  cronoszkEVM,
  fantom,
  gnosis,
  gnosisChiado,
  harmonyOne,
  hashkey,
  hemi,
  immutableZkEvm,
  ink,
  katana,
  kava,
  klaytn,
  kroma,
  linea,
  lisk,
  mainnet,
  manta,
  mantle,
  megaeth,
  merlin,
  metalL2,
  metis,
  moonbeam,
  moonriver,
  optimism,
  optimismSepolia,
  polygon,
  polygonAmoy,
  polygonZkEvm,
  polygonZkEvmCardona,
  scroll,
  sepolia,
  telos,
  tempo,
  thunderCore,
  unichain,
  viction,
  wemix,
  worldchain,
  xLayer,
  zeroGMainnet,
  zeroNetwork,
  zetachain,
  zircuit,
  zksync,
  zora,
} from "viem/chains";
import { applyBrowserUrlPolicy, browserSafeUrl } from "./browserSafeUrl";

const DRPC_API_KEY = import.meta.env.VITE_DRPC_API_KEY;

function drpcUrl(drpcChain: string) {
  return `https://lb.drpc.live/${drpcChain}/${DRPC_API_KEY}`;
}

const hyperliquid = defineChain({
  id: 999,
  name: "Hyperliquid",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: [] } },
});

const mezo = defineChain({
  id: 31612,
  name: "Mezo",
  nativeCurrency: { name: "BTC", symbol: "BTC", decimals: 18 },
  rpcUrls: { default: { http: [] } },
});

const moca = defineChain({
  id: 2288,
  name: "Moca",
  nativeCurrency: { name: "MOCA", symbol: "MOCA", decimals: 18 },
  rpcUrls: { default: { http: [] } },
});

const chainConfig: [Chain, string][] = [
  [mainnet, `ethereum`],
  [bsc, `bsc`],
  [polygon, `polygon`],
  [arbitrum, `arbitrum`],
  [optimism, `optimism`],
  [zksync, `zksync`],
  [linea, `linea`],
  [base, `base`],
  [fantom, `fantom`],
  [avalanche, `avalanche`],
  [gnosis, `gnosis`],
  [scroll, `scroll`],
  [mantle, `mantle`],
  [arbitrumNova, `arbitrum-nova`],
  [aurora, `aurora`],
  [polygonZkEvm, `polygon-zkevm`],
  [klaytn, `klaytn`],
  [zeroGMainnet, `0g-mainnet`],
  [abstract, `abstract`],
  [apeChain, `apechain`],
  [arcTestnet, `arc-testnet`],
  [berachain, `berachain`],
  [bitTorrent, `bittorrent`],
  [blast, `blast`],
  [bob, `bob`],
  [boba, `boba-eth`],
  [celo, `celo`],
  [coreDao, `core`],
  [cronos, `cronos`],
  [cronoszkEVM, `cronos-zkevm`],
  [harmonyOne, `harmony-0`],
  [hashkey, `hashkey`],
  [hemi, `hemi`],
  [hyperliquid, `hyperliquid`],
  [immutableZkEvm, `immutable-zkevm`],
  [ink, `ink`],
  [katana, `katana`],
  [kava, `kava`],
  [kroma, `kroma`],
  [lisk, `lisk`],
  [manta, `manta-pacific`],
  [megaeth, `megaeth`],
  [merlin, `merlin`],
  [metalL2, `metall2`],
  [metis, `metis`],
  [mezo, `mezo`],
  [moca, `moca`],
  [moonbeam, `moonbeam`],
  [moonriver, `moonriver`],
  [telos, `telos`],
  [tempo, `tempo-mainnet`],
  [thunderCore, `thundercore`],
  [unichain, `unichain`],
  [viction, `viction`],
  [wemix, `wemix`],
  [worldchain, `worldchain`],
  [xLayer, `xlayer`],
  [zeroNetwork, `zero`],
  [zetachain, `zeta-chain`],
  [zircuit, `zircuit-mainnet`],
  [zora, `zora`],
  // Testnets
  [sepolia, `sepolia`],
  [polygonAmoy, `polygon-amoy`],
  [polygonZkEvmCardona, `polygon-zkevm-cardona`],
  [optimismSepolia, `optimism-sepolia`],
  [arbitrumSepolia, `arbitrum-sepolia`],
  [baseSepolia, `base-sepolia`],
  [gnosisChiado, `gnosis-chiado`],
];

applyBrowserUrlPolicy();

/** Chains shipped by modules (`src/chains.ts`), minus any the DRPC list
 *  already covers. They bring their own RPC, so no key is needed. */
const moduleExtraChains: ChainDef[] = (moduleChains as ModuleChainDef[])
  .filter((def): def is ChainDef => !isChainGatewayDef(def))
  .filter((def) => !chainConfig.some(([chain]) => chain.id === def.id))
  .map((def) => ({ ...def, rpcUrl: browserSafeUrl(def.rpcUrl) }));

/** A plain local anvil, for the test wallet (experimental): its accounts are
 *  the test wallet's, and its RPC is on this machine. */
const localAnvilChain: ChainDef = {
  id: 31337,
  key: "localAnvil",
  name: "Local anvil",
  rpcUrl: "http://127.0.0.1:8545",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  testnet: true,
};

/** Chain ids that only experimental modules declare. */
const experimentalChainIds = new Set(
  experimentalModuleChains.map((def) => def.id),
);

/** The experimental flag enables local anvil and experimental module chains. */
export function networks(experimental: boolean) {
  const extraChains = experimental
    ? [...moduleExtraChains, localAnvilChain]
    : moduleExtraChains.filter((def) => !experimentalChainIds.has(def.id));

  const chains = [
    ...chainConfig.map(([chain]) => chain),
    ...extraChains.map(toViemChain),
  ] as [Chain, ...Chain[]];

  /** chainId → RPC URL. Serializable — this is what crosses into the EVML
   *  worker. Without a DRPC key only module-shipped chains have a URL
   *  (viem default transports apply to the rest). */
  const rpcUrls: Record<number, string> = {
    ...Object.fromEntries(extraChains.map((def) => [def.id, def.rpcUrl])),
    ...(DRPC_API_KEY
      ? Object.fromEntries(
          chainConfig.map(([chain, slug]) => [chain.id, drpcUrl(slug)]),
        )
      : {}),
  };

  const transports = chains.reduce(
    (acc, { id }) => {
      acc[id] = rpcUrls[id] ? http(rpcUrls[id]) : http();
      return acc;
    },
    {} as Record<number, Transport>,
  );

  return { chains, rpcUrls, transports };
}

export const { chains, rpcUrls, transports } = networks(
  isExperimentalEnabled(),
);

/** A shared chain ID requires checking the wallet against the declared network. */
export function sharedChain(
  chainId: number,
  experimental: boolean = isExperimentalEnabled(),
): ChainDef | undefined {
  if (!experimental) return undefined;
  return moduleExtraChains.find((def) => def.id === chainId && def.sharedId);
}

/** Public relay URLs only. Operators keep upstream credentials at the relay. */
export function parseBundlers(setting?: string): Record<number, string> {
  if (!setting) return {};
  try {
    const endpoints = JSON.parse(setting);
    if (!endpoints || Array.isArray(endpoints) || typeof endpoints !== "object")
      throw Error();
    for (const [id, value] of Object.entries(endpoints)) {
      if (
        !/^[1-9]\d*$/.test(id) ||
        !Number.isSafeInteger(Number(id)) ||
        typeof value !== "string"
      )
        throw Error();
      const url = new URL(value);
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !(
          url.protocol === "https:" ||
          (url.protocol === "http:" &&
            browserSafeUrl(value) === value &&
            value.startsWith("http://"))
        )
      )
        throw Error();
    }
    return endpoints;
  } catch {
    throw Error("Invalid VITE_BUNDLER_URLS");
  }
}
export const bundlerUrls = parseBundlers(import.meta.env.VITE_BUNDLER_URLS);
