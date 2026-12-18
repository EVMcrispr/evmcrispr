import type { Action, CommandReport, Said, Task } from "@evmcrispr/sdk";
import { words } from "@evmcrispr/sdk";
import { isAddress } from "viem";

/** A command's one transaction: "Accept the ownership of 0x…". The address
 *  is left out when only the chain knows it, in a smart batch. */
export const named = <N extends string>(
  report: CommandReport,
  action: Action,
  title: string,
  about: unknown,
  { does, noun }: { does: string; noun: Said<N> },
): Task =>
  report
    .task(
      typeof about === "string" && isAddress(about)
        ? words`${title} ${about}`
        : words`${title.replace(/ \\w+$/, "")}`,
    )
    .send(words`${does}`, action, { noun });
