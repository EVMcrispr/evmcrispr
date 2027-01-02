import { afterEach, describe, it } from "bun:test";
import { expect } from "@evmcrispr/test-utils";
import type { Address, PublicClient } from "viem";
import { getAddress, pad, parseAbi, toFunctionSelector } from "viem";
import { fetchAbi } from "../../src/utils/abis";
import { fetchImplementationAddress } from "../../src/utils/proxies";
import {
  findAbiFunctionBySelector,
  lookupFunctionSignature,
} from "../../src/utils/signatures";

const PROXY = getAddress("0xc6b7aca6de8a6044e0e32d0c841a89244a10d284");
const IMPL = getAddress("0xce579ae642e40f8356a9f538c6db4e2ea91c5850");

const PROXY_ABI = [
  {
    type: "function",
    name: "upgradeTo",
    inputs: [{ name: "newImplementation", type: "address" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
];
const IMPL_ABI = [
  {
    type: "function",
    name: "mint",
    inputs: [{ name: "amount", type: "uint256" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
];

/**
 * Minimal proxy-shaped client: every EIP-1967-style slot read on the proxy
 * points at IMPL, everything else is empty. That is enough for
 * `fetchImplementationAddress` to resolve PROXY -> IMPL.
 */
const proxyClient = (implementation: Address = IMPL): PublicClient =>
  ({
    getChainId: async () => 100,
    getCode: async () => "0x60806040",
    getStorageAt: async ({ address }: { address: Address }) =>
      getAddress(address) === PROXY
        ? pad(implementation.toLowerCase() as Address)
        : pad("0x0"),
    multicall: async () => [{ status: "failure" }, { status: "failure" }],
  }) as unknown as PublicClient;

const realFetch = globalThis.fetch;

/** Stub the ABI service: `abis` maps an address to its response body. */
function stubAbiService(abis: Partial<Record<Address, unknown>>): void {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const address = getAddress(url.split("/").pop()!) as Address;
    const body = abis[address];
    if (body === undefined) {
      return Response.json({ error: "abi not found" }, { status: 404 });
    }
    return Response.json(body);
  }) as typeof fetch;
}

async function rejection(
  promise: Promise<unknown>,
): Promise<Error | undefined> {
  try {
    await promise;
    return undefined;
  } catch (err) {
    return err as Error;
  }
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("SDK > selectors", () => {
  const [fn] = parseAbi(["function pay(uint256)"]);
  const selector = toFunctionSelector(fn);
  it("ignores malformed entries and accepts uppercase hex digits", () => {
    expect(
      findAbiFunctionBySelector(
        [null as never, fn],
        `0x${selector.slice(2).toUpperCase()}`,
      ),
    ).to.equal(fn);
  });
  it("only caches a unique signature matching the requested selector", async () => {
    let queries = 0;
    const replies = [
      {},
      { result: { function: { [selector]: [{ name: "other()" }] } } },
      {
        result: {
          function: {
            [selector]: [{ name: "pay(uint256)" }, { name: "other()" }],
          },
        },
      },
      { result: { function: { [selector]: [{ name: "pay(uint256)" }] } } },
    ];
    globalThis.fetch = (async (_input: string | Request | URL) =>
      Response.json(replies[queries++])) as typeof fetch;
    for (let i = 0; i < 3; i++)
      expect(await lookupFunctionSignature(selector)).to.be.null;
    expect(await lookupFunctionSignature(selector)).to.equal("pay(uint256)");
    expect(await lookupFunctionSignature(selector)).to.equal("pay(uint256)");
    expect(queries).to.equal(4);
  });
});

describe("SDK > utils > fetchAbi", () => {
  it("finds functions behind a proxy whose implementation starts with zero bytes", async () => {
    const target = getAddress("0x0000aa0000000000000000000000000000000001");
    stubAbiService({ [PROXY]: PROXY_ABI, [target]: IMPL_ABI });
    const [address, abi] = await fetchAbi(PROXY, proxyClient(target));
    expect(getAddress(address)).to.equal(target);
    expect(abi).to.deep.equal([...IMPL_ABI, ...PROXY_ABI]);
  });

  it("does not describe a proxy cycle as its own implementation", async () => {
    const client = proxyClient();
    client.getStorageAt = async ({ address }) =>
      pad(getAddress(address) === PROXY ? IMPL : PROXY);
    expect(await fetchImplementationAddress(PROXY, client)).to.be.undefined;
  });

  it("recognizes clone bytecode with uppercase hex digits", async () => {
    const client = proxyClient();
    client.getStorageAt = async () => pad("0x0");
    client.getCode = async ({ address }) =>
      getAddress(address) === PROXY
        ? `0x363D3D373D3D3D363D73${IMPL.slice(2)}5AF43D82803E903D91602B57FD5BF3`
        : "0x6000";
    expect(await fetchImplementationAddress(PROXY, client)).to.equal(IMPL);
  });

  it("keeps the verified ABI when the other side answers with an error body under HTTP 200", async () => {
    for (const invalid of [{ error: "unavailable" }, "unavailable", [null]]) {
      stubAbiService({ [IMPL]: IMPL_ABI, [PROXY]: invalid });
      const [, abi] = await fetchAbi(PROXY, proxyClient());
      expect(abi).to.deep.equal(IMPL_ABI);
    }
  });
  it("merges the implementation ABI with the proxy's own", async () => {
    stubAbiService({ [PROXY]: PROXY_ABI, [IMPL]: IMPL_ABI });

    const [address, abi] = await fetchAbi(PROXY, proxyClient());

    expect(getAddress(address)).to.equal(IMPL);
    expect(abi.map((entry: any) => entry.name)).to.deep.equal([
      "mint",
      "upgradeTo",
    ]);
  });

  it("keeps the implementation ABI when the proxy's own is unverified", async () => {
    stubAbiService({ [IMPL]: IMPL_ABI });

    const [, abi] = await fetchAbi(PROXY, proxyClient());

    expect(abi.map((entry: any) => entry.name)).to.deep.equal(["mint"]);
  });

  it("keeps the proxy ABI when the implementation's own is unverified", async () => {
    stubAbiService({ [PROXY]: PROXY_ABI });

    const [, abi] = await fetchAbi(PROXY, proxyClient());

    expect(abi.map((entry: any) => entry.name)).to.deep.equal(["upgradeTo"]);
  });

  it("surfaces the failure instead of an empty ABI when neither lookup answers", async () => {
    stubAbiService({});

    const error = await rejection(fetchAbi(PROXY, proxyClient()));

    expect(error?.message).to.match(/Failed to fetch ABI/);
  });
});
