import { expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import { padHex, zeroHash } from "viem";
import Frames, * as frames from "../../src";

const signer = "0x1111111111111111111111111111111111111111";
const config = padHex(signer);
async function run(source: string) {
  const output: string[] = [];
  const evm = new Interpreter(createEvml().use(Frames).registry, {
    chainId: 31337,
    onOutput: (s) => output.push(s),
  });
  expect(await evm.interpret(`load frames\n${source}`)).toEqual([]);
  return output;
}

it("predicts distinct direct accounts offline for each key, salt and route", async () => {
  const validator = frames.secp256k1FrameValidatorAddress;
  const output =
    await run(`print @frames:reference-account(${validator} ${config})
print @frames:reference-account(${validator} ${config} 0 1)
print @frames:reference-account(${validator} ${config} 1)
print @frames:reference-account(${validator} ${padHex("0xff")})`);
  expect(new Set(output).size).toBe(4);
  expect(output[0]).toBe(
    frames.referenceFrameAccount({ chainId: 31337, signer }).account,
  );
});

it("rejects foreign validators, malformed ABI signer data, invalid routes and salts", async () => {
  const validator = frames.secp256k1FrameValidatorAddress;
  for (const [args, reason] of [
    [`${signer} ${config}`, /validator/i],
    [`${validator} ${zeroHash}`, /signer/i],
    [`${validator} ${config}00`, /signer/i],
    [`${validator} 0xff${config.slice(4)}`, /signer/i],
    [`${validator} ${config} 1 1.1`, /route/i],
    [`${validator} ${config} 1 2`, /route/i],
    [`${validator} ${config} ${2n ** 256n}`, /salt/i],
  ] as const)
    await expect(
      run(`print @frames:reference-account(${args})`),
    ).rejects.toThrow(reason);
});

it("never falls through to owner deployment or enables reference deployment without a host", async () => {
  const validator = frames.secp256k1FrameValidatorAddress;
  const both = `--validator ${validator} --init-data ${config}`;
  for (const [opts, reason] of [
    [both, /configured frame host/],
    [`${both} --route 0 --route 1`, /duplicate|repeated/i],
    [`${both} --owner ${signer}`, /owner/],
    [`--validator ${validator}`, /init-data/],
    [`--init-data ${config}`, /validator/],
    ["--route 0", /validator/],
  ] as const)
    await expect(run(`frames:new-account $account ${opts}`)).rejects.toThrow(
      reason,
    );
});

it("derives reference leanSPHINCS accounts from the raw key and refuses secp256k1 init data", async () => {
  const publicKey = padHex("0x1234", { size: 36 });
  expect(frames.referenceLeanSphincsAccount).toBeFunction();
  const pq = frames.referenceLeanSphincsAccount({
    chainId: 31337,
    publicKey,
    route: 1,
    salt: 3n,
  });
  expect(pq.initData).toBe(publicKey);
  expect(pq.profile.validators).toMatchObject([
    {
      address: frames.leanSphincsFrameValidatorAddress,
      scheme: "leanSPHINCS",
      signer: publicKey,
    },
  ]);
  const predict = (data: string) =>
    run(`print @frames:reference-account(${pq.validator} ${data} 3 1)`);
  expect(await predict(publicKey)).toEqual([pq.account]);
  for (const data of [config, padHex("0x00", { size: 36 }), `${publicKey}00`])
    await expect(predict(data)).rejects.toThrow(/key/);
});
