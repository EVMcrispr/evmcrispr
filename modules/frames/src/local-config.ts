import type { Erc8286Profile } from "@evmcrispr/sdk/onchain/compiler";
import {
  type ProofFrameDeployment,
  pinProofFrameDeployment,
} from "@evmcrispr/viem-frames";
import {
  createPublicClient,
  type Hex,
  http,
  isAddress,
  zeroAddress,
} from "viem";
import {
  referenceAccountHash,
  referenceFrameAccount,
  referenceLeanSphincsAccount,
} from "./addresses";
import type { FrameAccountReads } from "./frame-action";
import { verifierFor } from "./reference-checks";

export interface LocalFrameConfig {
  rpcUrl: string;
  deployment: ProofFrameDeployment;
  profiles: readonly Erc8286Profile[];
  /** Public leanSPHINCS key or secp256k1 address. */
  publicKey: Hex;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid local Frames configuration");
}

// Rebuild every pin from public fields. The fork simulator only supports
// direct reference runtimes with their canonical validator and helper.
export function snapshotLocalConfig(input: LocalFrameConfig): LocalFrameConfig {
  try {
    const { rpcUrl, publicKey, profiles, deployment: d } = input;
    check(
      typeof rpcUrl === "string" &&
        /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?\/?$/.test(
          rpcUrl,
        ),
    );
    const url = new URL(rpcUrl);
    check(
      url.port !== "0" &&
        Array.isArray(profiles) &&
        profiles.length &&
        typeof publicKey === "string",
    );
    const chainId = 31337;
    const pq = publicKey.length === 74;
    const reference = pq
      ? referenceLeanSphincsAccount({ chainId, publicKey })
      : referenceFrameAccount({ chainId, signer: publicKey });
    const pin = reference.profile.validators[0]!;
    const accounts = new Set<string>();
    const pins = Array.from(profiles, (p: Erc8286Profile) => {
      const {
        account,
        route,
        encoding,
        accountCodeHash,
        accountId,
        defaultValidator,
        validators,
      } = p;
      check(
        p.chainId === chainId &&
          typeof account === "string" &&
          isAddress(account) &&
          account !== zeroAddress &&
          !accounts.has(account.toLowerCase()) &&
          accountCodeHash === referenceAccountHash(account) &&
          accountId === reference.profile.accountId &&
          encoding === "abi" &&
          (route === 0 || route === 1) &&
          (defaultValidator === undefined || defaultValidator === pin.address),
      );
      accounts.add(account.toLowerCase());
      check(Array.isArray(validators) && validators.length === 1);
      const v = validators[0]!;
      check(
        v.address === pin.address &&
          v.codeHash === pin.codeHash &&
          v.context === "0x" &&
          (v.validatorData ?? "0x") === "0x" &&
          (v.scheme ?? "secp256k1") === (pin.scheme ?? "secp256k1") &&
          typeof v.signer === "string" &&
          v.signer.toLowerCase() === publicKey.toLowerCase(),
      );
      return {
        chainId,
        account,
        accountId,
        route,
        encoding,
        accountCodeHash,
        validators: [{ ...pin }],
        defaultValidator,
      };
    });
    const {
      profileId,
      specCommit,
      chainId: id,
      genesisHash,
      fixtureRelease,
      fork,
      verifiers,
      rpcMethods,
    } = d;
    check(
      Array.isArray(rpcMethods) &&
        Array.from(rpcMethods).every(
          (m) => typeof m === "string" && /^eth_\w+$/.test(m),
        ) &&
        Array.isArray(verifiers),
    );
    const deployment = pinProofFrameDeployment(
      {
        profileId,
        specCommit,
        chainId: id,
        genesisHash,
        fixtureRelease,
        fork: { name: fork.name, timestamp: fork.timestamp },
        verifiers: Array.from(verifiers),
        rpcMethods: Array.from(rpcMethods),
      },
      31337n,
      [verifierFor(pin.scheme)],
    );
    return { rpcUrl: url.origin, publicKey, profiles: pins, deployment };
  } catch {
    throw Error("Invalid local Frames configuration");
  }
}

export function localReads({
  rpcUrl,
  profiles,
  deployment,
  publicKey,
}: LocalFrameConfig): FrameAccountReads {
  return {
    profiles,
    deployment,
    leanSphincsPublicKey: () => publicKey,
    rpc: createPublicClient({
      cacheTime: 0,
      ccipRead: false,
      transport: http(rpcUrl, {
        retryCount: 0,
        fetchOptions: {
          redirect: "error",
          credentials: "omit",
          cache: "no-store",
        },
      }),
    }),
  };
}
