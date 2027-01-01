import { afterEach, beforeEach, describe, it } from "bun:test";
import { expect } from "@evmcrispr/test-utils";

import {
  clearAddressTransactionsCache,
  fetchAddressTransactions,
} from "../../src/utils/address-transactions";
import { parseVerifiedSourceFiles } from "../../src/utils/contract-source";
import {
  clearContractVerificationCache,
  fetchVerifiedContract,
  fetchVerifiedContractFull,
} from "../../src/utils/contract-verification";

const WXDAI = "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d";

/* Minimal canned payloads matching the live shapes observed 2026-07-28. */

const BLOCKSCOUT_SINGLE = {
  status: "1",
  message: "OK",
  result: [
    {
      SourceCode: "contract WXDAI {}",
      ABI: '[{"type":"function","name":"deposit","inputs":[],"outputs":[],"stateMutability":"payable"}]',
      ContractName: "WXDAI",
      CompilerVersion: "v0.4.22+commit.4cb486ee",
      OptimizationUsed: "false",
      EVMVersion: "default",
      FileName: "contracts/WXDAI.sol",
      IsProxy: "false",
      Address: WXDAI.toLowerCase(),
    },
  ],
};

const BLOCKSCOUT_MULTI = {
  status: "1",
  message: "OK",
  result: [
    {
      SourceCode: "contract Main {}",
      ABI: "[]",
      ContractName: "Main",
      CompilerVersion: "v0.8.20+commit.a1b79de6",
      OptimizationUsed: "true",
      OptimizationRuns: 200,
      CompilerSettings: { optimizer: { enabled: true, runs: 200 } },
      EVMVersion: "paris",
      FileName: "src/Main.sol",
      IsProxy: "true",
      ImplementationAddress: "0x43506849d7c04f9138d1a2050bbf3a0c054402dd",
      ConstructorArguments: "0xdeadbeef",
      AdditionalSources: [
        { Filename: "src/Lib.sol", SourceCode: "library Lib {}" },
      ],
      Address: WXDAI.toLowerCase(),
    },
  ],
};

const ETHERSCAN_UNVERIFIED = {
  status: "1",
  message: "OK",
  result: [{ ABI: "Contract source code not verified" }],
};

const BLOCKSCOUT_TXLIST = {
  status: "1",
  message: "OK",
  result: [
    {
      hash: "0x16df2e878e23ff261844fc9252f6c8bfcd4cb69f9f80895c6a2f01032b228e13",
      from: "0xced608aa29bb92185d9b6340adcbfa263dae075b",
      to: WXDAI.toLowerCase(),
      value: "100000000000000000",
      blockNumber: "11173946",
      timeStamp: "1595862470",
      isError: "0",
      txreceipt_status: "1",
      methodId: "0xd0e30db0",
    },
  ],
};

const realFetch = globalThis.fetch;
const realKey = process.env.VITE_ETHERSCAN_API_KEY;
let requested: string[] = [];

/** Stub fetch: routes by hostname, records every requested URL. */
function stubFetch(routes: Record<string, unknown>): void {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    requested.push(url);
    const host = new URL(url).hostname;
    const body = routes[host];
    if (body === undefined) return new Response("not found", { status: 404 });
    return Response.json(body);
  }) as typeof fetch;
}

beforeEach(() => {
  requested = [];
  clearContractVerificationCache();
  clearAddressTransactionsCache();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.VITE_ETHERSCAN_API_KEY;
  else process.env.VITE_ETHERSCAN_API_KEY = realKey;
});

describe("fetchVerifiedContract (Blockscout fallback)", () => {
  it("resolves via Blockscout when no Etherscan key is set", async () => {
    delete process.env.VITE_ETHERSCAN_API_KEY;
    stubFetch({ "gnosisscan.io": BLOCKSCOUT_SINGLE });

    const info = await fetchVerifiedContract(100, WXDAI);
    expect(info?.name).to.equal("WXDAI");
    expect(info?.compilerVersion).to.equal("0.4.22+commit.4cb486ee");
    expect(info?.optimizationUsed).to.be.false;
    expect(requested.some((u) => u.includes("etherscan"))).to.be.false;
  });

  it("falls back to Blockscout when Etherscan reports unverified", async () => {
    process.env.VITE_ETHERSCAN_API_KEY = "test-key";
    stubFetch({
      "api.etherscan.io": ETHERSCAN_UNVERIFIED,
      "gnosisscan.io": BLOCKSCOUT_SINGLE,
    });

    const info = await fetchVerifiedContract(100, WXDAI);
    expect(info?.name).to.equal("WXDAI");
    expect(requested.some((u) => u.includes("api.etherscan.io"))).to.be.true;
    expect(requested.some((u) => u.includes("gnosisscan.io"))).to.be.true;
  });

  it("asks Blockscout when Etherscan refuses the request or knows no name", async () => {
    process.env.VITE_ETHERSCAN_API_KEY = "test-key";
    const verified = { ...BLOCKSCOUT_SINGLE.result[0], ContractName: "Other" };
    for (const answer of [
      // What it says over its rate limit: a text where the list goes.
      { status: "0", message: "NOTOK", result: "Max rate limit reached" },
      { status: "0", message: "NOTOK", result: [verified] },
      { status: "1", message: "OK", result: [] },
      {
        status: "1",
        message: "OK",
        result: [{ ...verified, ContractName: " " }],
      },
      {
        status: "1",
        message: "OK",
        result: [{ ...verified, ABI: "Contract source code not verified" }],
      },
    ]) {
      clearContractVerificationCache();
      stubFetch({
        "api.etherscan.io": answer,
        "gnosisscan.io": BLOCKSCOUT_SINGLE,
      });
      expect((await fetchVerifiedContract(100, WXDAI))?.name).to.equal("WXDAI");
    }
  });

  it("says whether a contract is a proxy, and to what", async () => {
    delete process.env.VITE_ETHERSCAN_API_KEY;
    stubFetch({ "gnosisscan.io": BLOCKSCOUT_MULTI });
    const proxy = await fetchVerifiedContract(100, WXDAI);
    expect(proxy?.isProxy).to.equal(true);
    expect(proxy?.implementation).to.equal(
      "0x43506849D7C04F9138D1A2050bbF3A0c054402dd",
    );

    clearContractVerificationCache();
    stubFetch({ "gnosisscan.io": BLOCKSCOUT_SINGLE });
    const plain = await fetchVerifiedContract(100, WXDAI);
    expect(plain?.isProxy).to.equal(false);
    expect(plain?.implementation).to.equal(undefined);
  });

  it("returns null for chains without a Blockscout host", async () => {
    delete process.env.VITE_ETHERSCAN_API_KEY;
    stubFetch({});

    const info = await fetchVerifiedContract(999_999, WXDAI);
    expect(info).to.be.null;
    // Only Sourcify and the EVMcrispr API were asked: they may cover a
    // chain no Blockscout instance does.
    expect(requested).to.deep.equal([
      `https://sourcify.dev/server/v2/contract/999999/${WXDAI}?fields=compilation,proxyResolution`,
      `https://api.evmcrispr.com/contract/999999/${WXDAI}`,
    ]);
  });
});

describe("fetchVerifiedContractFull (Blockscout normalization)", () => {
  it("retains a single source file's path and compiler settings", async () => {
    delete process.env.VITE_ETHERSCAN_API_KEY;
    const settings = { viaIR: true, optimizer: { enabled: true, runs: 0 } };
    stubFetch({
      "gnosisscan.io": {
        ...BLOCKSCOUT_SINGLE,
        result: [
          { ...BLOCKSCOUT_SINGLE.result[0], CompilerSettings: settings },
        ],
      },
    });
    const entry = await fetchVerifiedContractFull(100, WXDAI);
    expect(entry?.ContractFileName).to.equal("contracts/WXDAI.sol");
    expect(parseVerifiedSourceFiles(entry ?? {})).to.deep.equal({
      "contracts/WXDAI.sol": "contract WXDAI {}",
    });
    expect(JSON.parse(entry!.SourceCode!.slice(1, -1)).settings).to.deep.equal(
      settings,
    );
  });
  it("fills omitted optimizer and library settings for multi-file sources", async () => {
    delete process.env.VITE_ETHERSCAN_API_KEY;
    stubFetch({
      "gnosisscan.io": {
        ...BLOCKSCOUT_MULTI,
        result: [
          {
            ...BLOCKSCOUT_MULTI.result[0],
            OptimizationRuns: "0",
            CompilerSettings: {
              viaIR: true,
              optimizer: { details: { yul: false } },
            },
            ExternalLibraries: [{ name: "Lib", address_hash: WXDAI }],
          },
        ],
      },
    });
    const entry = await fetchVerifiedContractFull(100, WXDAI);
    expect(JSON.parse(entry!.SourceCode!.slice(1, -1)).settings).to.deep.equal({
      viaIR: true,
      evmVersion: "paris",
      optimizer: { enabled: true, runs: 0, details: { yul: false } },
      libraries: {
        "src/Lib.sol": { Lib: WXDAI },
        "src/Main.sol": { Lib: WXDAI },
      },
    });
  });

  for (const [label, source] of [
    ["single-file", BLOCKSCOUT_SINGLE],
    ["multi-file", BLOCKSCOUT_MULTI],
  ] as const) {
    for (const [fault, ExternalLibraries] of [
      ["malformed", [{ name: "Lib", address_hash: "0x1234" }]],
      [
        "conflicting",
        [
          { name: "Lib", address_hash: WXDAI },
          { name: "Lib", address_hash: `0x${"12".repeat(20)}` },
        ],
      ],
    ] as const) {
      it(`rejects ${fault} library addresses on a ${label} source`, async () => {
        delete process.env.VITE_ETHERSCAN_API_KEY;
        stubFetch({
          "gnosisscan.io": {
            ...source,
            result: [{ ...source.result[0], ExternalLibraries }],
          },
        });
        expect(await fetchVerifiedContractFull(100, WXDAI)).to.equal(null);
      });
    }
  }

  it("does not let additional sources silently replace a different main file", async () => {
    delete process.env.VITE_ETHERSCAN_API_KEY;
    stubFetch({
      "gnosisscan.io": {
        ...BLOCKSCOUT_MULTI,
        result: [
          {
            ...BLOCKSCOUT_MULTI.result[0],
            AdditionalSources: [
              { Filename: "src/Main.sol", SourceCode: "contract Different {}" },
            ],
          },
        ],
      },
    });
    expect(await fetchVerifiedContractFull(100, WXDAI)).to.equal(null);
  });

  it("normalizes AdditionalSources into a parseable standard JSON", async () => {
    delete process.env.VITE_ETHERSCAN_API_KEY;
    stubFetch({ "gnosisscan.io": BLOCKSCOUT_MULTI });

    const entry = await fetchVerifiedContractFull(100, WXDAI);
    expect(entry?.ContractName).to.equal("Main");
    expect(entry?.OptimizationUsed).to.equal("1");
    expect(entry?.Runs).to.equal("200");
    expect(entry?.Proxy).to.equal("1");
    expect(entry?.Implementation).to.equal(
      "0x43506849d7c04f9138d1a2050bbf3a0c054402dd",
    );
    // Etherscan ships constructor args without the 0x prefix.
    expect(entry?.ConstructorArguments).to.equal("deadbeef");
    expect(
      JSON.parse(entry!.SourceCode!.slice(1, -1)).settings.evmVersion,
    ).to.equal("paris");

    const files = parseVerifiedSourceFiles(entry ?? {});
    expect(files).to.deep.equal({
      "src/Main.sol": "contract Main {}",
      "src/Lib.sol": "library Lib {}",
    });
  });
});

describe("fetchAddressTransactions", () => {
  it("lists history via Blockscout when no key is set", async () => {
    delete process.env.VITE_ETHERSCAN_API_KEY;
    stubFetch({ "gnosisscan.io": BLOCKSCOUT_TXLIST });

    const txs = await fetchAddressTransactions(100, WXDAI, 5);
    expect(txs?.length).to.equal(1);
    expect(txs?.[0].hash).to.equal(
      "0x16df2e878e23ff261844fc9252f6c8bfcd4cb69f9f80895c6a2f01032b228e13",
    );
    expect(txs?.[0].isError).to.be.false;
    expect(txs?.[0].timestamp).to.equal(1595862470);
  });

  it("returns null when no explorer can answer", async () => {
    delete process.env.VITE_ETHERSCAN_API_KEY;
    stubFetch({});

    expect(await fetchAddressTransactions(999_999, WXDAI)).to.be.null;
  });
});
