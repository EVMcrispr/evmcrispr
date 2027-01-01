import type { Module, Phrase, Report } from "@evmcrispr/sdk";
import type { ProgressAmount, Severity } from "@evmcrispr/sdk/host";
import { readPhrase } from "@evmcrispr/sdk/host";
import type { EntryRegistry } from "./entries";

/** Where one call says what it does. */
export interface ReportInput {
  entries: EntryRegistry;
  /** Reads the symbols the texts name. */
  module: Module;
  /** Its place in what the run is busy with. */
  busy(text: string | null, amount?: ProgressAmount): void;
  /** Inside `sim:fork`. */
  simulation: boolean;
}

/** What one command or helper call says goes to `entries`. */
export function createReport({
  entries,
  module,
  busy,
}: Omit<ReportInput, "simulation">): Report {
  const say = (
    title: Phrase | string,
    options: { severity?: Severity; exact?: string } = {},
  ) => entries.say(readPhrase(title, module), options);

  /** What it was busy with last: words read too late are not shown. */
  let last = 0;
  return {
    note: (text) => say(text),
    warn: (text) => say(text, { severity: "warning" }),
    exact: (title, exact) => say(title, { exact }),
    busy: (words, amount) => {
      const turn = ++last;
      const text = words === null ? null : readPhrase(words, module);
      if (text === null || typeof text === "string") busy(text, amount);
      else
        void text.then((read) => {
          if (turn === last) busy(read, amount);
        });
    },
  };
}
