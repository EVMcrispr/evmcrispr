import { describe, it } from "bun:test";
import type { Module } from "@evmcrispr/sdk";
import { readPhrase, silentReport } from "@evmcrispr/sdk/host";
import { expect } from "@evmcrispr/test-utils";
import { zeroAddress } from "viem";
import { enforceFindings, type SafeFinding } from "../../src/utils/assess";
import { logSafeSignable } from "../../src/utils/sign";
import {
  contentMessageSignable,
  transactionSignable,
} from "../../src/utils/signables";

const SAFE = "0x1111111111111111111111111111111111111111";

describe("Safe transaction output", () => {
  it("logs nothing for a transaction: its status box shows it", () => {
    const lines: string[] = [];
    logSafeSignable(
      { ...silentReport, exact: (_, text) => lines.push(text) },
      transactionSignable(100, SAFE, {
        to: SAFE,
        value: 0n,
        data: "0x",
        operation: 0,
        safeTxGas: 0n,
        baseGas: 0n,
        gasPrice: 0n,
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: 0n,
      }),
    );
    expect(lines).to.deep.equal([]);
  });

  it("shows a message to the letter, with its hashes", () => {
    const said: [string, string][] = [];
    const text = "I agree to [the terms](https://example.org)\n<b>*now*</b>";
    logSafeSignable(
      {
        ...silentReport,
        exact: (title, exact) =>
          said.push([readPhrase(title, {} as Module) as string, exact]),
      },
      contentMessageSignable(100, SAFE, text),
    );
    const [[title, exact]] = said;
    expect(title).to.equal(`Safe message (safe ${SAFE}, chain Gnosis)`);
    expect(exact).to.include(`Text:             ${JSON.stringify(text)}`);
    expect(exact.match(/^\w+ hash: +0x[0-9a-f]{64}$/gim)).to.have.length(3);
  });

  it("reports a blocking finding only as the refusal error", () => {
    const findings: SafeFinding[] = [
      {
        check: "unverified-call",
        severity: "notice",
        path: "calls[0]",
        message: "call to an unverified contract",
      },
      {
        check: "delegatecall",
        severity: "block",
        path: "calls[1]",
        message: "delegatecall to an unknown contract",
      },
    ];
    expect(() => enforceFindings(findings, {}, "safe:propose")).to.throw(
      "safe:propose refused:\n- calls[1]: delegatecall to an unknown contract",
    );
  });
});
