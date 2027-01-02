import type { Entry } from "@evmcrispr/sdk/host";

/** The entries of a run as lines, for hosts that only print: a line each
 *  time one says something new, and none for what is not permanent. */
export class EntryLines {
  #write: (line: string) => void;
  /** What each entry said last. */
  #said = new Map<string, string>();
  /** How many steps of each list were said to be done. */
  #listed = new Map<string, number>();

  constructor(write: (line: string) => void) {
    this.#write = write;
  }

  entry(entry: Entry): void {
    if (!entry.permanent) return;
    if (entry.listed) this.#steps(entry);
    this.#text(entry);
  }

  /** A step of a list has words of its own: a line when it is done. */
  #steps({ id, steps = [] }: Entry): void {
    const done = steps.filter((step) => step.state === "done");
    for (const { title } of done.slice(this.#listed.get(id) ?? 0))
      this.#write(`✓ ${title}`);
    this.#listed.set(id, done.length);
  }

  #text({
    id,
    title,
    detail,
    state,
    severity,
    exact,
    fields = [],
  }: Entry): void {
    // A box that has nothing to say yet is no line.
    if (!detail && (state === "active" || state === "pending")) return;
    const text = detail ? `${title}: ${detail}` : title;
    if (this.#said.get(id) === text) return;
    const first = !this.#said.has(id);
    this.#said.set(id, text);
    this.#write(severity === "warning" ? `Warning: ${text}` : text);
    if (first)
      for (const [name, value] of fields) this.#write(`  ${name}: ${value}`);
    if (exact && first) this.#write(exact);
  }
}
