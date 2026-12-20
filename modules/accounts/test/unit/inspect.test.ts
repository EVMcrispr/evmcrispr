import { expect, it, spyOn } from "bun:test";
import { COMPOSABLE_EXECUTOR_ADDRESS } from "@evmcrispr/sdk/onchain";
import {
  custom,
  encodeAbiParameters,
  encodeErrorResult,
  type Hex,
  offchainLookupAbiItem,
  padHex,
  RawContractError,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { inspect } from "../inspect";

const safe = "0x1111111111111111111111111111111111111111";
const handler = "0x2222222222222222222222222222222222222222";
const singleton = "0x3333333333333333333333333333333333333333";
const owner = "0x4444444444444444444444444444444444444444";
const entryPoint = "0x5555555555555555555555555555555555555555";
const lastOwner = "0x9999999999999999999999999999999999999999";
const id = "rhinestone.safe7579.v1.0.0";
const flag = (value: boolean) =>
  encodeAbiParameters([{ type: "bool" }], [value]);

function read({
  chain = "0x1",
  safeViews = true,
  fallback = handler,
  enabled = true,
  adapterId = id,
  directId = "",
  missingCode = "",
  missingMode = false,
  missingGuard = false,
  initialized = true,
  offchain = "",
} = {}) {
  const slots: Record<string, Hex> = {
    "0x0000": singleton,
    "0x6c9a": fallback as Hex,
    "0x4a20": owner,
    "0xb104": safe,
  };
  return inspect(
    safe,
    custom(
      {
        async request({ method, params }) {
          if (method === "eth_chainId") return chain;
          if (method === "eth_blockNumber") return "0x42";
          if (params.at(-1) !== "0x42") throw new Error("Unpinned read");
          if (
            method === "eth_getStorageAt" &&
            missingGuard &&
            params[1].startsWith("0x4a20")
          )
            return null;
          if (method === "eth_getCode")
            return params[0] === missingCode ? "0x" : "0x6000";
          if (method === "eth_getStorageAt" && params[0] === safe)
            return padHex(slots[params[1].slice(0, 6)] ?? zeroAddress);
          if (method !== "eth_call") throw new Error(method);
          const [{ to, data }] = params;
          if (to === safe && data === offchain)
            throw new RawContractError({
              data: encodeErrorResult({
                abi: [offchainLookupAbiItem],
                args: [
                  safe,
                  ["https://gateway.invalid/{data}"],
                  "0xab",
                  "0x12345678",
                  "0x",
                ],
              }),
            });
          if (data === toFunctionSelector("accountId()")) {
            // A Safe forwards this selector. A zero or undeployed handler
            // leaves the caller with empty returndata.
            const target = to === safe && safeViews ? fallback : to;
            if (target === zeroAddress || target === missingCode || !adapterId)
              return "0x";
            return encodeAbiParameters(
              [{ type: "string" }],
              [to === handler && directId ? directId : adapterId],
            );
          }
          if (to !== safe || !safeViews) return "0x";
          if (
            ["getValidatorsPaginated", "getExecutorsPaginated"].some((name) =>
              data.startsWith(toFunctionSelector(`${name}(address,uint256)`)),
            )
          )
            return encodeAbiParameters(
              [{ type: "address[]" }, { type: "address" }],
              [
                [],
                initialized
                  ? "0x0000000000000000000000000000000000000001"
                  : zeroAddress,
              ],
            );
          if (data === toFunctionSelector("getOwners()"))
            return encodeAbiParameters(
              [{ type: "address[]" }],
              [
                [
                  owner,
                  "0x6666666666666666666666666666666666666666",
                  "0x7777777777777777777777777777777777777777",
                  "0x8888888888888888888888888888888888888888",
                  lastOwner,
                ],
              ],
            );
          if (data === toFunctionSelector("getThreshold()"))
            return padHex("0x01");
          if (data === toFunctionSelector("entryPoint()"))
            return padHex(entryPoint);
          if (
            data ===
            toFunctionSelector("isModuleEnabled(address)") +
              padHex(handler).slice(2)
          )
            return flag(enabled);
          if (
            data ===
            toFunctionSelector("isModuleInstalled(uint256,address,bytes)") +
              encodeAbiParameters(
                [{ type: "uint256" }, { type: "address" }, { type: "bytes" }],
                [2n, COMPOSABLE_EXECUTOR_ADDRESS, "0x"],
              ).slice(2)
          )
            return flag(true);
          if (
            data.startsWith(
              toFunctionSelector("supportsExecutionMode(bytes32)"),
            ) &&
            !missingMode
          )
            return flag(data.slice(10, 12) === "00");
          return "0x";
        },
      },
      { retryCount: 0 },
    ),
  );
}

it("reports Safe state, independent mode probes and both adapter roles", async () => {
  const report = await read();
  expect(report).toMatchObject({
    address: safe,
    chainId: 1,
    deployed: true,
    verified: false,
    verificationError: expect.stringMatching(/proxy/i),
    authority: null,
    family: "Safe7579",
    accountId: id,
    entryPoint,
    entryPointDeployed: true,
    modes: { single: true, batch: false },
    executor: { address: COMPOSABLE_EXECUTOR_ADDRESS, installed: true },
    safe: {
      singleton,
      threshold: "1",
      fallbackHandler: handler,
      handlerAccountId: id,
      adapterEnabled: true,
      adapterInitialized: true,
      guard: owner,
      moduleGuard: safe,
    },
    warnings: [],
  });
  expect(report.safe.owners[0]).toBe(owner);
  expect(report.safe.owners.at(-1)).toBe(lastOwner);
});

for (const [scenario, options, observation] of [
  [
    "no fallback",
    { fallback: zeroAddress },
    { fallbackHandler: zeroAddress, handlerDeployed: null },
  ],
  [
    "no handler code",
    { missingCode: handler },
    { fallbackHandler: handler, handlerDeployed: false },
  ],
  [
    "unknown handler",
    { adapterId: `fake.${id}` },
    { handlerAccountId: `fake.${id}` },
  ],
  [
    "native handler",
    { adapterId: "" },
    { handlerAccountId: null, handlerDeployed: true },
  ],
] as const) {
  it(`reports a possible Safe with ${scenario} without assigning a profile`, async () => {
    const report = await read(options);
    expect(report.safe).toMatchObject({
      singleton,
      adapterEnabled: null,
      ...observation,
    });
    expect(report.family).toBeNull();
    expect(report.entryPoint).toBeNull();
  });
}

it("checks the handler directly even when the forwarded identifier matches", async () => {
  const report = await read({ directId: `fake.${id}` });
  expect(report.warnings.join(" ")).toContain(
    "Unexpected fallback handler accountId",
  );
  expect(report.safe.adapterEnabled).toBeNull();
});

it("warns when the adapter is not enabled as a module", async () => {
  const report = await read({ enabled: false });
  expect(report.safe.adapterEnabled).toBe(false);
  expect(report.warnings.join(" ")).toContain("not enabled as Safe module");
});

it("distinguishes missing EntryPoint code and unanswered capability reads", async () => {
  const report = await read({ missingCode: entryPoint, missingMode: true });
  expect(report.entryPointDeployed).toBe(false);
  expect(report.modes).toEqual({ single: null, batch: null });
});

it("does not classify a lookalike or inspect on the wrong chain", async () => {
  const report = await read({
    safeViews: false,
    adapterId: "fake.kernel.advanced.v0.3.1",
  });
  expect(report.warnings).toContain("Unknown account profile");
  expect(report.safe).toBeNull();
  expect(report.entryPoint).toBeNull();
  await expect(read({ chain: "0x2" })).rejects.toThrow(/RPC chain/);
});

for (const view of ["accountId()", "getOwners()"]) {
  it(`ignores contract-directed OffchainLookup for ${view}`, async () => {
    const fetch = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("Unexpected gateway request"),
    );
    try {
      const report = await read({ offchain: toFunctionSelector(view) });
      expect(fetch).not.toHaveBeenCalled();
      expect(
        view === "accountId()" ? report.accountId : report.safe.owners,
      ).toBeNull();
      expect(report.safe.threshold).toBe("1");
    } finally {
      fetch.mockRestore();
    }
  });
}

it("prints a report when there is no code", async () => {
  const report = await read({ missingCode: safe });
  expect(report).toMatchObject({
    address: safe,
    deployed: false,
    family: null,
    safe: null,
  });
  expect(report.warnings.join(" ")).toContain("no deployed code");
});

it("distinguishes an enabled adapter from an initialized adapter", async () => {
  const report = await read({ initialized: false });
  expect(report.safe.adapterEnabled).toBe(true);
  expect(report.safe.adapterInitialized).toBe(false);
  expect(report.warnings.join(" ")).toContain("not initialized");
});

it("reports a missing guard slot as unknown", async () => {
  const report = await read({ missingGuard: true });
  expect(report.safe.guard).toBeNull();
  expect(report.warnings).toContain("Incomplete Safe state");
});

it("reports ERC-8286 observations separately from ERC-4337 authority", async () => {
  const report = await read({
    adapterId: "kernel.advanced.v0.3.1",
    safeViews: false,
  });
  expect(report.erc8286).toMatchObject({
    address: safe,
    blockNumber: "66",
    accountId: "kernel.advanced.v0.3.1",
    executionRoute: null,
    enumerationComplete: false,
    validators: [],
  });
});
