import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import { jointDevnet0 } from "@evmcrispr/viem-frames";
import { type Address, custom, type Hex } from "viem";
import { devnet0AccountReview, devnet0FrameAccount } from "../../../src";

export { verifyDevnet0Network as checkNetwork } from "@evmcrispr/viem-frames";

export const chainId = Number(jointDevnet0.chainId);
export const feePerGas = 2100000000n;
export const tip = 1000000000n;
export const maxFeeWei = 3000000000000000n;
export const funding = maxFeeWei + 19n;
export const gasCaps = {
  factory: 40000000n,
  validator: 10000000n,
  account: 35000000n,
  funding: 300000n,
} as const;

// Reserve every setup gas limit plus the entire transfer to the frame account.
export function maximumSpend() {
  const cap =
    Object.values(gasCaps).reduce((a, b) => a + b, 0n) * feePerGas + funding;
  if (cap > 250000000000000000n) throw Error("Devnet 0 spend cap exceeded");
  return cap;
}

export async function reviewBatch(publicKey: Hex, recipient: Address) {
  const options = { publicKey };
  const interpreter = new Interpreter(createEvml().registry, {
    chainId,
    account: devnet0FrameAccount(options).account,
    transports: {
      [chainId]: custom({
        request: async () => {
          throw Error("Offline interpretation only");
        },
      }),
    },
  });
  const actions = await interpreter.interpret(`batch (
 send ${recipient} --value 7
 send ${recipient} --value 12
)`);
  return devnet0AccountReview(options, {
    nonce: 2n,
    fees: { maxFeeWei, maxPriorityFeePerGasWei: tip },
    verifyGas: 78000n,
    gas: 30000n,
    stateGas: 0n,
    actions,
  });
}

// A crash between dispatch and acknowledgement must never trigger a second send.
export async function sendOnce(
  dir: string,
  step: keyof typeof gasCaps | "frames",
  hash: Hex,
  dispatch: () => Promise<Hex>,
) {
  writeFileSync(join(dir, `${step}.hash`), hash, {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
  let ack: Hex;
  try {
    ack = await dispatch();
  } catch {
    throw Error(
      `${step} acceptance uncertain. Check ${hash} before taking any action.`,
    );
  }
  if (ack.toLowerCase() !== hash)
    throw Error(`${step} transaction ID mismatch`);
}
