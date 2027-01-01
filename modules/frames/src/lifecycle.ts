import {
  COMPOSABLE_EXECUTOR_ABI,
  COMPOSABLE_EXECUTOR_ADDRESS,
  FETCHER_TYPE,
  PARAM_TYPE,
} from "@evmcrispr/sdk/onchain";
import {
  ERC7579_BATCH_MODE,
  ERC7579_SINGLE_MODE,
  type Erc8286Profile,
  type Erc8286Selection,
} from "@evmcrispr/sdk/onchain/compiler";
import {
  type Address,
  decodeAbiParameters,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  type Hex,
  isAddressEqual,
  type PublicClient,
  parseAbiParameters,
  sliceHex,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { referenceAccountHash } from "./addresses";
import { frameAccount8286Abi as abi } from "./contracts/artifacts";
import type { FrameAccountReads, ProofIntent } from "./frame-action";
import {
  checkedDirect,
  checkProofDeployment,
  checkSigner,
  referenceScheme,
} from "./reference-checks";
import { decodeValidatorChange, moduleSelectors } from "./validator-change";

const execute = toFunctionSelector("execute(bytes32,bytes)");
const callback = toFunctionSelector("executeFromExecutor(bytes32,bytes)");
const composable = COMPOSABLE_EXECUTOR_ABI.map((fn) => toFunctionSelector(fn));
const batchCalls = parseAbiParameters(
  "(address target,uint256 value,bytes callData)[]",
);
const managementSelectors = new Set([
  ...moduleSelectors,
  execute,
  callback,
  ...composable,
]);

// Inspect actual calls, including a raw send without any attached smart plan.
// A runtime target or the ERC-7579 zero alias could resolve to the account.
// Reject nested management selectors on those paths, preserving ordinary calls.
function checkNested(account: Address, to: Address, data: Hex) {
  const selector = data.slice(0, 10).toLowerCase() as Hex;
  const self = isAddressEqual(to, account);
  if (self && (selector === execute || selector === callback)) {
    const decoded = decodeFunctionData({ abi, data });
    if (
      decoded.functionName !== "execute" &&
      decoded.functionName !== "executeFromExecutor"
    )
      throw Error("Invalid execution selector");
    const [mode, payload] = decoded.args;
    if (
      encodeFunctionData({
        abi,
        functionName: decoded.functionName,
        args: decoded.args,
      }) !== data.toLowerCase()
    )
      throw Error("Noncanonical execution wrapper");
    const check = (target: Address, callData: Hex) => {
      if (!managementSelectors.has(callData.slice(0, 10).toLowerCase() as Hex))
        return;
      if (
        isAddressEqual(target, account) ||
        target === zeroAddress ||
        isAddressEqual(target, COMPOSABLE_EXECUTOR_ADDRESS)
      )
        throw Error(
          "Nested account or executor calls require standalone review",
        );
    };
    if (mode === ERC7579_SINGLE_MODE) {
      // Packed address, uint256 value, then raw calldata.
      const offset = 2 + (20 + 32) * 2;
      if (payload.length < offset)
        throw Error("Truncated single execution wrapper");
      return check(sliceHex(payload, 0, 20), `0x${payload.slice(offset)}`);
    }
    if (mode !== ERC7579_BATCH_MODE)
      throw Error("Unsupported nested execution mode");
    const [calls] = decodeAbiParameters(batchCalls, payload);
    if (encodeAbiParameters(batchCalls, [calls]) !== payload)
      throw Error("Noncanonical execution batch");
    for (const call of calls) check(call.target, call.callData);
  }
  if (
    isAddressEqual(to, COMPOSABLE_EXECUTOR_ADDRESS) &&
    composable.includes(selector)
  ) {
    const decoded = decodeFunctionData({ abi: COMPOSABLE_EXECUTOR_ABI, data });
    if (
      encodeFunctionData({ abi: COMPOSABLE_EXECUTOR_ABI, ...decoded }) !==
      data.toLowerCase()
    )
      throw Error("Noncanonical smart execution wrapper");
    for (const { functionSig, inputParams } of decoded.args[0]) {
      if (!managementSelectors.has(functionSig.toLowerCase() as Hex)) continue;
      const targets = inputParams.filter(
        (p) => p.paramType === PARAM_TYPE.Target,
      );
      const target = targets[0];
      if (
        targets.length !== 1 ||
        !target ||
        target.fetcherType !== FETCHER_TYPE.RawBytes ||
        !/^0x0{24}[0-9a-f]{40}$/i.test(target.paramData) ||
        [account, zeroAddress, COMPOSABLE_EXECUTOR_ADDRESS].some(
          (addr) => BigInt(addr) === BigInt(target.paramData),
        )
      )
        throw Error("Nested smart account changes require standalone review");
    }
  }
}

export async function checkLifecycle(
  host: FrameAccountReads,
  profile: Erc8286Profile,
  s: Erc8286Selection,
  client: PublicClient | undefined,
  intent: ProofIntent,
  signal?: AbortSignal,
) {
  const { account } = s;
  const reference = s.accountCodeHash === referenceAccountHash(account);
  for (const frame of intent.body) {
    const target = frame.target ?? account;
    if (reference) checkNested(account, target, frame.data);
    if (!isAddressEqual(target, account)) continue;
    const change = decodeValidatorChange(frame.data);
    if (!change) continue;
    if (
      !reference ||
      !client ||
      !referenceScheme(s.validator) ||
      s.context !== "0x"
    )
      throw Error(
        "Validator changes require a reference account and authorizing validator",
      );
    if (
      intent.body.length !== 1 ||
      intent.plans.length ||
      frame.atomic ||
      frame.mode !== "sender" ||
      frame.value !== 0n
    )
      throw Error("Validator changes require one standalone SENDER call");
    const { validator } = change;
    const pins = profile.validators.filter((v) =>
      isAddressEqual(v.address, validator),
    );
    const pin = pins[0];
    const scheme = referenceScheme(validator);
    if (!scheme || pins.length !== 1 || !pin || pin.context !== "0x")
      throw Error("Expected one pinned reference validator");
    const install = change.kind === "install";
    if (!install && !intent.validator)
      throw Error("Choose an explicit surviving --validator");
    if (!install && isAddressEqual(validator, s.validator))
      throw Error("Removal requires a distinct surviving authorizer");
    const config =
      pin.scheme === "leanSPHINCS"
        ? pin.signer
        : encodeAbiParameters([{ type: "address" }], [pin.signer]);
    if (install && change.initData.toLowerCase() !== config.toLowerCase())
      throw Error("Validator configuration differs from the pinned signer");
    if (install)
      await checkProofDeployment(host, host.rpc, s.chainId, pin, signal);
    if (!(await checkedDirect(client, validator, "validator")))
      throw Error("Missing validator code");
    const installed = (address: Address) =>
      client.readContract({
        address: account,
        abi,
        functionName: "isModuleInstalled",
        args: [11n, address, "0x"],
      });
    const [active, present] = await Promise.all([
      installed(s.validator),
      installed(validator),
    ]);
    if (!active) throw Error("Authorizing validator is not installed");
    if (present === install)
      throw Error(
        install ? "Validator already installed" : "Validator is not installed",
      );
    await checkSigner(client, account, validator, install ? "0x" : config);
    return {
      kind: change.kind,
      validator,
      scheme,
      signer: pin.signer,
    } as const;
  }
  return undefined;
}
