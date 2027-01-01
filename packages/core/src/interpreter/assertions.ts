import type { EntryHandle, Step } from "@evmcrispr/sdk";

/** Assertions one box lists: a longer run of them goes on in another. */
const PER_BOX = 100;

/** The commands that may come between two assertions of one box: an
 *  assertion is often written over a variable of its own. */
const BETWEEN = new Set(["assert", "set"]);

/**
 * The box of the assertions a run checks on its own (one in a batch is
 * part of its transaction). Those in a row share a box, which lists them
 * as the script writes them and stays open until a command of another kind
 * starts or the run ends.
 */
export class AssertionBox {
  #open: (title: string, detail: string) => EntryHandle;
  #box?: EntryHandle;
  #steps: Step[] = [];

  constructor(open: (title: string, detail: string) => EntryHandle) {
    this.#open = open;
  }

  async check<T>(label: string, run: () => Promise<T>): Promise<T> {
    if (this.#steps.length >= PER_BOX) this.close();
    const before = this.#steps;
    this.#box ??= this.#open("Assertions", "Checking");
    const box = this.#box;
    this.#steps = [...before, { title: label, state: "active", code: true }];
    box.update({ steps: this.#steps, listed: true });
    const result = await run();
    this.#steps = [...before, { title: label, state: "done", code: true }];
    box.update({ steps: this.#steps, listed: true });
    return result;
  }

  failed(reason: string): void {
    this.#box?.fail(reason);
    this.#forget();
  }

  cancelled(): void {
    this.#box?.stop("Cancelled");
    this.#forget();
  }

  /** A command starts. */
  command(name: string): void {
    if (!BETWEEN.has(name)) this.close();
  }

  /** Every assertion of the box passed and no other follows. */
  close(): void {
    this.#box?.done(`${this.#steps.length} passed`);
    this.#forget();
  }

  #forget(): void {
    this.#box = undefined;
    this.#steps = [];
  }
}
