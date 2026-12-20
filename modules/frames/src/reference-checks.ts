import { ErrorException } from "@evmcrispr/sdk";
import {
  type Erc8286Selection,
  pinAccountReads,
} from "@evmcrispr/sdk/onchain/compiler";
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
  referenceAccountHash,
  referenceValidatorHash,
  secp256k1FrameValidatorAddress,
} from "./addresses";
import {
  frameAccount8286Abi,
  frameAccount8286HelperRuntime,
  secp256k1FrameValidatorHelperRuntime,
} from "./contracts/artifacts";
import type { FrameSpec } from "./frame-action";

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
  const hash = validator
    ? referenceValidatorHash
    : referenceAccountHash(address);
  const helper = getContractAddress({ from: address, nonce: 1n });
  const helperHash = keccak256(
    validator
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
  initData: Hex,
) {
  const config = await client.readContract({
    address: account,
    abi: frameAccount8286Abi,
    functionName: "validatorConfig",
    args: [secp256k1FrameValidatorAddress],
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
) {
  if (s.accountCodeHash !== referenceAccountHash(s.account)) return;
  if (
    s.route === 1 &&
    body.some(
      (frame) => frame.mode === "sender" && frame.target === zeroAddress,
    )
  )
    throw new ErrorException(
      "On contract dispatch, the reference account treats SENDER calls to the zero address as self-calls. Use the account address explicitly.",
    );
  const { client } = await pinAccountReads(rpc, s.chainId, signal);
  if (!(await checkedDirect(client, s.account, "account")))
    throw new ErrorException("Missing reference account code");
  if (!isAddressEqual(s.validator, secp256k1FrameValidatorAddress)) return;
  if (!(await checkedDirect(client, s.validator, "validator")))
    throw new ErrorException("Missing reference validator code");
  await checkSigner(
    client,
    s.account,
    encodeAbiParameters([{ type: "address" }], [s.signer]),
  );
}
