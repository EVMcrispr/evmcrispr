import type { Action, EntryHandle, Module, Node } from "@evmcrispr/sdk";
import {
  ControlFlowSignal,
  failureText,
  Num,
  outsideText,
  words,
} from "@evmcrispr/sdk";
import type {
  DefinitionBox,
  ExecutionOrigin,
  GivenValue,
} from "@evmcrispr/sdk/host";
import { readInTime, readWords } from "@evmcrispr/sdk/host";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import { namedIn, plainName } from "../comments";
import type { EntryRegistry } from "./entries";
import {
  type ActionStep,
  type NamedCommand,
  type NameRegistry,
  upperFirst,
} from "./names";

/** The commands of a body whose calls share the box of its definition, and
 *  those that only decide which of them are made. */
const SHARING = new Set(["exec", "send", "set", "if", "loop"]);

/** Steps one box lists: more of them go on in another. */
const PER_BOX = 100;

/** From here up an amount is said to be unlimited. */
const UNLIMITED = 1n << 255n;

/** The longest value a box shows: a hash is whole. */
const LONGEST = 66;

const cut = (text: string) =>
  text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text;

interface BoxInput {
  /** What the call is written with: "acl:transfer-ownership". */
  name: string;
  module: Module;
  entries: EntryRegistry;
  names: NameRegistry;
  realRun(): boolean;
  simulation: boolean;
}

/**
 * The box of one call of a command written in EVML. Its title is the first
 * line of the comment above the `def`, with the values of the parameters that
 * it names; the others are listed below it. The `exec` and `send` of the body
 * that follow each other share it, each as a step. It opens with the first of
 * them, so a command that sends nothing by itself has none.
 */
export class CommandBox implements DefinitionBox {
  readonly #input: BoxInput;
  #title: Promise<string>;
  #fields: [string, string][] = [];

  #command?: NamedCommand;
  #entry?: EntryHandle;
  /** What its last step ended with. */
  #detail = "";

  constructor(input: BoxInput) {
    this.#input = input;
    this.#title = Promise.resolve(input.name);
  }

  async given(
    definition: Node | undefined,
    values: GivenValue[],
    origin?: ExecutionOrigin,
  ): Promise<void> {
    const { module, simulation, realRun } = this.#input;
    if (simulation || !realRun()) return;
    // The tokens are read here, where the names of the definition mean what
    // it says; their symbols, when the box is shown.
    const texts = await Promise.all(
      values
        .filter(({ value }) => value !== undefined)
        .map(async ({ name, value, token }) => {
          const said = words.or(await textOf(value, token), "nothing");
          const read = readInTime(
            async () => readWords(said, module),
            "a value",
          );
          return [plainName(name), read] as const;
        }),
    );
    const said = new Map(texts);
    const comment = definition && module.context.commentAbove?.(definition);
    const line = comment?.split("\n")[0].replace(/\.$/, "") ?? "";
    const parts = namedIn(
      line,
      values.map(({ name }) => plainName(name)),
    );
    const inTitle = new Set(
      parts.flatMap((part) => (typeof part === "string" ? [] : [part.name])),
    );
    this.#title = Promise.all(
      parts.map((part) =>
        typeof part === "string"
          ? // Its author's words: plain text, whatever they hold.
            clean(part)
          : (said.get(part.name) ?? part.name),
      ),
    ).then((read) => read.join("").trim() || this.#input.name);
    const listed = texts.filter(([name]) => !inTitle.has(name));
    // Read before the box opens, which waits for its title.
    const fields = Promise.all(
      listed.map(
        async ([name, text]): Promise<[string, string]> => [name, await text],
      ),
    );
    const title = this.#title;
    this.#title = fields.then((read) => {
      // Whoever published the module wrote the title: it says so, with a name
      // that no parameter can have.
      const from: [string, string][] =
        origin?.kind === "module" && origin.source
          ? [["written in", `the module ${origin.module}, ${origin.source}`]]
          : [];
      this.#fields = [...read, ...from];
      return title;
    });
  }

  /** `name` of std, or a command of a module, starts in the body. Whether
   *  its calls are of this box. */
  command(name: string | undefined): boolean {
    if (name && SHARING.has(name)) return true;
    this.close();
    return false;
  }

  /** The transactions of an `exec` or a `send` of the body. */
  add(actions: readonly Action[], step: ActionStep): void {
    const { names } = this.#input;
    if (this.#entry && this.#command!.steps.length >= PER_BOX) this.close();
    if (this.#command) {
      names.more(this.#command, actions, step);
      return;
    }
    this.#command = names.command(
      actions,
      { title: () => this.#title, step },
      {
        entry: () => this.#entry && this.#face(this.#entry),
        open: (title, detail) => this.#open(title, detail),
        owned: true,
        grows: true,
        fields: () => this.#fields,
        steps: (own) => own,
      },
    );
  }

  /** No other of its calls follows the last one. */
  close(): void {
    this.#entry?.done(this.#detail);
    this.#forget();
  }

  /** The body threw. */
  fail(err: unknown): void {
    if (err instanceof ControlFlowSignal) this.close();
    else if (this.#input.module.context.signal?.aborted)
      this.#entry?.stop("Cancelled");
    else this.#entry?.fail(upperFirst(failureText(err)));
    this.#forget();
  }

  #forget(): void {
    if (!this.#entry) return;
    this.#entry = undefined;
    this.#command = undefined;
  }

  #open(title: string, detail: string): EntryHandle {
    const { entries, simulation, realRun } = this.#input;
    this.#detail = detail;
    this.#entry = entries.open({
      title,
      detail,
      fields: this.#fields,
      listed: true,
      simulated: simulation,
      realRun,
    });
    return this.#face(this.#entry);
  }

  /** The entry, whose last words are kept for its end. */
  #face(entry: EntryHandle): EntryHandle {
    return {
      ...entry,
      update: (update) => {
        this.#detail = update.detail ?? this.#detail;
        entry.update(update);
      },
    };
  }
}

/** Text of whoever wrote the definition. `outsideText` trims it, and what is
 *  beside a value keeps its spaces. */
function clean(text: string): string {
  const [, before, inside, after] = /^(\s*)(.*?)(\s*)$/su.exec(text)!;
  return `${before && " "}${outsideText(inside)}${after && " "}`;
}

/** What a parameter was given, as a box says it. */
async function textOf(value: unknown, token: GivenValue["token"]) {
  if (token) {
    const units = value instanceof Num ? value.truncBigInt() : value;
    const address = await readInTime(async () => String(await token()), "");
    if (isRuntimeValue(value)) return words.amount(address, value);
    if (typeof units === "bigint" && address)
      return units >= UNLIMITED
        ? words`unlimited ${words.token(address)}`
        : words.amount(address, units);
  }
  return plain(value);
}

function plain(value: unknown): string {
  if (isRuntimeValue(value)) return "a value known when it runs";
  if (Array.isArray(value)) return cut(`(${value.map(plain).join(", ")})`);
  if (typeof value === "object" && value !== null && !(value instanceof Num))
    return "a value";
  return cut(outsideText(String(value))) || "nothing";
}
