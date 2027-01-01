import type { Action, BindingOrigin } from "@evmcrispr/sdk";
import { chainLabel, utcLabel } from "@evmcrispr/sdk";

/** A block that known values were read from. */
export interface ReadBlock {
  chainId: number;
  number: bigint;
  hash: string;
  /** Unix seconds. */
  timestamp: bigint;
}

type Blocks = ReadonlySet<ReadBlock>;

/**
 * The blocks each value and each action was computed from (rules W4 and W5).
 *
 * They are kept per line: what a line reads, and what the variables it uses
 * were computed from, is what its own variables and actions come from.
 */
export class Origins {
  readonly #lines: Set<ReadBlock>[] = [];
  readonly #actions = new WeakMap<Action, Blocks>();

  /** The current line read a block. */
  read(block: ReadBlock): void {
    this.#lines.at(-1)?.add(block);
  }

  /** The current line uses a value that comes from these blocks. */
  use(origin: BindingOrigin | undefined): void {
    for (const block of (origin ?? []) as Blocks) this.read(block);
  }

  /** What the current line comes from so far. */
  current(): BindingOrigin | undefined {
    const line = this.#lines.at(-1);
    return line?.size ? new Set(line) : undefined;
  }

  /** Runs one line. `collected`: its actions are not sent by it, but are part
   *  of what the line around it makes, such as a batch. */
  async line<T extends Action[] | void>(
    collected: boolean,
    run: () => Promise<T>,
  ): Promise<T> {
    const line = new Set<ReadBlock>();
    this.#lines.push(line);
    try {
      const actions = await run();
      if (actions)
        for (const action of actions as Action[]) this.made(action, line);
      return actions;
    } finally {
      this.#lines.splice(this.#lines.lastIndexOf(line), 1);
      if (collected) this.use(line);
    }
  }

  /** The current line made an action, unless one inside it did. */
  made(action: Action, line: Blocks | undefined = this.#lines.at(-1)): void {
    if (line && !this.#actions.has(action))
      this.#actions.set(action, new Set(line));
  }

  /** What to say of the blocks of an action before it is signed. `sentIn` is
   *  the block of the script's last transaction on a chain. */
  describe(
    action: Action,
    sentIn: (chainId: number) => bigint | undefined,
  ): string | undefined {
    const chains = new Map<number, Map<string, ReadBlock>>();
    for (const block of this.#actions.get(action) ?? []) {
      const known = chains.get(block.chainId) ?? new Map();
      chains.set(block.chainId, known.set(block.hash, block));
    }
    const said = [...chains].map(([chainId, blocks]) => {
      const text = describeBlocks([...blocks.values()], sentIn(chainId) ?? 0n);
      return chains.size > 1 ? `${chainLabel(chainId)}: ${text}` : text;
    });
    return said.length ? said.join("\n\n") : undefined;
  }
}

/** How many older blocks are said one by one. */
const LISTED = 3;

function describeBlocks(blocks: ReadBlock[], sentIn: bigint): string {
  blocks.sort((a, b) => (a.number < b.number ? 1 : -1));
  const [newest] = blocks;
  const older = blocks.filter(
    ({ number }) => number < newest.number || number < sentIn,
  );
  const listed = older.slice(0, LISTED).map(blockLabel);
  if (older.length > LISTED) listed.push(`${older.length - LISTED} more`);
  const old = listed.join(", ");
  if (!older.length) return `Values from block ${blockLabel(newest)}`;
  return older.length === blocks.length
    ? `Values from before the last transaction: block ${old}`
    : `Values from block ${blockLabel(newest)}, and older ones from block ${old}`;
}

/** "21000000 (15:52:07 UTC)", with its date when it is not today's. */
function blockLabel({ number, timestamp }: ReadBlock): string {
  if (!timestamp) return String(number);
  const seconds = Number(timestamp);
  const iso = new Date(seconds * 1000).toISOString();
  const today = new Date().toISOString().slice(0, 10) === iso.slice(0, 10);
  return `${number} (${today ? `${iso.slice(11, 19)} UTC` : utcLabel(seconds)})`;
}
