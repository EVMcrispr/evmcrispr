import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Address,
  concatHex,
  encodeFunctionData,
  type Hex,
  keccak256,
  type PrivateKeyAccount,
  type PublicClient,
  zeroHash,
} from "viem";
import { devnet0FrameAccount } from "../../../src";
import { DETERMINISTIC_DEPLOYER as proxy } from "../../../src/addresses";
import {
  frameAccount8286Abi,
  frameAccountFactory8286Abi,
  frameAccountFactory8286Bytecode,
  frameAccountFactory8286DeployedBytecode,
} from "../../../src/contracts/artifacts";
import {
  checkedDirect,
  checkSigner,
  deployed,
} from "../../../src/reference-checks";
import {
  chainId,
  checkNetwork,
  feePerGas,
  funding,
  gasCaps,
  maximumSpend,
  sendOnce,
  tip,
} from "./batch";

const deployerHash =
  "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989";
type Ref = ReturnType<typeof devnet0FrameAccount>;
export const readNetwork = (rpc: PublicClient) =>
  checkNetwork((q) =>
    rpc.request(q.method === "eth_chainId" ? { method: q.method } : q, {
      retryCount: 0,
    }),
  );

async function inspect(rpc: PublicClient, ref: Ref) {
  const {
    account,
    validator,
    factory,
    profile,
    validatorHelper,
    validatorHelperHash,
  } = ref;
  if (!(await deployed(rpc, proxy, deployerHash)))
    throw Error("Missing deployment proxy");
  const [hasFactory, hasValidator, hasHelper, hasAccount] = await Promise.all([
    deployed(rpc, factory, keccak256(frameAccountFactory8286DeployedBytecode)),
    deployed(rpc, validator, profile.validators[0].codeHash),
    deployed(rpc, validatorHelper, validatorHelperHash),
    checkedDirect(rpc, account, "account"),
  ]);
  if (
    hasValidator !== hasHelper ||
    (hasAccount && (!hasFactory || !hasValidator))
  )
    throw Error("Inconsistent deployment");
  if (hasAccount) {
    const target = { address: account, abi: frameAccount8286Abi };
    const [validators, count, route] = await Promise.all([
      rpc.readContract({ ...target, functionName: "getFrameValidators" }),
      rpc.readContract({ ...target, functionName: "executorCount" }),
      rpc.readContract({ ...target, functionName: "executionRoute" }),
    ]);
    if (
      validators.length !== 1 ||
      validators[0] !== validator ||
      count !== 0n ||
      route !== 0
    )
      throw Error("Unexpected Devnet 0 modules or route");
    await checkSigner(rpc, account, validator, ref.initData);
  }
  return { factory: hasFactory, validator: hasValidator, account: hasAccount };
}

export async function assertReady(
  rpc: PublicClient,
  ref: Ref,
  recipient: Address,
  beforeFunding = false,
) {
  await readNetwork(rpc);
  const state = await inspect(rpc, ref);
  const [balance, nonce, pending, code] = await Promise.all([
    rpc.getBalance({ address: ref.account }),
    rpc.getTransactionCount({ address: ref.account }),
    rpc.getTransactionCount({ address: ref.account, blockTag: "pending" }),
    rpc.getCode({ address: recipient }),
  ]);
  if (
    !state.account ||
    (beforeFunding ? balance !== 0n : balance < funding) ||
    // The constructor deployed the account opcode helper at nonce 1.
    nonce !== 2 ||
    pending !== nonce ||
    code
  )
    throw Error(
      `Balance ${balance}, nonce ${nonce}, pending ${pending}, recipient code ${Boolean(code)}`,
    );
}

// Recover setup receipts by saved ID. A pending transaction never authorizes
// another signature or another broadcast of that step.
export async function ensureDeployment(
  rpc: PublicClient,
  dir: string,
  payer: PrivateKeyAccount,
  publicKey: Hex,
) {
  const ref = devnet0FrameAccount({ publicKey });
  const { account, validator, factory, validatorBytecode, initData } = ref;
  await readNetwork(rpc);
  let state = await inspect(rpc, ref);
  const steps = [
    {
      kind: "factory",
      to: proxy,
      data: concatHex([zeroHash, frameAccountFactory8286Bytecode]),
    },
    {
      kind: "validator",
      to: proxy,
      data: concatHex([zeroHash, validatorBytecode]),
    },
    {
      kind: "account",
      to: factory,
      data: encodeFunctionData({
        abi: frameAccountFactory8286Abi,
        functionName: "createAccount",
        args: [0, validator, initData, 0n],
      }),
    },
    { kind: "funding", to: account, data: "0x" },
  ] as const;
  let nonce = 0;
  const cap = maximumSpend();
  for (const { kind, to, data } of steps) {
    const path = join(dir, `${kind}.hash`);
    let hash: Hex;
    if (existsSync(path)) {
      const saved = readFileSync(path, "utf8");
      if (!/^0x[0-9a-f]{64}$/.test(saved)) throw Error("Invalid setup journal");
      hash = saved as Hex;
    } else {
      if (kind !== "funding" && state[kind]) continue;
      if (kind === "funding" && !state.account) throw Error("Missing account");
      const value = kind === "funding" ? funding : 0n;
      const address = payer.address;
      const [balance, count, pending, code] = await Promise.all([
        rpc.getBalance({ address }),
        rpc.getTransactionCount({ address }),
        rpc.getTransactionCount({ address, blockTag: "pending" }),
        rpc.getCode({ address }),
      ]);
      if (code || count !== nonce || pending !== nonce)
        throw Error(
          "Expected a disposable funding EOA with no pending transfers",
        );
      if (balance < (nonce === 0 ? cap : gasCaps[kind] * feePerGas + value))
        throw Error("Waiting for Devnet 0 faucet funds");
      const tx = {
        to,
        data,
        value,
        nonce,
        chainId,
        maxFeePerGas: feePerGas,
        maxPriorityFeePerGas: tip,
        type: "eip1559" as const,
      };
      const estimate = await rpc.estimateGas({ ...tx, account: address });
      const gas = (estimate * 115n) / 100n + 5000n;
      if (gas > gasCaps[kind]) throw Error("Deployment estimate exceeds cap");
      if (kind === "funding") await assertReady(rpc, ref, address, true);
      else await readNetwork(rpc);
      const raw = await payer.signTransaction({ ...tx, gas });
      hash = keccak256(raw);
      await sendOnce(dir, kind, hash, () =>
        rpc.request(
          { method: "eth_sendRawTransaction", params: [raw] },
          { retryCount: 0 },
        ),
      );
    }
    const receipt = await rpc.waitForTransactionReceipt({
      hash,
      timeout: 120000,
    });
    if (
      receipt.transactionHash !== hash ||
      receipt.status !== "success" ||
      receipt.from.toLowerCase() !== payer.address.toLowerCase() ||
      receipt.to?.toLowerCase() !== to.toLowerCase()
    )
      throw Error("Unexpected setup receipt");
    nonce++;
    await readNetwork(rpc);
    state = await inspect(rpc, ref);
    if (kind !== "funding" && !state[kind])
      throw Error("Deployment missing after receipt");
  }
  await assertReady(rpc, ref, payer.address);
}
