import { describe, expect, it } from "bun:test";
import {
  type Action,
  ExitSignal,
  isSmartBatchAction,
  RevertError,
} from "@evmcrispr/sdk";
import { custom } from "viem";
import cases from "../../../../../docs/evml/conformance.json";
import { Interpreter, ModuleRegistry, parseScript } from "../../../src";

// Compare portable observations. Plans contain random storage salts and
// assertion compilation carries extra metadata for the run console.
function observation(action: Action) {
  if (isSmartBatchAction(action)) {
    return {
      type: action.type,
      steps: action.plan.steps.length,
      captures: action.plan.captures.map(({ name, step, word, type }) => ({
        name,
        step,
        word,
        type: type.type,
      })),
    };
  }
  if ("compiled" in action && "readOnly" in action)
    return { type: "assert", readOnly: action.readOnly };
  return JSON.parse(
    JSON.stringify(action, (_, value) =>
      typeof value === "bigint" ? String(value) : value,
    ),
  );
}

describe("EVML conformance", () => {
  for (const { source, body } of cases.parse) {
    it(`parses ${source}`, () => {
      const { ast, errors } = parseScript(source);
      expect(errors).toEqual([]);
      expect(
        JSON.parse(
          JSON.stringify(ast.body, (k, v) => (k === "loc" ? undefined : v)),
        ),
      ).toEqual(body);
    });
  }
  for (const source of cases.syntaxErrors) {
    it(`rejects syntax ${source}`, () => {
      expect(parseScript(source).errors.length).toBeGreaterThan(0);
    });
  }
  for (const {
    source,
    output,
    error,
    exit,
    actions,
    receipts,
    reads = [],
  } of cases.runs) {
    it(source, async () => {
      expect(parseScript(source).errors).toEqual([]);
      const printed: string[] = [];
      const sent: Action[] = [];
      const calls: unknown[] = [];
      const interpreter = new Interpreter(new ModuleRegistry(), {
        account: cases.account as `0x${string}`,
        onOutput: (text) => printed.push(text),
        transports: {
          1: custom({
            request: async ({ method, params }) => {
              if (method === "eth_chainId") return "0x1";
              // Hash-only fixtures leave receipt collection to the interpreter.
              if (
                method === "eth_getTransactionReceipt" &&
                receipts?.some(
                  (receipt) =>
                    "transactionHash" in receipt &&
                    receipt.transactionHash === params?.[0],
                )
              )
                return {
                  transactionHash: params?.[0],
                  blockNumber: "0x10",
                  status: "0x1",
                  logs: [],
                };
              if (method === "eth_getBlockByNumber")
                return {
                  number: "0x10",
                  hash: `0x${"ab".repeat(32)}`,
                  timestamp: "0x65000000",
                };
              if (method === "eth_call" && calls.length < reads.length) {
                calls.push(params);
                return reads[calls.length - 1].result;
              }
              throw new Error(`Unexpected RPC call: ${method}`);
            },
          }),
        },
      });
      const run = interpreter.interpret(
        source,
        receipts
          ? async (action) => {
              sent.push(action);
              const receipt = receipts[sent.length - 1];
              if (!receipt) throw new Error("Missing fixture receipt");
              if ("revertData" in receipt)
                throw new RevertError(
                  "Reverted",
                  receipt.revertData as `0x${string}`,
                );
              return receipt;
            }
          : undefined,
      );
      if (error) {
        await expect(run).rejects.toThrow(error);
      } else if (exit) {
        await expect(run).rejects.toBeInstanceOf(ExitSignal);
      } else {
        const planned = await run;
        if (!receipts) expect(planned.map(observation)).toEqual(actions ?? []);
      }
      if (receipts) {
        expect(sent).toHaveLength(receipts.length);
        expect(sent.map(observation)).toEqual(actions ?? []);
      }
      expect(calls).toEqual(
        reads.map(({ to, data }) => [
          { to, data },
          { blockHash: `0x${"ab".repeat(32)}`, requireCanonical: true },
        ]),
      );
      expect(printed).toEqual(output ?? []);
    });
  }
});
