import type { CommandReport, Phrase } from "@evmcrispr/sdk";

interface GivethRecord {
  /** What it is: "Donation to evmcrispr". */
  label: Phrase | "Tip to Giveth";
  save(): Promise<unknown>;
}

/**
 * Saves on Giveth's server what was already done on chain, in a task with a
 * line per record. One that fails does not stop the others: returns why
 * each failed, for the command to throw. `kept` is what stays on chain
 * whatever the server says.
 */
export async function saveOnGiveth(
  report: CommandReport,
  {
    title,
    kept,
  }: {
    title:
      | "Save the donation on Giveth"
      | "Save the recurring donation on Giveth";
    kept: string;
  },
  records: GivethRecord[],
): Promise<string[]> {
  const task = report
    .task(title, { listed: true })
    .plan(records.map(({ label }) => ({ title: label })));
  const failures: string[] = [];
  for (const { label, save } of records)
    await task.work(
      label,
      async (busy) => {
        busy("Saving");
        await save().catch((err) => {
          failures.push(err instanceof Error ? err.message : String(err));
          throw err;
        });
      },
      {
        optional: true,
        undone: "not saved",
        failed: (reason) => `${reason}. ${kept}`,
      },
    );
  task.done("Saved");
  return failures;
}
