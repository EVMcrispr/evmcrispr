import { afterAll, describe, it } from "bun:test";
import {
  ErrorException,
  ExitSignal,
  HelperFunctionError,
  RevertError,
} from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import { CommandError, DeclaredError } from "@evmcrispr/sdk/host";
import { expect, TEST_ACCOUNT_ADDRESS } from "@evmcrispr/test-utils";
import type { WalletClient } from "viem";
import { createEvml } from "../../../src/evml/tag";
import { createWorkerEvml } from "../../../src/worker/client";
import { deserializeError, serializeError } from "../../../src/worker/protocol";
import { PROBE_HASH, Probe, probeSent } from "./fixtures/probe-module";

// Hermetic RPC stub: chain-id stamping inside the worker otherwise falls
// back to viem's default public mainnet RPC, which rate-limits busy IPs
// (HTTP 429) and turns these tests into network-dependent hangs.
const rpcStub = Bun.serve({
  port: 0,
  fetch: async (req) => {
    const body = (await req.json()) as { id?: number; method?: string };
    return Response.json({
      jsonrpc: "2.0",
      id: body.id ?? 1,
      result: body.method === "eth_chainId" ? "0x64" : null,
    });
  },
});

const workerEvml = createWorkerEvml(
  () => new Worker(new URL("./fixtures/worker-entry.ts", import.meta.url).href),
  { chainId: 100, rpcUrls: { 100: `http://127.0.0.1:${rpcStub.port}` } },
  { killGraceMs: 500 },
);

// The execute path only touches the wallet through action handlers; with a
// custom transaction handler the stub never needs to sign.
const stubWallet = {
  account: { address: TEST_ACCOUNT_ADDRESS },
} as unknown as WalletClient;

afterAll(() => {
  workerEvml.terminate();
  rpcStub.stop(true);
});

describe("evml > worker", () => {
  it("rejects a read after another session takes the same loopback port", async () => {
    let session = "initial";
    const rpc = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const { id, method } = (await request.json()) as {
          id: number;
          method: string;
        };
        return Response.json(
          {
            id,
            jsonrpc: "2.0",
            result: method === "eth_chainId" ? "0x7a69" : "0x07",
          },
          { headers: { "X-Session": session } },
        );
      },
    });
    const output: string[] = [];
    const read = () =>
      workerEvml
        .with({
          chainId: 31337,
          rpcUrls: { 31337: rpc.url.origin },
          rpcResponseHeaders: { 31337: { "X-Session": "initial" } },
          onOutput: (line) => output.push(line),
        })
        .script(`print @nonce(${TEST_ACCOUNT_ADDRESS})`)
        .execute(stubWallet, { prepareChains: false });
    try {
      await read();
      expect(output.splice(0)).to.deep.equal(["7"]);
      session = "other";
      const outcome = await read().then(
        () => "ok",
        () => "refused",
      );
      expect(outcome).to.equal("refused");
      expect(output).to.deep.equal([]);
    } finally {
      rpc.stop(true);
    }
  });
  it("what a line is busy with reaches the page, and its end", async () => {
    const seen: unknown[] = [];
    await workerEvml
      .with({ onEntry: ({ id: _, ...entry }) => seen.push(entry) })
      .script("load declaring\nset $x @declaring:busy()")
      .execute(stubWallet, { prepareChains: false });
    expect(seen).to.deep.equal([
      {
        title: "Compiling",
        amount: { done: 1, total: 4 },
        state: "active",
        severity: "info",
        permanent: false,
      },
      { title: "Compiling", state: "done", severity: "info", permanent: false },
    ]);
  });

  it("what is printed comes once, as output where a host takes it and as an entry where not", async () => {
    const entries: Entry[] = [];
    const output: string[] = [];
    const script = 'print "hi :warning: there"';
    const hosts = {
      onEntry: (e: Entry) => entries.push(e),
      onOutput: (text: string) => output.push(text),
    };
    for (const host of [workerEvml, createEvml({ chainId: 100 })]) {
      const tag = host.with(hosts).script(script);
      await tag.execute(stubWallet, { prepareChains: false });
      expect(output.splice(0)).to.deep.equal(["hi :warning: there"]);
      expect(entries).to.deep.equal([]);
      const { onEntry } = hosts;
      await host
        .with({ onEntry, onOutput: undefined })
        .script(script)
        .execute(stubWallet, { prepareChains: false });
      expect(entries.splice(0).map((e) => e.title)).to.deep.equal([
        "hi :warning: there",
      ]);
    }
  }, 15_000);

  describe("error serialization", () => {
    it("round-trips error classes for instanceof checks", () => {
      const revert = deserializeError(
        serializeError(new RevertError("boom", "0xdeadbeef")),
      );
      expect(revert).to.be.instanceOf(RevertError);
      expect((revert as RevertError).revertData).to.equal("0xdeadbeef");

      expect(
        deserializeError(serializeError(new ExitSignal())),
      ).to.be.instanceOf(ExitSignal);
      expect(
        deserializeError(serializeError(new ErrorException("nope"))),
      ).to.be.instanceOf(ErrorException);

      const plain = deserializeError(serializeError(new TypeError("t")));
      expect(plain.name).to.equal("TypeError");
      expect(plain.message).to.equal("t");
      expect(plain).to.not.be.instanceOf(ErrorException);
    });

    it("rehydrates an ErrorException subclass as an ErrorException keeping its name", () => {
      const node = { name: "risky", loc: undefined } as any;
      const command = deserializeError(
        structuredClone(serializeError(new CommandError(node, "it refused"))),
      );
      expect(command).to.be.instanceOf(ErrorException);
      expect(command.name).to.equal("CommandError");
      expect(command.message).to.equal("risky(): it refused");

      const helper = deserializeError(
        structuredClone(
          serializeError(new HelperFunctionError(node, "it refused")),
        ),
      );
      expect(helper).to.be.instanceOf(ErrorException);
      expect(helper.name).to.equal("HelperFunctionError");
    });

    it("round-trips a DeclaredError directly, including bigint fields", () => {
      const declared = new DeclaredError(
        "Refused",
        "refused: not enough",
        { code: 9007199254740993n },
        "0xdeadbeef",
      );
      // The serialized form must itself survive structuredClone (what
      // Worker postMessage uses) before deserialization runs on the other
      // side of the boundary.
      const serialized = structuredClone(serializeError(declared));
      const revived = deserializeError(serialized);

      expect(revived).to.be.instanceOf(DeclaredError);
      const d = revived as DeclaredError;
      expect(d.errorName).to.equal("Refused");
      expect(d.message).to.equal("refused: not enough");
      expect(d.fields).to.deep.equal({ code: 9007199254740993n });
      expect(d.fields.code).to.equal(9007199254740993n);
      expect(d.revertData).to.equal("0xdeadbeef");
    });

    it("preserves a wrapped cause chain: HelperFunctionError over a DeclaredError", () => {
      const declared = new DeclaredError(
        "Refused",
        "the helper refused",
        { code: 3n },
        "0xabcdef01",
      );
      const node = { name: "refuse", loc: undefined } as any;
      const wrapper = new HelperFunctionError(node, "the helper refused");
      wrapper.cause = declared;

      const serialized = structuredClone(serializeError(wrapper));
      const revived = deserializeError(serialized);

      // The outer wrapper's own display name and message survive, and it
      // stays an `ErrorException` — only DeclaredError/RevertError/
      // ExitSignal get their exact class back, every other subclass comes
      // home as the base class wearing its own name.
      expect(revived).to.be.instanceOf(ErrorException);
      expect(revived.name).to.equal("HelperFunctionError");
      expect(revived.message).to.equal("@refuse(): the helper refused");

      const cause = (revived as Error).cause;
      expect(cause).to.be.instanceOf(DeclaredError);
      expect((cause as DeclaredError).errorName).to.equal("Refused");
      expect((cause as DeclaredError).fields).to.deep.equal({ code: 3n });
      expect((cause as DeclaredError).revertData).to.equal("0xabcdef01");
    });
  });

  it("transports smart plans to a host override with captures and exact calldata", async () => {
    let received: any;
    await workerEvml
      .with({ account: TEST_ACCOUNT_ADDRESS })
      .script(
        `batch !(\nexec ${TEST_ACCOUNT_ADDRESS} "f() returns (uint256)" -> [$x]\nexec ${TEST_ACCOUNT_ADDRESS} "g(uint256)" $x\nsend ${TEST_ACCOUNT_ADDRESS} --value 1\n)`,
      )
      .execute(stubWallet, {
        prepareChains: false,
        handlers: {
          smartBatch: async (action) => {
            received = action;
            return { logs: [] };
          },
        },
      });
    expect(received.type).to.equal("smartBatch");
    expect(received.plan.captures[0].name).to.equal("x");
    expect(received.plan.steps[2].action.value).to.equal(1n);
    expect(structuredClone(received)).to.deep.equal(received);
  });

  describe("execute via worker", () => {
    it("makes supplied input available in the worker without a wallet or host action", async () => {
      const output: string[] = [];
      const stdin = '{"nonce":"9007199254740993"}';
      await workerEvml
        .with({ stdin, onOutput: (text) => output.push(text) })
        .script("load http [@fetch]\nprint @fetch(stdin:)")
        .execute(undefined, {
          prepareChains: false,
          handlers: {
            terminal: async () => {
              throw new Error("Host actions forbidden");
            },
          },
        });
      expect(output).to.deep.equal([stdin]);
    });

    it("separates printed output across the worker bridge without a wallet", async () => {
      const logs: string[] = [];
      const output: string[] = [];
      await workerEvml
        .with({
          onLog: (text) => logs.push(text),
          onOutput: (text) => output.push(text),
        })
        .script('print "café 🚀"\nprint [1 2]\nprint ""')
        .execute(undefined, { prepareChains: false });
      expect(output).to.deep.equal([
        "café 🚀",
        "|  |  |\n| --- | --- |\n| 1 | 2 |",
        "",
      ]);
      expect(logs).to.deep.equal([]);
    });
    it("interprets in the worker and dispatches actions on this thread", async () => {
      const logs: string[] = [];
      const lines: (number | null)[] = [];
      const result = await workerEvml
        .with({ onLog: (m) => logs.push(m), onLine: (l) => lines.push(l) })
        .script(
          [
            "set $target 0x1111111111111111111111111111111111111111",
            'print "before"',
            "exec $target transfer(address,uint256) 0x2222222222222222222222222222222222222222 5",
          ].join("\n"),
        )
        .execute(stubWallet, {
          prepareChains: false,
          handlers: {
            transaction: async (action) => ({
              to: action.to,
              value: 42n,
            }),
          },
        });

      expect(result.exited).to.be.false;
      expect(result.executed.length).to.equal(1);
      const [{ action, result: handlerResult }] = result.executed;
      expect((action as { to?: string }).to).to.equal(
        "0x1111111111111111111111111111111111111111",
      );
      // bigints survive the main→worker→main round trip
      expect((handlerResult as { value: bigint }).value).to.equal(42n);
      expect(logs).to.include("before");
      expect(lines[lines.length - 1]).to.be.null;
      // Cold worker spawn can exceed the 5s default under parallel turbo load.
    }, 15_000);

    it("a module action crosses the worker and is sent by this thread's module", async () => {
      probeSent.length = 0;
      const result = await workerEvml
        .with({ modules: [Probe] })
        .script("load probe\nprobe:ping 7")
        .execute(stubWallet, { prepareChains: false });
      expect(probeSent.length).to.equal(1);
      // the bigint in the action's data survives the structured clone
      expect(probeSent[0]!.data.n).to.equal(7n);
      expect(probeSent[0]!.description.title).to.equal("Ping 7");
      expect(
        (result.executed[0]!.result as { transactionHash: string })
          .transactionHash,
      ).to.equal(PROBE_HASH);
    }, 15_000);

    it("tells the worker where a held action stands", async () => {
      const snapshots: Entry[] = [];
      await workerEvml
        .with({ onEntry: (s) => snapshots.push(s) })
        .script(
          "exec 0x1111111111111111111111111111111111111111 transfer(address,uint256) 0x2222222222222222222222222222222222222222 5",
        )
        .execute(stubWallet, {
          prepareChains: false,
          handlers: {
            transaction: async (_action, ctx) => {
              ctx.onStatus?.("paused");
              ctx.onStatus?.("declined");
              ctx.onStatus?.("waiting");
              return { status: "success", blockNumber: 1n };
            },
          },
        });
      expect(snapshots.map((s) => s.detail)).to.deep.equal([
        "Waiting for wallet…",
        "Paused",
        "Declined in wallet",
        "Waiting for wallet…",
        "Confirmed in block 1",
      ]);
      expect(snapshots.slice(0, 4).every((s) => s.state === "active")).to.be
        .true;
    }, 15_000);

    it("streams the transaction box and the sent hash across the worker", async () => {
      const snapshots: Entry[] = [];
      const logs: string[] = [];
      await workerEvml
        .with({
          onEntry: (s) => snapshots.push(s),
          onLog: (line) => logs.push(line),
        })
        .script(
          "exec 0x1111111111111111111111111111111111111111 transfer(address,uint256) 0x2222222222222222222222222222222222222222 5",
        )
        .execute(stubWallet, {
          prepareChains: false,
          handlers: {
            transaction: async (_action, ctx) => {
              ctx.onSent?.(`0x${"ab".repeat(32)}`);
              return { status: "success", blockNumber: 12n };
            },
          },
        });
      const details = snapshots.map((s) => s.detail);
      expect(details).to.deep.equal([
        "Waiting for wallet…",
        `Sent [0x${"ab".repeat(32)}](https://gnosisscan.io/tx/0x${"ab".repeat(32)})`,
        "Confirmed in block 12",
      ]);
      expect(snapshots.at(-1)!.state).to.equal("done");
      expect(logs).to.include(
        "Call transfer on 0x1111111111111111111111111111111111111111: Confirmed in block 12",
      );
      // Hosts that only print (the CLI) still get the full hash.
      expect(logs.join("\n")).to.include(`0x${"ab".repeat(32)}`);
      expect(logs.some((m) => m.includes("Transaction confirmed"))).to.be.false;
    }, 15_000);

    it("marks a wallet rejection on the transaction box across the worker", async () => {
      const snapshots: Entry[] = [];
      try {
        await workerEvml
          .with({ onEntry: (s) => snapshots.push(s) })
          .script(
            "exec 0x1111111111111111111111111111111111111111 transfer(address,uint256) 0x2222222222222222222222222222222222222222 5",
          )
          .execute(stubWallet, {
            prepareChains: false,
            handlers: {
              transaction: async () => {
                throw Object.assign(new Error("User denied"), { code: 4001 });
              },
            },
          });
        expect.fail("should have thrown");
      } catch (err) {
        expect((err as Error).message).to.match(/User denied/);
      }
      expect(snapshots.at(-1)).to.deep.include({
        state: "failed",
        detail: "Rejected in wallet",
      });
    }, 15_000);

    it("ends a pending transaction box as cancelled when the run is cancelled", async () => {
      const snapshots: Entry[] = [];
      const controller = new AbortController();
      let sending!: () => void;
      const started = new Promise<void>((r) => {
        sending = r;
      });
      const run = workerEvml
        .with({ onEntry: (s) => snapshots.push(s) })
        .script(
          "exec 0x1111111111111111111111111111111111111111 transfer(address,uint256) 0x2222222222222222222222222222222222222222 5",
        )
        .execute(stubWallet, {
          prepareChains: false,
          signal: controller.signal,
          handlers: {
            transaction: () => {
              sending();
              return new Promise(() => {});
            },
          },
        });
      await started;
      controller.abort();
      try {
        await run;
        expect.fail("should have thrown");
      } catch (err) {
        expect((err as Error).message).to.equal("Execution cancelled");
      }
      expect(snapshots.at(-1)).to.deep.include({
        state: "stopped",
        detail: "Cancelled",
      });
    }, 15_000);

    it("propagates script errors from the worker", async () => {
      try {
        await workerEvml
          .script("notarealcommand foo")
          .execute(stubWallet, { prepareChains: false });
        expect.fail("should have thrown");
      } catch (err) {
        expect((err as Error).message).to.match(/notarealcommand/);
      }
    });

    it("propagates an uncaptured declared refusal with its wrapper and declared cause", async () => {
      // Exercises the actual interpreter wrapper path: `load declaring` ->
      // @declaring:refuse -> HelperFunctionError(DeclaredError) -> real
      // worker postMessage (structured clone) -> deserializeError here.
      try {
        await workerEvml
          .script("load declaring\nset $x @declaring:refuse")
          .execute(stubWallet, { prepareChains: false });
        expect.fail("should have thrown");
      } catch (err) {
        expect((err as Error).name).to.equal("HelperFunctionError");
        expect((err as Error).message).to.match(
          /^@refuse\(.*\): refused across the worker/,
        );
        const cause = (err as Error).cause;
        expect(cause).to.be.instanceOf(DeclaredError);
        expect((cause as DeclaredError).errorName).to.equal("Refused");
        expect((cause as DeclaredError).fields).to.deep.equal({
          code: 9007199254740993n,
        });
      }
    });

    it("reports a clean stop when the script exits", async () => {
      const result = await workerEvml
        .script('print "before"\nexit\nprint "after"')
        .execute(stubWallet, { prepareChains: false });
      expect(result.exited).to.be.true;
    });

    it("rejects immediately when the signal is already aborted", async () => {
      const controller = new AbortController();
      controller.abort();
      try {
        await workerEvml.script("print 1").execute(stubWallet, {
          prepareChains: false,
          signal: controller.signal,
        });
        expect.fail("should have thrown");
      } catch (err) {
        expect((err as Error).message).to.equal("Execution cancelled");
      }
    });
  });

  describe("simulate via worker", () => {
    it("routes simulate requests and surfaces worker-side errors", async () => {
      // The fixture tag has no sim module registered, so the run must
      // reject with simulateScript's own error — proving the simulate
      // message reached the worker and its failure crossed back.
      try {
        await workerEvml.script("print 1").simulate();
        expect.fail("should have thrown");
      } catch (err) {
        expect((err as Error).message).to.match(/needs the sim module/);
      }
    });
  });

  describe("hard kill", () => {
    it("terminate() rejects runs pending on an unresponsive worker", async () => {
      const silent = createWorkerEvml(() => {
        return new Worker(
          new URL("./fixtures/silent-worker.ts", import.meta.url).href,
        );
      });
      const pending = silent
        .script("print 1")
        .execute(stubWallet, { prepareChains: false });
      // Give the run a beat to enqueue before killing the worker.
      await new Promise((resolve) => setTimeout(resolve, 50));
      silent.terminate();
      try {
        await pending;
        expect.fail("should have thrown");
      } catch (err) {
        expect((err as Error).message).to.equal("Execution cancelled");
      }
    });
  });
});
