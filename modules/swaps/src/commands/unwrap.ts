import {
  chainLabel,
  defineCommand,
  ErrorNotFound,
  encodeAction,
  Num,
  words,
} from "@evmcrispr/sdk";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import type Swaps from "..";
import { WRAPPED_NATIVE } from "../addresses";

export default defineCommand<Swaps>({
  smartSupport: { kind: "runtime" },
  name: "unwrap",
  description:
    "Unwrap the canonical wrapped-native token back into the native token (WETH to ETH, WXDAI to xDAI...).",
  args: [
    {
      name: "amount",
      runtime: true,
      type: "number",
      description: "Wrapped amount to unwrap, in base units (wei)",
    },
  ],
  async run(module, { amount }, { report }) {
    const chainId = await module.getChainId();
    const wrapped = WRAPPED_NATIVE[chainId];
    if (!wrapped) {
      throw new ErrorNotFound(
        `no wrapped-native token known for ${chainLabel(chainId)}`,
      );
    }
    return report
      .task(
        words`Unwrap ${words.amount(wrapped, isRuntimeValue(amount) ? amount : Num(amount))}`,
      )
      .send(
        "unwrap",
        encodeAction(wrapped, "withdraw(uint256)", [
          isRuntimeValue(amount) ? amount : Num(amount),
        ]),
        { noun: "unwrap" },
      );
  },
});
