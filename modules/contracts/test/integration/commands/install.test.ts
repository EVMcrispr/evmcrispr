import "../../setup";
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import {
  type Action,
  type Entry,
  isRpcAction,
  isTransactionAction,
} from "@evmcrispr/sdk";
import { getTransports, TEST_ACCOUNT_ADDRESS } from "@evmcrispr/test-utils";
import {
  boxListener,
  evml,
  Interpreter,
  progressOf,
} from "@evmcrispr/test-utils/evml";
import type { Subprocess } from "bun";
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { KNOWN_SETS, loadKnownSet } from "../../../src/known";

// A chain of its own, empty: none of the known contracts is on it and none
// of the presigned signers has sent anything. 31337 is a local chain's id,
// pointed here.
const PORT = Number(process.env.EVMCRISPR_INSTALL_PORT ?? 8598);
process.env.EVMCRISPR_RPC_URL_31337 = `http://127.0.0.1:${PORT}`;
const ARACHNID = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
/** Anvil's first account: a public key, on a local node only. */
const ANVIL_0 =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

// `sim:fork --using anvil` runs on the chain's own local anvil, so each test
// gets a new, empty one.
let anvil: Subprocess | undefined;
async function startAnvil() {
  anvil?.kill();
  await anvil?.exited;
  anvil = Bun.spawn(
    [
      "anvil",
      "--chain-id",
      "31337",
      "--port",
      String(PORT),
      "--disable-default-create2-deployer",
      "--silent",
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`http://127.0.0.1:${PORT}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}',
    }).catch(() => undefined);
    if (up?.ok) return;
    await Bun.sleep(100);
  }
  throw new Error("anvil did not start");
}
beforeEach(startAnvil);
afterAll(() => anvil?.kill());

/** What the boxes of the last script said. */
let boxes: Entry[] = [];
const ended = () => boxes.filter((box) => box.state !== "active");

const interpret = async (
  script: string,
  send?: (action: Action) => Promise<unknown>,
) => {
  const logs: string[] = [];
  boxes = [];
  const interpreter = new Interpreter(evml.registry, {
    account: TEST_ACCOUNT_ADDRESS,
    transports: getTransports(),
    onLog: (line: string) => logs.push(line),
    onEntry: boxListener((box) => boxes.push(box)),
  });
  interpreter.switchChainId(100);
  await interpreter.interpret(script, send);
  return logs.join("\n");
};

const nodeRpc = async (method: string, params: unknown[]) => {
  const response = await fetch(`http://127.0.0.1:${PORT}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await response.json()) as { result?: unknown; error?: unknown };
  if (body.error) throw new Error(JSON.stringify(body.error));
  return body.result;
};

/** What a host does with the actions: the wallet (anvil's first account)
 *  sends transactions, the node takes RPC calls. */
const nodeHost = async (action: Action): Promise<unknown> => {
  if (isRpcAction(action)) return nodeRpc(action.method, action.params);
  if (isTransactionAction(action)) {
    const wallet = createWalletClient({
      account: privateKeyToAccount(ANVIL_0),
      transport: http(`http://127.0.0.1:${PORT}`),
    });
    return wallet.sendTransaction({
      chain: null,
      to: action.to,
      data: action.data,
      value: action.value,
    });
  }
  return undefined;
};

/** In a fork of the empty chain. */
const run = (using: string, body: string[]) =>
  interpret(
    [
      "load sim",
      "load contracts",
      `sim:fork --using ${using} --on 31337 (`,
      "  sim:set-balance @me 1000e18",
      ...body.map((line) => `  ${line}`),
      ")",
    ].join("\n"),
  );

/** On the empty chain itself: the node takes every transaction, the
 *  presigned ones included. */
const onNode = (body: string[]) =>
  interpret(["load contracts", "switch 31337", ...body].join("\n"), nodeHost);

const contracts = async () =>
  (await Promise.all(KNOWN_SETS.map(loadKnownSet))).flatMap((s) => s.contracts);

describe("contracts:install – on an anvil node", () => {
  it("puts every set on an empty chain, and a second install sends nothing", async () => {
    const all = await contracts();
    const logs = await onNode([
      `contracts:install ${KNOWN_SETS.join(" ")}`,
      `contracts:install ${KNOWN_SETS.join(" ")}`,
    ]);
    for (const c of all) {
      expect(logs).toContain(`${c.name} deployed at ${c.address}`);
    }
    const n = all.length;
    expect(
      ended().map((box) => [box.state, box.detail, progressOf(box)]),
    ).toEqual([
      ["done", `${n} contracts deployed`, [n, n]],
      ["done", `All ${n} contracts were already there`, [n, n]],
    ]);
  }, 300_000);

  it("shows each contract as a step, with where its transaction stands", async () => {
    await onNode(["contracts:install create2", "contracts:install permit2"]);
    await onNode(["contracts:install create2 permit2 multicall3"]);
    expect(boxes[0].title).toBe(
      "Install the CREATE2 deployer, Permit2 and Multicall3 on Anvil",
    );
    expect(boxes.map((box) => box.detail)).toContain(
      "Deploying Multicall3, 2 of 3: sending…",
    );
    // Only the missing one is open; the others are done from the start.
    expect(
      boxes
        .find((box) => box.detail?.startsWith("Deploying Multicall3"))
        ?.steps?.map((step) => step.state),
    ).toEqual(["done", "active", "done"]);
    expect(ended()[0].detail).toBe(
      "3 contracts: 2 were already there, 1 deployed",
    );
  }, 300_000);

  it("names the contract that could not be deployed", async () => {
    await onNode(["contracts:install create2"]);
    const run = interpret(
      "load contracts\nswitch 31337\ncontracts:install permit2",
      async (action) => {
        if (isTransactionAction(action))
          throw Object.assign(new Error("User rejected"), { code: 4001 });
      },
    );
    await expect(run).rejects.toThrow("User rejected");
    expect(ended()).toHaveLength(1);
    expect(ended()[0]).toMatchObject({
      state: "failed",
      detail: "Permit2 was not deployed: rejected in wallet",
    });
  }, 300_000);
});

for (const using of ["ethereumjs", "revm"]) {
  describe(`contracts:install – sim:fork --using ${using}`, () => {
    it("puts every set on an empty chain, and a second install sends nothing", async () => {
      const all = await contracts();
      const logs = await run(using, [
        `contracts:install ${KNOWN_SETS.join(" ")}`,
        `contracts:install ${KNOWN_SETS.join(" ")}`,
      ]);
      for (const c of all) {
        expect(logs).toContain(`${c.name} deployed at ${c.address}`);
      }
    }, 300_000);

    it("adds the deployer when a replay needs it", async () => {
      const logs = await run(using, ["contracts:install permit2"]);
      expect(logs).toContain("The others are deployed through it");
      expect(logs).toContain("Permit2 deployed at");
    }, 300_000);
  });
}

describe("contracts:install – refusals", () => {
  it("refuses other code at the deployer's address", async () => {
    await expect(
      run("ethereumjs", [
        `sim:set-code ${ARACHNID} 0x00`,
        "contracts:install permit2",
      ]),
    ).rejects.toThrow("other code than the Arachnid CREATE2 deployer");
  }, 120_000);

  it("refuses a presigned creation whose signer has spent its nonce", async () => {
    const {
      contracts: [multicall],
    } = await loadKnownSet("multicall3");
    const signer = (multicall as { signer: string }).signer;
    // The signer spends its nonce on the node, as it would on a chain where
    // someone sent it something else first.
    await nodeRpc("anvil_setBalance", [signer, "0xde0b6b3a7640000"]);
    await nodeRpc("anvil_impersonateAccount", [signer]);
    await nodeRpc("eth_sendTransaction", [
      { from: signer, to: signer, value: "0x1" },
    ]);
    await expect(onNode(["contracts:install multicall3"])).rejects.toThrow(
      "has already sent a transaction",
    );
  }, 120_000);

  it("refuses an unknown set", async () => {
    await expect(
      run("ethereumjs", ["contracts:install uniswap"]),
    ).rejects.toThrow("must be one of");
  }, 60_000);
});
