import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import {
  type Address,
  bytesToHex,
  encodeAbiParameters,
  encodeFunctionData,
  getContractAddress,
  type Hex,
  hexToBytes,
  maxUint256,
  padHex,
  parseAbiParameters,
  size,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import {
  thresholdFrameValidatorAbi as abi,
  thresholdFrameValidatorBytecode as creation,
  thresholdFrameValidatorHelperRuntime as helper,
  thresholdFrameValidatorDeployedBytecode as runtime,
} from "../../src/contracts/artifacts";

// Use sim's existing VM in memory. onInstall needs neither draft opcodes nor RPC.
const fromSim = createRequire(
  new URL("../../../sim/package.json", import.meta.url),
);
const { createVM } = fromSim("@ethereumjs/vm");
const { createAddressFromString } = fromSim("@ethereumjs/util");
const signer = padHex("0x01", { size: 20 });
const target = padHex("0x02", { size: 20 });
const pq = padHex("0x03", { size: 36 });
function config(
  threshold = 2,
  keys: Hex[] = [signer, pq],
  targets: Address[] = [target],
  maxSpend = 19n,
  maxFee = 1000000n,
  sponsoredSender = zeroAddress as Address,
) {
  return encodeAbiParameters(
    parseAbiParameters("uint8, bytes[], address[], uint256, uint256, address"),
    [threshold, keys, targets, maxSpend, maxFee, sponsoredSender],
  );
}

test("constructor deploys the committed frame reader at child nonce one", async () => {
  const { evm, stateManager } = await createVM();
  const result = await evm.runCall({
    data: hexToBytes(creation),
    gasLimit: 8000000n,
  });
  expect(result.execResult.exceptionError).toBeUndefined();
  const child = getContractAddress({
    from: result.createdAddress.toString(),
    nonce: 1n,
  });
  expect(
    bytesToHex(await stateManager.getCode(createAddressFromString(child))),
  ).toBe(helper);
});

test("onInstall accepts bounded threshold policies and rejects ambiguous or unsafe encodings", async () => {
  const { evm } = await createVM();
  async function install(data: Hex) {
    const result = await evm.runCode({
      code: hexToBytes(runtime),
      data: hexToBytes(
        encodeFunctionData({ abi, functionName: "onInstall", args: [data] }),
      ),
      gasLimit: 2000000n,
    });
    return result.exceptionError?.error;
  }
  expect(await install(config())).toBeUndefined();
  expect(
    await install(config(1, [pq], [target], 1n, 1n, signer)),
  ).toBeUndefined();
  const largest = config(
    8,
    Array.from({ length: 8 }, (_, i) => toHex(i + 1, { size: 36 })),
    Array.from({ length: 16 }, (_, i) => toHex(i + 1, { size: 20 })),
  );
  expect(size(largest)).toBe(1792);
  expect(await install(largest)).toBeUndefined();
  for (const bad of [
    config(0),
    config(3),
    config(1, []),
    config(1, [zeroAddress]),
    config(1, [padHex("0x00", { size: 36 })]),
    config(1, [padHex(signer)]),
    config(1, [signer, signer]),
    config(1, [pq, pq]),
    config(
      1,
      Array.from({ length: 9 }, (_, i) => padHex(`0x0${i + 1}`, { size: 20 })),
    ),
    config(1, [pq], []),
    config(1, [pq], [zeroAddress]),
    config(1, [pq], [target, target]),
    config(
      1,
      [pq],
      Array.from({ length: 17 }, (_, i) =>
        padHex(`0x${(i + 1).toString(16).padStart(2, "0")}`, { size: 20 }),
      ),
    ),
    config(1, [pq], [target], 0n),
    config(1, [pq], [target], maxUint256),
    config(1, [pq], [target], 1n, 0n),
    config(1, [pq], [target], 1n, maxUint256),
    config(1, [pq], [target], 1n, 1n, target),
    `${config()}${zeroHash.slice(2)}`,
  ] as const)
    expect(await install(bad)).toBe("revert");
});
