import type { Module } from "@evmcrispr/sdk";
import { readWords, silentReport } from "@evmcrispr/sdk/host";

/** A report for what is run without an interpreter: its notes and its
 *  warnings go to `say`, in order. Their texts may name nothing that has to
 *  be read on chain. */
export function reportTo(say: (text: string) => void) {
  const add = (text: Parameters<typeof readWords>[0]) => {
    say(readWords(text, {} as Module) as string);
  };
  return { ...silentReport, note: add, warn: add };
}
