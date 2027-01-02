import type { Action } from "@evmcrispr/sdk";
import type { SourcePlace } from "@evmcrispr/sdk/host";

interface Line {
  /** Where the script says it. None for a line that it does not show. */
  place?: SourcePlace;
}

/** Where the script says the line that runs now, and the one that made each
 *  action. */
export class Places {
  readonly #lines: Line[] = [];
  readonly #actions = new WeakMap<Action, SourcePlace>();
  readonly #made = new WeakSet<Action>();

  /** The current line's own place, or that of the call whose definition it
   *  is in. */
  here(): SourcePlace | undefined {
    return this.#lines.findLast(({ place }) => place)?.place;
  }

  /** Where the script says the command that made an action. */
  placeOf(action: Action): SourcePlace | undefined {
    return this.#actions.get(action);
  }

  /** Runs one line. */
  async line<T extends Action[] | void>(
    run: () => Promise<T>,
    place?: SourcePlace,
  ): Promise<T> {
    const line: Line = { place };
    this.#lines.push(line);
    try {
      const actions = await run();
      if (actions)
        for (const action of actions as Action[]) this.made(action, line);
      return actions;
    } finally {
      this.#lines.splice(this.#lines.lastIndexOf(line), 1);
    }
  }

  /** The current line made an action, unless one inside it did. */
  made(action: Action, line: Line | undefined = this.#lines.at(-1)): void {
    if (!line || this.#made.has(action)) return;
    this.#made.add(action);
    const place = line.place ?? this.here();
    if (place) this.#actions.set(action, place);
  }
}
