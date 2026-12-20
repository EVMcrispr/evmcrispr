import { expect, it } from "bun:test";
import {
  type Address,
  concatHex,
  createPublicClient,
  custom,
  encodeAbiParameters,
  type Hex,
  keccak256,
  padHex,
  parseAbiParameters,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { pinAccountReads } from "../../src/onchain/account-reads";
import {
  inspectErc8286,
  requiredFrameModes,
  verifyErc8286,
} from "../../src/onchain/erc8286";

const verify = { mode: 1, flags: 3 };
const sender = { mode: 2, flags: 0 };
const atomic = { mode: 2, flags: 4 };
const tail = "00".repeat(30);
const single = `0x0201${tail}` as const;
const singleAtomic = `0x0200${tail}` as const;
const batch = `0x0301${tail}` as const;
const batchAtomic = `0x0300${tail}` as const;

it("counts only SENDER and treats the final member of an atomic group as atomic", () => {
  expect(requiredFrameModes([verify])).toEqual([]);
  expect(requiredFrameModes([verify, sender])).toEqual([single]);
  expect(requiredFrameModes([{ mode: 0, flags: 4 }, sender])).toEqual([
    singleAtomic,
  ]);
  expect(requiredFrameModes([atomic, { mode: 0, flags: 0 }])).toEqual([
    singleAtomic,
  ]);
  expect(requiredFrameModes([sender, sender])).toEqual([batch]);
  expect(requiredFrameModes([verify, atomic, sender])).toEqual([batchAtomic]);
  expect(requiredFrameModes([atomic, sender, sender, sender])).toEqual([
    batchAtomic,
    batch,
  ]);
});

const account = "0x1111111111111111111111111111111111111111";
const validator = "0x2222222222222222222222222222222222222222";
const other = "0x3333333333333333333333333333333333333333";
const signer = "0x4444444444444444444444444444444444444444";
const pin = {
  address: validator,
  context: "0xabab",
  codeHash: keccak256("0x6001"),
  signer,
  validatorData: "0xff",
} as const;
const profile = {
  account,
  chainId: 1,
  accountId: "fixture.8286",
  accountCodeHash: keccak256("0x6000"),
  validators: [pin],
  route: 0,
  encoding: "abi",
} as const;
const setup = {
  account,
  chainId: 1,
  frames: [verify, sender],
  profile,
} as const;
const bool = (flag: boolean) => padHex(flag ? "0x01" : "0x00");
function rpc({
  route = 0,
  moduleType = true,
  approval = true,
  validators = [validator] as readonly Address[] | null,
  validatorResponse = undefined as Hex | undefined,
  missingMode = "",
  accountId = "fixture.8286",
  code = "0x6000",
  validatorCode = "0x6001",
  chain = "0x1",
  fail = "",
  abort = undefined as AbortController | undefined,
} = {}) {
  return createPublicClient({
    transport: custom(
      {
        async request({ method, params }) {
          if (method === fail) throw new Error("https://rpc.invalid/SECRET");
          if (method === "eth_chainId") return chain;
          if (method === "eth_blockNumber") return "0x42";
          if (params.at(-1) !== "0x42") throw new Error("Unpinned read");
          if (method === "eth_getCode")
            return params[0] === account ? code : validatorCode;
          if (method !== "eth_call" || params[0].to !== account)
            throw new Error(method);
          abort?.abort();
          const data: Hex = params[0].data;
          const matches = (signature: string, args: Hex = "0x") =>
            data === toFunctionSelector(signature) + args.slice(2);
          if (matches("accountId()"))
            return encodeAbiParameters([{ type: "string" }], [accountId]);
          if (matches("executionRoute()"))
            return route < 0
              ? "0x"
              : encodeAbiParameters([{ type: "uint8" }], [route]);
          if (matches("supportsModule(uint256)", padHex("0x0b")))
            return bool(moduleType);
          if (matches("supportsApprovalMode(uint8)", padHex("0x03")))
            return bool(approval);
          if (matches("getFrameValidators()"))
            return (
              validatorResponse ??
              (validators
                ? encodeAbiParameters([{ type: "address[]" }], [validators])
                : "0x")
            );
          for (const addr of [validator, other] as const) {
            if (
              matches(
                "isModuleInstalled(uint256,address,bytes)",
                encodeAbiParameters(
                  parseAbiParameters("uint256,address,bytes"),
                  [11n, addr, "0xabab"],
                ),
              )
            )
              return bool(true);
          }
          if (
            data.startsWith(
              toFunctionSelector("supportsExecutionMode(bytes32)"),
            )
          )
            return bool(data.slice(10) !== missingMode.slice(2));
          return "0x";
        },
      },
      { retryCount: 0 },
    ),
  });
}

it("binds the selected validator, signer, data, context and runtime hashes at a pinned block", async () => {
  expect(await verifyErc8286(rpc(), setup)).toEqual({
    chainId: 1,
    account,
    accountId: profile.accountId,
    accountCodeHash: profile.accountCodeHash,
    route: 0,
    encoding: "abi",
    validator,
    validatorCodeHash: pin.codeHash,
    context: "0xabab",
    signer,
    validatorData: "0xff",
    modes: [single],
  });
});

for (const [reason, configuration] of [
  ["missing route", { route: -1 }],
  ["unsupported route", { route: 2 }],
  ["wrong route", { route: 1 }],
  [
    "type 11 alone on Kernel",
    { accountId: "kernel.advanced.v0.3.1", route: -1 },
  ],
  ["missing module type", { moduleType: false }],
  ["refused approval", { approval: false }],
  ["wrong account runtime", { code: "0xab" }],
  ["empty account runtime", { code: "0x" }],
  ["wrong validator runtime", { validatorCode: "0xab" }],
  ["empty validator runtime", { validatorCode: "0x" }],
  ["RPC mismatch", { chain: "0x2" }],
  ["wrong account id", { accountId: "lookalike" }],
  ["no candidates", { validators: [] }],
  ["ambiguous", { validators: [validator, other] }],
  ["incomplete", { validators: null }],
  ["oversized", { validators: Array(100).fill(validator) }],
] as const) {
  it(`refuses ${reason}`, async () => {
    await expect(verifyErc8286(rpc(configuration), setup)).rejects.toThrow();
  });
}

for (const [extra, validatorResponse] of [
  [
    "a completeness flag",
    encodeAbiParameters(parseAbiParameters("address[],bool"), [
      [validator],
      false,
    ]),
  ],
  [
    "a trailing address",
    concatHex([
      encodeAbiParameters([{ type: "address[]" }], [[validator]]),
      padHex(other),
    ]),
  ],
] as const) {
  it(`marks noncanonical enumeration with ${extra} incomplete`, async () => {
    const snapshot = await pinAccountReads(rpc({ validatorResponse }), 1);
    expect(await inspectErc8286(snapshot, account)).toMatchObject({
      enumerationComplete: false,
      validators: [],
    });
  });
  it(`requires a direct selection for noncanonical enumeration with ${extra}`, async () => {
    const client = rpc({ validatorResponse });
    await expect(verifyErc8286(client, setup)).rejects.toThrow(
      /select a validator explicitly/,
    );
    expect(await verifyErc8286(client, { ...setup, validator })).toMatchObject({
      validator,
    });
    expect(
      await verifyErc8286(client, {
        ...setup,
        profile: { ...profile, defaultValidator: validator },
      }),
    ).toMatchObject({ validator });
  });
}

it("requires a pin at the requested address and installation with the pinned context", async () => {
  for (const options of [
    { validator: other },
    { account: other },
    { profile: { ...profile, chainId: 2 } },
    {
      profile: { ...profile, validators: [{ ...pin, context: "0x" as const }] },
    },
    { profile: { ...profile, validators: [pin, pin] } },
    { profile: { ...profile, validators: [{ ...pin, signer: zeroAddress }] } },
    { profile: { ...profile, encoding: "unknown" as never } },
  ] as const)
    await expect(
      verifyErc8286(rpc(), { ...setup, ...options }),
    ).rejects.toThrow();
});

it("uses the default or an explicit installed validator even without enumeration", async () => {
  const both = {
    ...profile,
    encoding: "packed" as const,
    validators: [pin, { ...pin, address: other }],
    defaultValidator: other,
  } as const;
  expect(
    await verifyErc8286(rpc({ validators: null }), { ...setup, profile: both }),
  ).toMatchObject({ validator: other, encoding: "packed" });
  expect(
    await verifyErc8286(rpc({ validators: null }), {
      ...setup,
      profile: both,
      validator,
    }),
  ).toMatchObject({ validator });
});

for (const [missingMode, frames] of [
  [single, [sender]],
  [singleAtomic, [atomic, { mode: 0, flags: 0 }]],
  [batch, [atomic, sender, sender]],
  [batchAtomic, [atomic, sender, sender]],
] as const) {
  it(`requires ${missingMode.slice(0, 6)} when presented`, async () => {
    await expect(
      verifyErc8286(rpc({ missingMode }), { ...setup, frames }),
    ).rejects.toThrow(/mode/i);
  });
}

it("requires ordinary reverting single only for contract dispatch", async () => {
  const missingMode = padHex("0x00");
  const contract = { ...setup, profile: { ...profile, route: 1 as const } };
  expect((await verifyErc8286(rpc({ missingMode }), setup)).route).toBe(0);
  expect((await verifyErc8286(rpc({ route: 1 }), contract)).route).toBe(1);
  await expect(
    verifyErc8286(rpc({ missingMode, route: 1 }), contract),
  ).rejects.toThrow(/mode/i);
});

it("preserves cancellation and keeps transport details out of failures", async () => {
  const abort = new AbortController();
  await expect(
    verifyErc8286(rpc({ abort }), { ...setup, signal: abort.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  for (const fail of [
    "eth_chainId",
    "eth_blockNumber",
    "eth_getCode",
    "eth_call",
  ]) {
    const failure = await verifyErc8286(rpc({ fail }), setup).catch(
      (error: Error) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).not.toContain("SECRET");
  }
});

it("keeps the original signer, encoding and context if host pins change during a read", async () => {
  const mutable = {
    ...profile,
    encoding: "abi" as "abi" | "packed",
    validators: [
      { ...pin, signer: signer as Address, context: pin.context as Hex },
    ],
  };
  const selection = verifyErc8286(rpc(), { ...setup, profile: mutable });
  mutable.encoding = "packed";
  mutable.validators[0].signer = other;
  mutable.validators[0].context = "0xab";
  expect(await selection).toMatchObject({
    encoding: "abi",
    signer,
    context: "0xabab",
  });
});

it("selects only explicit leanSPHINCS pins with a nonzero 36-byte key, including on mixed accounts", async () => {
  const key = padHex("0xcf", { size: 36 });
  const pq = {
    ...pin,
    scheme: "leanSPHINCS",
    signer: key,
    address: other,
  } as const;
  const select = (candidate: typeof pq, selected: Address = other) =>
    verifyErc8286(rpc({ validators: [validator, other] }), {
      ...setup,
      validator: selected,
      profile: { ...profile, validators: [pin, candidate] },
    });
  expect(await select(pq)).toMatchObject({
    validator: other,
    signer: key,
    scheme: "leanSPHINCS",
  });
  expect(await select(pq, validator)).toMatchObject({ validator, signer });
  for (const bad of [
    { signer },
    { signer: padHex("0x00", { size: 36 }) },
    { signer: `${key}ff` },
    { scheme: undefined },
    { scheme: "secp256k1" },
    { scheme: "unknown", signer },
  ]) {
    for (const selected of [other, validator] as const)
      await expect(
        select({ ...pq, ...bad } as typeof pq, selected),
      ).rejects.toThrow(/profile/);
  }
});
