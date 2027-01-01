import { afterAll, describe, expect, it } from "bun:test";
import type { Action } from "@evmcrispr/sdk";
import {
  ErrorException,
  ProjectionError,
  rethrowUnanswered,
} from "@evmcrispr/sdk";
import { failureDiagnostic } from "@evmcrispr/sdk/host";
import { createWorkerEvml } from "../../../src/worker/client";
import { deserializeError, serializeError } from "../../../src/worker/protocol";
import { projecting } from "./fixtures/projecting";

/**
 * A read that the state of the earlier transactions cannot answer is not an
 * empty answer: the run stops there, whatever the code that read it does, and
 * says which transaction and which line.
 */

const TARGET = "0x000000000000000000000000000000000000dEaD";
const SCRIPT = `load stub
exec ${TARGET} "first()"
# The next one looks up a name it can do without.
stub:decorated
exec ${TARGET} "later()"`;

const workerEvml = createWorkerEvml(
  () =>
    new Worker(
      new URL("./fixtures/projecting-worker.ts", import.meta.url).href,
    ),
  { chainId: 1, account: TARGET },
);
afterAll(() => workerEvml.terminate());

const failure = (run: Promise<unknown>) =>
  run.then(
    () => undefined,
    (error: unknown) => error,
  );

describe("a read that the projected state cannot answer", () => {
  it("stops a command that took it for an empty answer, before anything else is sent", async () => {
    const sent: Action[] = [];
    const error = await failure(
      projecting()
        .script(SCRIPT)
        .interpret({
          onAction: async (action) => {
            sent.push(action);
            return { status: "success", blockNumber: 1n };
          },
        }),
    );
    expect(sent).toHaveLength(1);
    expect(failureDiagnostic(error)).toEqual({
      reason: "missing-capability",
      message: "stub-vm cannot read eth_call here. Use anvil",
      operation: "eth_call",
      backend: "stub-vm",
      chainId: 1,
      action: { line: 2, col: 0 },
      read: { line: 4, col: 0 },
    });
    expect((error as Error).message).toContain(
      "stub-vm cannot read eth_call here. Use anvil. Line 4 reads the state after line 2",
    );
  });

  it("cannot be captured as a refusal of the line", async () => {
    const error = await failure(
      projecting()
        .script(SCRIPT.replace("stub:decorated", "stub:refusing =?!> $refused"))
        .interpret({ onAction: async () => ({ status: "success" }) }),
    );
    expect(failureDiagnostic(error)?.reason).toBe("missing-capability");
  });

  for (const capture of ["=?!> $r", "=!> $r"])
    it(`cannot be captured with ${capture} when the command itself raises it`, async () => {
      const sent: Action[] = [];
      const error = await failure(
        projecting()
          .script(`load stub\nstub:direct ${capture}\nexec ${TARGET} "later()"`)
          .interpret({
            onAction: async (action) => {
              sent.push(action);
              return { status: "success" };
            },
          }),
      );
      expect(failureDiagnostic(error)).toMatchObject({
        reason: "route",
        read: { line: 2, col: 0 },
      });
      expect(sent).toEqual([]);
    });

  it("stops a run that reads through the client of a fork", async () => {
    const error = await failure(
      projecting()
        .script("load stub\nstub:fork\nstub:decorated\nprint 1")
        .interpret({ onAction: async () => ({ status: "success" }) }),
    );
    expect(failureDiagnostic(error)?.read).toEqual({ line: 3, col: 0 });
  });

  it("blames no action of another chain", async () => {
    const error = await failure(
      projecting()
        .script(
          `load stub\nexec ${TARGET} "first()"\nswitch 100\nstub:decorated`,
        )
        .interpret({
          onAction: async () => ({ status: "success", blockNumber: 1n }),
        }),
    );
    expect(failureDiagnostic(error)?.read).toEqual({ line: 4, col: 0 });
    expect(failureDiagnostic(error)?.action).toBeUndefined();
  });

  it("leaves an answered view that reverts to its fallback", async () => {
    const sent: Action[] = [];
    await projecting({ reverts: true })
      .script(SCRIPT)
      .interpret({
        onAction: async (action) => {
          sent.push(action);
          return { status: "success", blockNumber: 1n };
        },
      });
    expect(sent).toHaveLength(2);
  });

  it("says the same from a worker, and sends nothing after it", async () => {
    const sent: Action[] = [];
    const error = await failure(
      workerEvml
        .script(SCRIPT)
        .execute({ account: { address: TARGET } } as never, {
          prepareChains: false,
          handlers: {
            transaction: async (action: Action) => {
              sent.push(action);
              return { status: "success", blockNumber: 1n } as never;
            },
          },
        }),
    );
    const here = await failure(
      projecting()
        .script(SCRIPT)
        .interpret({ onAction: async () => ({ status: "success" }) }),
    );
    expect(sent).toHaveLength(1);
    expect(failureDiagnostic(error)).toEqual(failureDiagnostic(here)!);
    expect((error as Error).message).toBe((here as Error).message);
  });
});

describe("ProjectionError", () => {
  const error = new ProjectionError("revm cannot trace. Use anvil", {
    reason: "missing-capability",
    operation: "trace",
    backend: "revm",
    chainId: 100,
  });

  it("is never taken for a contract that refused", () => {
    expect(() => rethrowUnanswered(error)).toThrow(error);
    const wrapped = Object.assign(new Error("execution reverted"), {
      cause: error,
    });
    expect(() => rethrowUnanswered(wrapped)).toThrow(error);
  });

  it("crosses a worker inside its causes, and only with what it declares", () => {
    const secret = Object.assign(error, { client: { key: "0xsecret" } });
    const outer = new ErrorException("exec(4:0): failed");
    outer.cause = secret;
    const wire = structuredClone(serializeError(outer));
    expect(JSON.stringify(wire)).not.toContain("0xsecret");
    const back = deserializeError(wire);
    expect(back.cause).toBeInstanceOf(ProjectionError);
    expect(failureDiagnostic(back)).toEqual(failureDiagnostic(outer)!);
  });

  it("keeps the code an error was given, and not an endless text", () => {
    const back = deserializeError(
      serializeError(new ErrorException("no", { code: "NoRoute" })),
    );
    expect((back as unknown as { code: string }).code).toBe("NoRoute");
    const long = new ProjectionError("x".repeat(10_000), { reason: "route" });
    expect(serializeError(long).diagnostic!.message.length).toBeLessThan(2_100);
  });
});
