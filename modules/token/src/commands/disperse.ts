import {
  defineCommand,
  ErrorException,
  encodeAction,
  isTagged,
  phrase,
  tokenAmount,
  tokenSymbol,
  unwrap,
  type Value,
} from "@evmcrispr/sdk";
import {
  assertSmartComparison,
  forEachSmartArray,
  getSmartCompileContext,
  isRuntimeValue,
  smartArrayLength,
  smartIterationLimit,
  smartValueElement,
  snapshotSmartValue,
} from "@evmcrispr/sdk/onchain";
import { isAddress } from "viem";
import type Token from "..";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "disperse",
  description:
    "Transfer a token to multiple recipients, encoding one transfer per recipient.",
  args: [
    {
      name: "token",
      runtime: true,
      snapshot: true,
      type: "address",
      description: "Token address",
    },
    {
      name: "recipients",
      runtime: true,
      type: "array",
      description: "Recipient addresses",
    },
    {
      name: "amounts",
      runtime: true,
      type: ["array", "number"],
      description:
        "Per-recipient amounts in token units (wei), or a single amount sent to every recipient",
    },
  ],
  opts: [
    {
      name: "max-recipients",
      type: "number",
      description:
        "Maximum recipients for a runtime array (default 32, at most 256); exceeding it reverts the batch",
    },
  ],
  async run(
    module: Token,
    { token: tokenArg, recipients, amounts: inputAmounts },
    { opts, node, report },
  ) {
    const token = unwrap(tokenArg);
    let amounts: Value = inputAmounts;

    if (isRuntimeValue(recipients) && recipients.abiType.type === "address[]") {
      const count = smartArrayLength(module, recipients);
      await assertSmartComparison(
        module,
        count,
        ">",
        0n,
        "disperse recipients must not be empty",
      );
      const arrayAmounts =
        isRuntimeValue(inputAmounts) &&
        /\[\d*\]$/.test(inputAmounts.abiType.type);
      let limit = smartIterationLimit(opts["max-recipients"]);
      if (arrayAmounts || Array.isArray(inputAmounts)) {
        const n = Array.isArray(inputAmounts)
          ? BigInt(inputAmounts.length)
          : smartArrayLength(module, inputAmounts);
        // A fixed-size live array has no element beyond its ABI length,
        // even in a branch the length check will skip at execution.
        if (typeof n === "bigint") limit = Math.min(Number(n), limit);
        await assertSmartComparison(
          module,
          count,
          ">=",
          n,
          "disperse amounts length does not match recipients",
        );
        await assertSmartComparison(
          module,
          count,
          "<=",
          n,
          "disperse amounts length does not match recipients",
        );
      }
      const state =
        getSmartCompileContext(module)!.interpreters.batchContext!.smartState!;
      await forEachSmartArray(
        module,
        recipients,
        limit,
        async ([to, amount]) => {
          await state.append(module, node, {
            actions: [
              encodeAction(token, "transfer(address,uint256)", [to, amount]),
            ],
          });
        },
        async (to, i) => [
          to,
          await snapshotSmartValue(
            module,
            arrayAmounts
              ? smartValueElement(module, inputAmounts, i)
              : Array.isArray(inputAmounts)
                ? inputAmounts[i]
                : inputAmounts,
          ),
        ],
      );
      return;
    }
    if (isRuntimeValue(recipients)) {
      const length = recipients.abiType.type.match(/^address\[(\d+)\]$/)?.[1];
      if (length) {
        smartIterationLimit(opts["max-recipients"], Number(length));
        const source = recipients;
        recipients = Array.from({ length: Number(length) }, (_, i) =>
          smartValueElement(module, source, i),
        );
      }
    }
    if (!Array.isArray(recipients))
      throw new ErrorException(
        "disperse requires a build-time recipient list; its elements may be runtime addresses",
      );
    if (!recipients.length)
      throw new ErrorException("<recipients> must not be empty");
    const addresses = recipients.map((recipient) => {
      if (isRuntimeValue(recipient)) {
        if (recipient.abiType.type === "address") return recipient;
      } else if (
        isTagged(recipient) &&
        recipient.kind === "Address" &&
        isAddress(recipient.value)
      ) {
        return recipient.value;
      }
      throw new ErrorException(
        `<recipients> must contain addresses, got ${isRuntimeValue(recipient) ? recipient.abiType.type : recipient}`,
      );
    });
    const recipientList: typeof addresses = await snapshotSmartValue(
      module,
      addresses,
    );

    if (isRuntimeValue(amounts) && /\[\d*\]$/.test(amounts.abiType.type)) {
      const length = smartArrayLength(module, amounts);
      await assertSmartComparison(
        module,
        length,
        ">=",
        BigInt(recipientList.length),
        "disperse amounts length does not match recipients",
      );
      await assertSmartComparison(
        module,
        length,
        "<=",
        BigInt(recipientList.length),
        "disperse amounts length does not match recipients",
      );
      const source = amounts;
      amounts = Array.from({ length: recipientList.length }, (_, i) =>
        smartValueElement(module, source, i),
      );
    }
    const amountList = (await snapshotSmartValue(
      module,
      Array.isArray(amounts) ? amounts : recipientList.map(() => amounts),
    )) as unknown[];
    if (amountList.length !== recipientList.length) {
      throw new ErrorException(
        `<amounts> length (${amountList.length}) does not match <recipients> length (${recipientList.length})`,
      );
    }

    const count = recipientList.length;
    const task = report.task(
      phrase("Send $token to $count account$plural", {
        token: tokenSymbol(token),
        count,
        plural: count === 1 ? "" : "s",
      }),
    );
    recipientList.forEach((to, i) => {
      task.send(
        phrase("transfer $amount to $account", {
          amount: tokenAmount(token, amountList[i]),
          account: to,
        }),
        encodeAction(token, "transfer(address,uint256)", [to, amountList[i]]),
        { noun: "transfer" },
      );
    });
    return task;
  },
});
