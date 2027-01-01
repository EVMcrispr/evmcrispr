import type { Node } from "@evmcrispr/sdk";
import {
  asWritten,
  defineCommand,
  ErrorException,
  phrase,
} from "@evmcrispr/sdk";

import {
  ASSERT_WRAP_HINT,
  assertionAction,
  defaultCompileCtx,
  prepareAssertion,
} from "@evmcrispr/sdk/onchain/compiler";
import type Std from "..";

/** The comparison as the script writes it, on one line; undefined when a
 *  part of it was not written (an argument filled in by a caller). */
function assertionText(
  module: Std,
  parts: (Node | string | undefined)[],
): string | undefined {
  const texts = parts
    .filter((part) => part !== undefined)
    .map((part) =>
      typeof part === "string" ? part : module.context.textOf?.(part),
    );
  return texts.every((text) => text)
    ? texts.join(" ").replace(/\s+/g, " ")
    : undefined;
}

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "assert",
  description: "Check value equality or an on-chain condition.",
  args: [
    {
      name: "call",
      runtime: true,
      type: "expression",
      description:
        "A value, list, `::!` read or on-chain helper, e.g. `@token(WETH)::!{balanceOf(address)(uint256) @me}` or `@calc!(@balance!(ETH @me) + 1e18)`",
    },
    {
      name: "operator",
      type: "string",
      optional: true,
      description: "Comparison operator: ==, !=, >, <, >=, <=, ~=",
    },
    {
      name: "expected",
      runtime: true,
      type: "expression",
      optional: true,
      description: "A value, list, `::!` read or on-chain helper",
    },
    {
      name: "message",
      type: "string",
      optional: true,
      description: "Message when the assertion fails",
    },
    {
      name: "extra",
      type: "any",
      rest: true,
      optional: true,
      description:
        "(invalid) trailing tokens — infix expressions must be wrapped in @calc!/@bool!",
    },
  ],
  opts: [
    {
      name: "delta",
      type: "expression",
      runtime: true,
      description: "Allowed delta for the ~= (approximate) operator",
    },
  ],
  async run(
    module: Std,
    { call, operator: operatorArg, expected, message: messageArg, extra },
    { opts, interpreters, report },
  ) {
    const operator = operatorArg?.value;
    const message = messageArg?.value;

    if (Array.isArray(extra) && extra.length > 0) {
      throw new ErrorException(ASSERT_WRAP_HINT);
    }
    // The SDK decides whether this check needs an action.
    const ctx = defaultCompileCtx(module, interpreters);
    const compiled = await prepareAssertion(ctx, {
      call: call as Node,
      operator: operator as string | undefined,
      expected: expected as Node | undefined,
      message: message as string | undefined,
      delta: opts.delta as Node | undefined,
    });

    const text = assertionText(module, [
      call as Node,
      operator as string | undefined,
      expected as Node | undefined,
      opts.delta ? "--delta" : undefined,
      opts.delta as Node | undefined,
    ]);
    if (typeof compiled === "boolean") {
      const label = text ?? "Assertion";
      const check = async () => {
        if (!compiled)
          throw new ErrorException(
            message ? String(message) : `Assertion failed: ${label}`,
          );
      };
      if (module.context.checkAssertion)
        await module.context.checkAssertion(label, check);
      else await check();
      return;
    }
    const action = assertionAction(compiled);
    // Checked by itself it has a line, with these words, in the entry of the
    // run's assertions; one that needs a transaction is a task like any other.
    return report
      .task(
        text
          ? phrase("Check $text", { text: asWritten(text) })
          : "Check an assertion",
      )
      .send(
        text ? asWritten(text) : phrase("A check on $to", { to: action.to }),
        action,
        { noun: "assertion" },
      );
  },
});
