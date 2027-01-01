import type { Action, EntryHandle, Module, Node } from "@evmcrispr/sdk";
import {
  ControlFlowSignal,
  chainName,
  failureText,
  type Given,
  isUnlimited,
  NodeType,
  outsideText,
  type Phrase,
  phrase,
  resolveChainId,
  tokenAmount,
  tokenSymbol,
} from "@evmcrispr/sdk";
import type {
  DefinitionBox,
  ExecutionOrigin,
  GivenValue,
} from "@evmcrispr/sdk/host";
import {
  fill,
  namedIn,
  readInTime,
  readPhrase,
  shown,
} from "@evmcrispr/sdk/host";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import { helpersIn, plainName } from "../comments";
import { titleHelper } from "../parsers/title";
import type { EntryRegistry } from "./entries";
import {
  type ActionStep,
  type NamedCommand,
  type NameRegistry,
  upperFirst,
} from "./names";
import { readTitleHelper, withKnown } from "./title-helpers";

/** The commands of a body whose calls share the box of its definition, and
 *  those that only decide which of them are made. */
const SHARING = new Set(["exec", "send", "set", "if", "loop"]);

/** Steps one box lists: more of them go on in another. */
const PER_BOX = 100;

interface BoxInput {
  /** What the call is written with: "acl:transfer-ownership". */
  name: string;
  module: Module;
  entries: EntryRegistry;
  names: NameRegistry;
  realRun(): boolean;
  simulation: boolean;
  /** The modules that the script has loaded. */
  modules(): Module[];
  /** The bundled module it is of, which its title names helpers of. */
  home?: Module;
}

/** A text, a parameter, or what a helper gives. */
type TitlePart = string | { name: string } | { read: Promise<string> };

/** What a helper that gives nothing in time stands for. */
const UNREAD = "\0";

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
        .map(async (given) => {
          const name = plainName(given.name);
          const text = await givenText(given, name);
          const read = readInTime(async () => readPhrase(text, module), name);
          return [name, read] as const;
        }),
    );
    const said = new Map(texts);
    const comment = definition && module.context.commentAbove?.(definition);
    const line = comment?.split("\n")[0].replace(/\.$/, "") ?? "";
    const names = values.map(({ name }) => plainName(name));
    const known = new Map(
      values.map(({ name, value }) => [plainName(name), value]),
    );
    const amounts = new Set(
      values.flatMap(({ name, token }) => (token ? [plainName(name)] : [])),
    );
    const parts = helpersIn(line).flatMap<TitlePart>((part) =>
      typeof part === "string"
        ? fill<TitlePart>(
            part,
            names,
            (name) => ({ name }),
            (name) => !isRuntimeValue(known.get(name)),
          )
        : [{ read: this.#helper(part.helper, known, said) }],
    );
    const inTitle = new Set(
      parts.flatMap((part) =>
        typeof part !== "string" && "name" in part ? [part.name] : [],
      ),
    );
    this.#title = Promise.all(
      parts.map((part) =>
        typeof part === "string"
          ? // Its author's words: plain text, whatever they hold.
            clean(part)
          : "read" in part
            ? part.read
            : (said.get(part.name) ?? part.name),
      ),
    ).then((read) => read.join("").trim() || this.#input.name);
    const listed = texts.filter(([name]) => !inTitle.has(name));
    // Read before the box opens, which waits for its title.
    const fields = Promise.all(
      listed.map(
        async ([name, text]): Promise<[string, string]> => [
          name,
          isRuntimeValue(known.get(name)) && !amounts.has(name)
            ? "known when it runs"
            : (await text) || "nothing",
        ],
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

  /** What a helper of the title gives, and in its place, when it gives
   *  nothing in time, the values of the parameters in it. */
  async #helper(
    written: string,
    values: ReadonlyMap<string, unknown>,
    said: ReadonlyMap<string, Promise<string>>,
  ): Promise<string> {
    const { module, modules, home } = this.#input;
    const read = await readInTime(async () => {
      const node = titleHelper(written);
      if (!node) return UNREAD;
      const input = { std: module, modules: modules(), home, values };
      const known = withKnown(node, input);
      // As the box says it: an amount of its token, a chain by its name.
      if (known.type === NodeType.VariableIdentifier) {
        const text = said.get(plainName(String(known.value)).slice(1));
        if (text) return text;
      }
      const result = await readTitleHelper(known, input);
      return readPhrase(shown(result, "value"), module);
    }, UNREAD);
    if (read !== UNREAD) return read;
    const given = new Set(
      namedIn(written, [...values.keys()]).flatMap((part) =>
        typeof part === "string" ? [] : [part.name],
      ),
    );
    const texts = await Promise.all([...given].map((name) => said.get(name)));
    return texts.filter(Boolean).join(", ") || outsideText(written);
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

/** What a parameter was given: an amount of its token, when it has one, and a
 *  chain by its name. */
async function givenText(
  { value, token, isChain }: GivenValue,
  name: string,
): Promise<Phrase> {
  if (isChain && !isRuntimeValue(value))
    return chainName(resolveChainId(value));
  const address =
    token && (await readInTime(async () => String(await token()), ""));
  if (!address) return shown(value as Given, name);
  return isUnlimited(value)
    ? phrase("unlimited $token", { token: tokenSymbol(address) })
    : tokenAmount(address, value);
}
