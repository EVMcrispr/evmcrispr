import { ErrorException } from "@evmcrispr/sdk";
import {
  type Erc8286Profile,
  type Erc8286Selection,
  pinAccountReads,
} from "@evmcrispr/sdk/onchain/compiler";
import {
  leanSphincs,
  proofFrameCandidate,
  verifyProofFrameDeployment,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  encodeAbiParameters,
  getContractAddress,
  type Hex,
  isAddressEqual,
  keccak256,
  type PublicClient,
  zeroAddress,
} from "viem";
import {
  leanSphincsFrameValidatorAddress,
  leanSphincsValidatorHash,
  referenceAccountHash,
  referenceValidatorHash,
  secp256k1FrameValidatorAddress,
} from "./addresses";
import {
  frameAccount8286Abi,
  frameAccount8286HelperRuntime,
  leanSphincsFrameValidatorHelperRuntime,
  secp256k1FrameValidatorHelperRuntime,
} from "./contracts/artifacts";
import type { FrameAccountReads, FrameSpec } from "./frame-action";

export function referenceScheme(address: Address) {
  if (isAddressEqual(address, leanSphincsFrameValidatorAddress))
    return "leanSPHINCS";
  if (isAddressEqual(address, secp256k1FrameValidatorAddress))
    return "secp256k1";
  return undefined;
}

export function checkReferencePins(profile: Erc8286Profile) {
  for (const pin of profile.validators) {
    const scheme = referenceScheme(pin.address);
    if (!scheme) {
      if (pin.scheme === "leanSPHINCS")
        throw new ErrorException(
          "Expected the reference validator for leanSPHINCS",
        );
      continue;
    }
    if (
      (pin.scheme ?? "secp256k1") !== scheme ||
      pin.codeHash !==
        (scheme === "leanSPHINCS"
          ? leanSphincsValidatorHash
          : referenceValidatorHash) ||
      (pin.validatorData ?? "0x") !== "0x"
    )
      throw new ErrorException("Invalid reference validator profile or scheme");
  }
}

export function verifierFor(scheme: Erc8286Selection["scheme"]) {
  return scheme === "leanSPHINCS"
    ? leanSphincs.verifier
    : proofFrameCandidate.provisionalVerifiers.secp256k1;
}

export async function checkProofDeployment(
  host: FrameAccountReads,
  rpc: PublicClient,
  chainId: number,
  { scheme, signer }: Pick<Erc8286Selection, "scheme" | "signer">,
  signal?: AbortSignal,
) {
  await verifyProofFrameDeployment(
    host.deployment,
    BigInt(chainId),
    (q) =>
      rpc.request(q.method === "eth_chainId" ? { method: q.method } : q, {
        retryCount: 0,
        signal,
      }),
    verifierFor(scheme),
  );
  if (scheme === "leanSPHINCS") {
    try {
      if (host.leanSphincsPublicKey?.().toLowerCase() === signer.toLowerCase())
        return;
    } catch {
      // The signer implementation may include private details in its errors.
    }
    throw new ErrorException(
      "Expected a matching leanSPHINCS host signer key and verifier",
    );
  }
}

/** Only empty code is deployable. Any existing runtime must match the build. */
export async function deployed(
  client: PublicClient,
  address: Address,
  hash: Hex,
) {
  const code = await client.getCode({ address });
  if (!code || code === "0x") return false;
  if (keccak256(code) !== hash)
    throw new ErrorException(`Unexpected runtime code at ${address}`);
  return true;
}

export async function checkedDirect(
  client: PublicClient,
  address: Address,
  kind: "account" | "validator",
) {
  const validator = kind === "validator";
  const pq = validator && referenceScheme(address) === "leanSPHINCS";
  const hash = pq
    ? leanSphincsValidatorHash
    : validator
      ? referenceValidatorHash
      : referenceAccountHash(address);
  const helper = getContractAddress({ from: address, nonce: 1n });
  const helperHash = keccak256(
    pq
      ? leanSphincsFrameValidatorHelperRuntime
      : validator
        ? secp256k1FrameValidatorHelperRuntime
        : frameAccount8286HelperRuntime,
  );
  const [exists, hasHelper] = await Promise.all([
    deployed(client, address, hash),
    deployed(client, helper, helperHash),
  ]);
  if (exists !== hasHelper)
    throw new ErrorException(`Inconsistent ${kind} helper code at ${helper}`);
  return exists;
}

export async function checkSigner(
  client: PublicClient,
  account: Address,
  validator: Address,
  initData: Hex,
) {
  const config = await client.readContract({
    address: account,
    abi: frameAccount8286Abi,
    functionName: "validatorConfig",
    args: [validator],
  });
  if (config.toLowerCase() !== initData.toLowerCase())
    throw new ErrorException(
      "Reference validator signer configuration changed",
    );
}

/** The host may also pin third-party accounts. Only the reference build
 * exposes this exact helper layout and signer configuration. */
export async function checkReferenceSelection(
  rpc: PublicClient,
  s: Erc8286Selection,
  body: readonly FrameSpec[],
  signal?: AbortSignal,
): Promise<PublicClient | undefined> {
  const reference = s.accountCodeHash === referenceAccountHash(s.account);
  const knownValidator = referenceScheme(s.validator);
  if (!reference && !knownValidator) return;
  if (reference && s.encoding !== "abi")
    throw new ErrorException("Invalid reference account encoding");
  if (
    reference &&
    s.route === 1 &&
    body.some(
      (frame) => frame.mode === "sender" && frame.target === zeroAddress,
    )
  )
    throw new ErrorException(
      "On contract dispatch, the reference account treats SENDER calls to the zero address as self-calls. Use the account address explicitly.",
    );
  const { client } = await pinAccountReads(rpc, s.chainId, signal);
  if (reference && !(await checkedDirect(client, s.account, "account")))
    throw new ErrorException("Missing reference account code");
  if (!knownValidator) return;
  if (!(await checkedDirect(client, s.validator, "validator")))
    throw new ErrorException("Missing reference validator code");
  await checkSigner(
    client,
    s.account,
    s.validator,
    s.scheme === "leanSPHINCS"
      ? s.signer
      : encodeAbiParameters([{ type: "address" }], [s.signer]),
  );
  return client;
}
