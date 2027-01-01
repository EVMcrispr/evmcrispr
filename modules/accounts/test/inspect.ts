import { expect } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import type { Address, Transport } from "viem";
import Http from "../../http/src";
import Accounts from "../src";

export async function inspect(
  address: Address,
  transport: Transport,
  validator?: Address,
) {
  const output: string[] = [];
  const logs: string[] = [];
  const interpreter = new Interpreter(
    createEvml().use(Accounts, Http).registry,
    {
      chainId: 1,
      transports: { 1: transport },
      onOutput: (s) => output.push(s),
      onLog: (s) => logs.push(s),
    },
  );
  const actions = await interpreter.interpret(
    `load accounts
load http
set $report @accounts:inspect(${address}${validator ? ` ${validator}` : ""})
print $report
print @http:json($report family)`,
  );
  expect(actions).toEqual([]);
  expect(logs).toEqual([]);
  expect(output).toHaveLength(2);
  const report = JSON.parse(output[0]);
  expect(output[0]).toBe(JSON.stringify(report, null, 2));
  expect(output[1]).toBe(report.family ?? "null");
  return report;
}
