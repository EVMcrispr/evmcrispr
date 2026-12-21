import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  concatHex,
  encodeAbiParameters,
  padHex,
  parseAbiParameters,
  toFunctionSelector,
  zeroAddress,
  zeroHash,
} from "viem";
import { validate } from "../../scripts/session/review";
import { openStore } from "../../scripts/session/store";
import { walletRequest } from "../../scripts/session/wallet";
import { loadFixture } from "../session/samples";

const address = padHex("0x1234", { size: 20 });
const receiver = padHex("0xbeef", { size: 20 });
const txHash = padHex("0x12");
const info = {
  profile: "kernel",
  account: address,
  owners: [receiver],
  threshold: 1,
  genesisHash: zeroHash,
  sessionId: txHash,
  revision: 0,
  nonce: "1",
  balance: "1000000000000000000",
};
const intent = {
  sessionId: txHash,
  account: address,
  maxFeeWei: "10000000000000000",
  calls: [{ to: receiver, value: "7" }],
};
it("rejects unreviewable intents without signing", () => {
  expect(validate(info, intent)).toEqual([receiver]);
  for (const change of [
    { sessionId: zeroHash },
    { calls: [] },
    { calls: Array(9).fill(intent.calls[0]) },
    { calls: [{ to: address, value: "7" }] },
    { calls: [{ to: zeroAddress, value: "7" }] },
    { calls: [{ to: receiver, value: "0" }] },
    { maxFeeWei: "10000000000000001" },
    { maxFeeWei: "123e4" },
    { quote: "0x" },
    { validator: receiver },
    { signers: [address] },
  ]) {
    expect(() => validate(info, { ...intent, ...change })).toThrow();
  }
  expect(() =>
    validate({ ...info, balance: intent.maxFeeWei }, intent),
  ).toThrow();
});
it("requires the selected Safe authority", () => {
  const safe = {
    ...info,
    profile: "protected",
    owners: [receiver, address, zeroAddress],
    threshold: 2,
    validator: address,
    validatorSigner: receiver,
  };
  expect(() => validate(safe, intent)).toThrow();
  expect(() =>
    validate(safe, { ...intent, signers: [receiver, receiver] }),
  ).toThrow();
  expect(validate(safe, { ...intent, signers: [receiver, address] })).toEqual([
    receiver,
    address,
  ]);
  expect(validate(safe, { ...intent, validator: address })).toEqual([receiver]);
  expect(() =>
    validate(safe, {
      ...intent,
      validator: address,
      signers: [address, receiver],
    }),
  ).toThrow();
});
it("persists one receipt per revision and refuses stale writers and mismatched restarts", () => {
  const dir = mkdtempSync(join(tmpdir(), "frames-db-"));
  const file = join(dir, "session.sqlite");
  const alloc = { [address]: { balance: "0x12" } };
  const init = () => openStore(file, zeroHash, alloc);
  const db = init();
  try {
    expect(() => init()).toThrow();
    const context = {
      format: "native-local" as const,
      sessionId: db.state.id,
      genesisHash: zeroHash,
      payer: address,
      chainId: 31337 as const,
      revision: 0,
      txHash,
    };
    const receipt = {
      context,
      status: "reverted" as const,
      revision: 1,
      fee: "4",
      gasUsed: "2",
    };
    const final = { [address]: { balance: "0xe" } };
    db.save(receipt, final, txHash);
    expect(() => db.save(receipt, alloc, txHash)).toThrow();
    expect(db.lookup({ ...context, revision: 1 })).toBeNull();
    db.close();
    expect(() => openStore(file, txHash, alloc)).toThrow();
    const reopened = init();
    try {
      expect(reopened.state.alloc).toEqual(final);
      expect(reopened.state.revision).toBe(1);
      expect(reopened.lookup(context)).toEqual(receipt);
      expect(reopened.byDigest(txHash)).toEqual(receipt);
      reopened.halt();
    } finally {
      reopened.close();
    }
    expect(() => init()).toThrow();
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

import {
  checkEvidence,
  checkInstall,
} from "../../scripts/session/qualification";
import type { Seed } from "../../scripts/session/wallet";

it("requires the same qualified build, controls and observed deployment after every batch", () => {
  const seed = {
    profile: "protected",
    account: address,
    entryPoint: receiver,
    alloc: {
      [receiver]: {
        balance: "0x0",
        nonce: "0x1",
        code: "0x01",
        storage: { "0x01": "0x02" },
      },
    },
  } as unknown as Seed;
  expect(() =>
    checkEvidence(
      seed,
      { client: txHash, seedHash: zeroHash, checks: [] },
      zeroHash,
    ),
  ).toThrow();
  expect(() =>
    checkEvidence(
      seed,
      { client: txHash, seedHash: zeroHash, checks: ["owners:allowed"] },
      txHash,
    ),
  ).toThrow();
  expect(() => checkInstall(seed, seed.alloc, {}, false)).toThrow();
  expect(() =>
    checkInstall(
      seed,
      seed.alloc,
      { [receiver]: { ...seed.alloc[receiver], storage: {} } },
      false,
    ),
  ).toThrow();
  expect(() => validate(info, { ...intent, signers: [receiver] })).toThrow();
});

it("encodes verify(bytes) with the wallet's canonical selection for each local profile", async () => {
  for (const profile of ["kernel", "nexus", "plain", "safe7579", "protected"]) {
    const { seed } = await loadFixture(profile);
    for (const validator of seed.validator
      ? [undefined, seed.validator]
      : [undefined]) {
      const keys = validator
        ? [seed.validatorSigner!]
        : seed.owners.slice(0, seed.threshold);
      const calls = [{ to: receiver, value: 7n }];
      const request = walletRequest(
        seed,
        1n,
        calls,
        10n ** 16n,
        keys,
        validator,
      );
      const frame = request.frames[keys.length];
      if (frame.mode !== 1) throw Error("Missing VERIFY");
      const payload =
        profile === "kernel"
          ? encodeAbiParameters(parseAbiParameters("(address,uint256)[]"), [
              [[receiver, 7n]],
            ])
          : profile === "nexus"
            ? "0x"
            : encodeAbiParameters(parseAbiParameters("address,address[]"), [
                validator ?? zeroAddress,
                keys,
              ]);
      expect(frame.target).toBe(seed.account);
      expect(frame.data).toBe(
        concatHex([
          toFunctionSelector("verify(bytes)"),
          encodeAbiParameters(parseAbiParameters("bytes"), [payload]),
        ]),
      );
    }
  }
});
