import "../../setup";
import { test } from "bun:test";
import { expect, getPublicClient } from "@evmcrispr/test-utils";
import { preparingExpression } from "@evmcrispr/test-utils/evml";
import { compileExpression } from "@evmcrispr/test-utils/onchain";

const VAULT = "0x00000000000000000000000000000000000d0601";
const A = `0x${"11".repeat(20)}`;
const B = `0x${"22".repeat(20)}`;

const compiled = async (expression: string) =>
  (await compileExpression(`@vault:${expression}`, { module: "vault" }))
    .operand;

test("an on-chain face takes its arguments by name, in any order", async () => {
  const positional = await compiled(`isOperator!(${VAULT} ${A} ${B})`);
  for (const args of [
    `${VAULT} operator:${A} controller:${B}`,
    `${VAULT} controller:${B} operator:${A}`,
    `controller:${B} operator:${A} vault:${VAULT}`,
  ])
    expect(await compiled(`isOperator!(${args})`), args).to.deep.equal(
      positional,
    );
  // One left out before another that is given takes its default.
  expect(
    await compiled(`claimableDeposit!(${VAULT} requestId:5)`),
  ).to.deep.equal(await compiled(`claimableDeposit!(${VAULT} @me 5)`));
});

test("an on-chain face refuses arguments its definition does not have", async () => {
  const refusal = (args: string) =>
    compiled(`asset!(${args})`).then(
      () => "compiled",
      (err: Error) => err.message,
    );
  expect(await refusal("")).to.include("Expected 1 argument, but got 0");
  expect(await refusal(`${VAULT} 5`)).to.include("but got 2");
  expect(await refusal(`${VAULT} nope:5`)).to.include(
    'unknown named argument "nope:"',
  );
});

test("both faces refuse an amount the vault cannot take", async () => {
  const run = (expression: string) =>
    preparingExpression(expression, getPublicClient(), "vault")
      .then(([interpret]) => interpret())
      .then(
        () => "accepted",
        (err: Error) => err.message,
      );
  const face = (amount: string) => `convertToAssets(${VAULT} ${amount})`;
  const negative = "error when encoding convertToAssets call";
  expect(await run(`@vault:${face("-1")}`)).to.include(negative);
  expect(
    await compiled(`convertToAssets!(${VAULT} -1)`).catch((e) => e.message),
  ).to.include(negative);
  expect(await run(`@vault:${face("1.5")}`)).to.include("takes a whole number");
});
