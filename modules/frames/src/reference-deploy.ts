import { type CommandReport, ErrorException, words } from "@evmcrispr/sdk";
import {
  type Erc8286Profile,
  pinAccountReads,
} from "@evmcrispr/sdk/onchain/compiler";
import {
  concatHex,
  encodeFunctionData,
  isAddressEqual,
  keccak256,
  type PublicClient,
  zeroHash,
} from "viem";
import type Frames from ".";
import { DETERMINISTIC_DEPLOYER } from "./addresses";
import {
  frameAccount8286Abi,
  frameAccountFactory8286Abi,
  frameAccountFactory8286Bytecode,
  frameAccountFactory8286DeployedBytecode,
  leanSphincsFrameValidatorBytecode,
  secp256k1FrameValidatorBytecode,
} from "./contracts/artifacts";
import {
  checkedDirect,
  checkProofDeployment,
  checkSigner,
  deployed,
} from "./reference-checks";
import type { referenceInput } from "./reference-input";

type Reference = ReturnType<typeof referenceInput>;
const deployerHash =
  "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989";

function authorized(
  profiles: readonly Erc8286Profile[],
  { profile, validator }: Reference,
) {
  const matches = profiles.filter(
    (p) =>
      p.chainId === profile.chainId &&
      isAddressEqual(p.account, profile.account),
  );
  const pinned = matches[0];
  const key = pinned?.validators[0];
  if (
    matches.length !== 1 ||
    !pinned ||
    pinned.accountCodeHash !== profile.accountCodeHash ||
    pinned.accountId !== profile.accountId ||
    pinned.encoding !== profile.encoding ||
    pinned.route !== profile.route ||
    (pinned.defaultValidator !== undefined &&
      !isAddressEqual(pinned.defaultValidator, validator)) ||
    pinned.validators.length !== 1 ||
    !key ||
    !isAddressEqual(key.address, validator) ||
    key.codeHash !== profile.validators[0]!.codeHash ||
    (key.scheme === undefined ? "secp256k1" : key.scheme) !==
      (profile.validators[0]!.scheme ?? "secp256k1") ||
    key.signer.toLowerCase() !== profile.validators[0]!.signer.toLowerCase() ||
    key.context !== "0x" ||
    (key.validatorData ?? "0x") !== "0x"
  )
    throw new ErrorException(
      "Expected a matching host reference account profile",
    );
}

async function deploymentState(client: PublicClient, ref: Reference) {
  const { factory, account, validator, initData, profile } = ref;
  if (!(await deployed(client, DETERMINISTIC_DEPLOYER, deployerHash)))
    throw new ErrorException(
      `Missing canonical deterministic deployer at ${DETERMINISTIC_DEPLOYER}`,
    );
  const [hasFactory, hasValidator, hasAccount] = await Promise.all([
    deployed(
      client,
      factory,
      keccak256(frameAccountFactory8286DeployedBytecode),
    ),
    checkedDirect(client, validator, "validator"),
    checkedDirect(client, account, "account"),
  ]);
  if (hasAccount) {
    if (!hasFactory || !hasValidator)
      throw new ErrorException(
        "Missing factory or validator code for an existing account",
      );
    const target = { address: account, abi: frameAccount8286Abi };
    const [route, validators, count] = await Promise.all([
      client.readContract({ ...target, functionName: "executionRoute" }),
      client.readContract({ ...target, functionName: "getFrameValidators" }),
      client.readContract({ ...target, functionName: "executorCount" }),
    ]);
    if (
      route !== profile.route ||
      validators.length !== 1 ||
      !isAddressEqual(validators[0]!, validator) ||
      count !== 0n
    )
      throw new ErrorException("Reference account configuration changed");
    await checkSigner(client, account, validator, initData);
  }
  return { factory: hasFactory, validator: hasValidator, account: hasAccount };
}

export async function deployReference(
  module: Frames,
  report: CommandReport,
  ref: Reference,
) {
  const host = module.frameAccounts;
  if (!host)
    throw new ErrorException(
      "ERC-8286 deployment requires a configured frame host",
    );
  const { rpc: hostRpc, profiles } = host;
  authorized(profiles, ref);
  const { account, validator, initData, factory, profile, salt } = ref;
  const { chainId, route } = profile;
  const pin = profile.validators[0]!;
  const signal = module.context.signal;
  const command = await module.getClient();
  const inspect = async (rpc: PublicClient) => {
    await checkProofDeployment(host, rpc, chainId, pin, signal);
    const { client } = await pinAccountReads(rpc, chainId, signal);
    return deploymentState(client, ref);
  };
  // Check the whole deployment on both RPCs before spending, then again
  // after every receipt. Never rely on a boolean code-presence probe.
  async function checkedState() {
    const [a, b] = await Promise.all([inspect(hostRpc), inspect(command)]);
    if (
      a.account !== b.account ||
      a.validator !== b.validator ||
      a.factory !== b.factory
    )
      throw new ErrorException(
        "Deployment state differs between host and script RPCs",
      );
    return a;
  }
  let state = await checkedState();
  const steps = [
    {
      kind: "factory",
      address: factory,
      to: DETERMINISTIC_DEPLOYER,
      data: concatHex([zeroHash, frameAccountFactory8286Bytecode]),
    },
    {
      kind: "validator",
      address: validator,
      to: DETERMINISTIC_DEPLOYER,
      data: concatHex([
        zeroHash,
        pin.scheme === "leanSPHINCS"
          ? leanSphincsFrameValidatorBytecode
          : secp256k1FrameValidatorBytecode,
      ]),
    },
    {
      kind: "account",
      address: account,
      to: factory,
      data: encodeFunctionData({
        abi: frameAccountFactory8286Abi,
        functionName: "createAccount",
        args: [route, validator, initData, salt],
      }),
    },
  ] as const;
  const needed = steps.filter((step) => !state[step.kind]);
  report.note(
    words`ERC-8286 account ${account}, factory ${factory}, validator ${validator}, ${pin.scheme ?? "secp256k1"} signer ${pin.signer}, init data ${initData}, route ${route}, salt ${salt}`,
  );
  if (!needed.length) return;
  const task = report.task(words`Create ERC-8286 account ${account}`).plan(
    needed.map(({ kind, address }) => ({
      title: words`create ${kind} ${address}`,
    })),
  );
  for (const [step, { kind, address, to, data }] of needed.entries()) {
    await task.ask(
      words`create ${kind} ${address}`,
      { to, data, chainId },
      { step },
    );
    const expected = { ...state, [kind]: true };
    state = await checkedState();
    if (steps.some(({ kind }) => expected[kind] !== state[kind]))
      throw new ErrorException("Unexpected deployment state after creation");
  }
  task.done(words`Account ${account}`);
}
