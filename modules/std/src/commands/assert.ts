import type { Node } from "@evmcrispr/sdk";
import {
  assertionBrackets,
  assertionForm,
  asWritten,
  defineCommand,
  ErrorException,
  isComparison,
  phrase,
} from "@evmcrispr/sdk";

import {
  ASSERT_WRAP_HINT,
  type AssertionCheck,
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
  description:
    "Check a condition, written in brackets: `assert [$a == $b]`. It is known now or read on-chain.",
  args: [
    {
      name: "call",
      runtime: true,
      type: "expression",
      description:
        "The condition, in brackets: `[$a == $b]`, with `==`, `!=`, `>`, `<`, `>=`, `<=`, `and`, `or`, `xor` and `not`. Or a boolean by itself",
    },
    {
      name: "operator",
      type: "string",
      optional: true,
      description:
        "The message when it fails. Without brackets, the comparison operator",
    },
    {
      name: "expected",
      runtime: true,
      type: "expression",
      optional: true,
      description: "Without brackets, the other side of the comparison",
    },
    {
      name: "message",
      type: "string",
      optional: true,
      description: "Without brackets, the message when it fails",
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
      description:
        "With `~=`, without brackets: now `assert @near!($a $b <delta>)`",
    },
  ],
  async run(
    module: Std,
    { call, operator: operatorArg, expected, message: messageArg, extra },
    { opts, interpreters, report },
  ) {
    // After a condition comes its message; a comparison without brackets has
    // its operator there.
    const second = operatorArg?.value;
    const compares = isComparison(second);
    if ((Array.isArray(extra) && extra.length > 0) || (expected && !compares))
      throw new ErrorException(ASSERT_WRAP_HINT);

    const delta = opts.delta as Node | undefined;
    const message = compares ? messageArg?.value : second;
    const held = assertionBrackets(call as Node, second);
    const form = held
      ? assertionForm(held)
      : compares && expected
        ? { left: call as Node, operator: second, right: expected as Node }
        : undefined;
    const check: AssertionCheck = {
      ...(!form
        ? { call: call as Node, operator: compares ? second : undefined }
        : "tokens" in form
          ? form
          : { call: form.left, operator: form.operator, expected: form.right }),
      message: message as string | undefined,
      delta,
    };
    // The SDK decides whether this check needs an action.
    const ctx = defaultCompileCtx(module, interpreters);
    const compiled = await prepareAssertion(ctx, check);

    const text = assertionText(module, [
      ...(held ?? [call as Node, second && compares ? second : undefined]),
      held ? undefined : (expected as Node | undefined),
      delta ? "--delta" : undefined,
      delta,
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
