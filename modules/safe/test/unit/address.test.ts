import { describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import SafeProxy from "@safe-global/safe-smart-account/build/artifacts/contracts/proxies/SafeProxy.sol/SafeProxy.json";
import {
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  type Hex,
  http,
  parseAbi,
  zeroAddress,
} from "viem";
import Governor from "../../../governor/src";
import Sim from "../../../sim/src";
import { stubNode } from "../../../sim/test/fixtures/stub-node";
import Safe from "../../src";
import {
  CANONICAL_DEPLOYMENT,
  CREATE2_DEPLOYMENT,
  SAFE_DEPLOYMENTS,
  type SafeDeployment,
  SENTINEL,
} from "../../src/addresses";
import {
  SAFE_PROXY_CREATION_CODE,
  safeFactoryAbi,
  safeInitializer,
} from "../../src/utils/deployment";

const setupAbi = parseAbi([
  "function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)",
]);

const owner = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const tag = createEvml().use(Safe);

/** The one read prediction makes is which deployment the chain holds: the
 *  node answers code at `holds`' singleton and refuses everything else. */
const onlyHolding = (holds: SafeDeployment | null) =>
  custom({
    request: async ({ method, params }) => {
      if (method === "eth_chainId") return "0x1";
      if (method === "eth_getBlockByNumber")
        return {
          number: "0x10",
          hash: `0x${"ab".repeat(32)}`,
          timestamp: "0x65000000",
        };
      if (method !== "eth_getCode") throw new Error(`RPC forbidden: ${method}`);
      const [address] = params as [string];
      return holds && address.toLowerCase() === holds.singleton.toLowerCase()
        ? "0x6080"
        : "0x";
    },
  });

async function compile(
  script: string,
  holds: SafeDeployment | null = CANONICAL_DEPLOYMENT,
  chainId = 1,
) {
  const logs: string[] = [];
  const interpreter = new Interpreter(tag.registry, {
    chainId,
    account: owner,
    onLog: (message) => logs.push(message),
    transports: { [chainId]: onlyHolding(holds) },
  });
  const actions = await interpreter.interpret(`load safe\n${script}`);
  return { logs, actions };
}

describe("Safe address prediction", () => {
  it("pins the actual Safe 1.5.0 proxy creation code", () => {
    expect(SAFE_PROXY_CREATION_CODE).toBe(SafeProxy.bytecode as Hex);
  });

  it("matches safe:new with default, custom and uint256-max nonces, reading only which deployment the chain holds", async () => {
    for (const deployment of SAFE_DEPLOYMENTS) {
      for (const nonce of [undefined, 42n, (1n << 256n) - 1n]) {
        const { logs, actions } = await compile(
          `print @safe:address(${owner}${nonce === undefined ? "" : ` ${nonce}`})
safe:new ${owner}${nonce === undefined ? "" : ` --salt ${nonce}`}`,
          deployment,
        );
        expect(logs[1]).toBe(`Deploying new Safe at ${logs[0]}`);
        const action = actions[0];
        if ("type" in action) throw new Error("expected deployment action");
        expect(action.to).toBe(deployment.proxyFactory);
        expect(
          decodeFunctionData({ abi: safeFactoryAbi, data: action.data! }).args,
        ).toEqual([
          deployment.singleton,
          safeInitializer([owner], 1n, deployment.fallbackHandler, {
            to: deployment.toL2Setup,
            data: encodeFunctionData({
              abi: parseAbi(["function setupToL2(address)"]),
              args: [deployment.l2Singleton],
            }),
          }),
          nonce ?? 0n,
        ]);
      }
    }
  });

  it("creates Safes like Safe{Wallet}: plain singleton plus SafeToL2Setup", async () => {
    const { actions } = await compile(`safe:new ${owner} --salt 7`);
    const action = actions[0];
    if ("type" in action) throw new Error("expected deployment action");
    const [singleton, initializer] = decodeFunctionData({
      abi: safeFactoryAbi,
      data: action.data!,
    }).args as [string, Hex, bigint];
    // Canonical v1.5.0 addresses from safe-deployments, spelled out rather
    // than read from the table under test.
    expect(singleton).toBe("0xFf51A5898e281Db6DfC7855790607438dF2ca44b");
    const setup = decodeFunctionData({ abi: setupAbi, data: initializer });
    expect(setup.args[2]).toBe("0x900C7589200010D6C6eCaaE5B06EBe653bc2D82a");
    expect(setup.args[3]).toBe(
      encodeFunctionData({
        abi: parseAbi(["function setupToL2(address)"]),
        args: ["0xEdd160fEBBD92E350D4D398fb636302fccd67C7e"],
      }),
    );
  });

  it("depends on owner, nonce and the deployment the chain holds, not on the chain, with a default nonce of 0", async () => {
    const script = `print @safe:address(${owner})
print @safe:address(${owner} 0)
print @safe:address(${owner} 42)
print @safe:address(${other} 42)`;
    const canonical = (await compile(script)).logs;
    expect(canonical[0]).toBe(canonical[1]);
    expect(new Set([canonical[0], canonical[2], canonical[3]]).size).toBe(3);
    expect((await compile(script, CANONICAL_DEPLOYMENT, 100)).logs).toEqual(
      canonical,
    );
    const create2 = (await compile(script, CREATE2_DEPLOYMENT)).logs;
    expect(create2[2]).not.toBe(canonical[2]);
    expect((await compile(script, CREATE2_DEPLOYMENT, 699169)).logs).toEqual(
      create2,
    );
    // A chain with neither: the canonical addresses, which the chain lacks.
    expect((await compile(script, null)).logs).toEqual(canonical);
  });

  it("predicts after collecting a deployment in a batch", async () => {
    const node = stubNode({
      [owner]: { balance: 10n ** 18n },
      [CANONICAL_DEPLOYMENT.singleton]: { code: "0x6080" },
    });
    const logs: string[] = [];
    const actions = await new Interpreter(
      createEvml().use(Safe).use(Sim).registry,
      {
        chainId: 1,
        account: owner,
        onLog: (message) => logs.push(message),
        transports: { 1: http(node.url) },
      },
    )
      .interpret(`load safe
batch (
  safe:new ${owner} --salt 42
  exec ${other} "setOwner(address)" @safe:address(${owner} 42)
)`)
      .finally(node.stop);
    const batch = actions[0];
    if (!("type" in batch) || batch.type !== "batched")
      throw new Error("expected an ordinary batch");
    expect(batch.actions).toHaveLength(2);
    const predicted = logs[0].match(/0x[0-9a-fA-F]{40}/)![0];
    expect(batch.actions[1].data?.slice(-40).toLowerCase()).toBe(
      predicted.slice(2).toLowerCase(),
    );
  });

  it("rejects invalid deployment nonces instead of truncating them", async () => {
    for (const [nonce, message] of [
      ["-1", "salt nonce"],
      ["1.5", "takes a whole number"],
      [String(1n << 256n), "salt nonce"],
    ]) {
      await expect(
        compile(`print @safe:address(${owner} ${nonce})`),
      ).rejects.toThrow(message);
      await expect(
        compile(`safe:new ${owner} --salt ${nonce}`),
      ).rejects.toThrow(message);
    }
  });

  it("rejects zero and sentinel owners", async () => {
    for (const invalid of [zeroAddress, SENTINEL]) {
      await expect(
        compile(`print @safe:address(${invalid} 42)`),
      ).rejects.toThrow("valid Safe owner");
      await expect(compile(`safe:new ${owner} ${invalid}`)).rejects.toThrow(
        "valid Safe owner",
      );
    }
  });

  it("rejects duplicate owners even with different casing", async () => {
    const mixed = CANONICAL_DEPLOYMENT.singleton;
    await expect(
      compile(
        `safe:new ${mixed} ${other} ${mixed.toLowerCase()} --threshold 2`,
      ),
    ).rejects.toThrow("duplicate owner");
  });

  it("never rounds a calculated salt or lowers the requested signature threshold", async () => {
    await expect(
      compile(`safe:new ${owner} ${other} --threshold @num(3 / 2)`),
    ).rejects.toThrow("--threshold");
    await expect(
      compile(`safe:new ${owner} --salt @num(3 / 2)`),
    ).rejects.toThrow("--salt");
  });

  it("refuses to dispatch to an absent factory even if its singleton exists", async () => {
    const interpreter = new Interpreter(tag.registry, {
      chainId: 1,
      account: owner,
      transports: { 1: onlyHolding(CANONICAL_DEPLOYMENT) },
    });
    let sends = 0;
    await expect(
      interpreter.interpret(
        `load safe\nsafe:new ${owner}\nsend ${other} --value 1`,
        async () => {
          sends++;
          return { status: "success", blockNumber: 1n, logs: [] };
        },
      ),
    ).rejects.toThrow(/factory/i);
    expect(sends).toBe(0);
  });

  it("can use the Governor's timelock via @sender in a proposal", async () => {
    const interpreter = new Interpreter(
      createEvml().use(Safe).use(Governor).registry,
      {
        chainId: 1,
        account: owner,
        transports: {
          1: custom({
            request: async ({ method, params }) => {
              if (method === "eth_getBlockByNumber")
                return {
                  number: "0x10",
                  hash: `0x${"ab".repeat(32)}`,
                  timestamp: "0x65000000",
                };
              if (method === "eth_getCode")
                return (params as [string])[0].toLowerCase() ===
                  CANONICAL_DEPLOYMENT.singleton.toLowerCase()
                  ? "0x6080"
                  : "0x";
              if (method !== "eth_call")
                throw new Error(`Unexpected RPC ${method}`);
              const [{ data }] = params as [{ data: Hex }];
              expect(
                decodeFunctionData({
                  abi: parseAbi(["function timelock() view returns (address)"]),
                  data,
                }).functionName,
              ).toBe("timelock");
              return encodeAbiParameters([{ type: "address" }], [other]);
            },
          }),
        },
      },
    );
    const actions = await interpreter.interpret(`load safe
load governor
governor:propose ${owner} "Treasury lookup" (
  exec ${owner} "setOwner(address)" @safe:address(@sender 42)
)`);
    const proposal = actions[0];
    if ("type" in proposal) throw new Error("expected proposal transaction");
    const { args } = decodeFunctionData({
      abi: parseAbi(["function propose(address[],uint256[],bytes[],string)"]),
      data: proposal.data!,
    });
    const call = decodeFunctionData({
      abi: parseAbi(["function setOwner(address)"]),
      data: args[2][0],
    });
    expect(String(call.args[0])).toBe(
      (await compile(`print @safe:address(${other} 42)`)).logs[0],
    );
  });
});
