import type {
  ArgDef,
  BlockExpressionNode,
  CallExpressionNode,
  CommandExpressionNode,
  DestructurePatternNode,
  DestructureSlot,
  HelperFunctionNode,
  ICommand,
  Node,
  OptDef,
} from "@evmcrispr/sdk";
import {
  isSignature,
  NodeType,
  signatureIssues,
  signatureNodes,
  signatureOf,
  unknownType,
  validateArgType,
} from "@evmcrispr/sdk";
import type { NamedArgNode, VariableIdentifierNode } from "@evmcrispr/sdk/host";
import {
  commandBlockArguments,
  isSpecialArgType,
  resolveArgDefIndex,
  wrongKeyword,
} from "@evmcrispr/sdk/host";
import type { AbiParameter } from "viem";

/**
 * The names of variables, decided from the text: which scope each belongs to,
 * and whether its value is live (`$x!`), which is to say that it exists only
 * while a transaction executes. Rules S5, S6, S23 to S28 and T2 to T15.
 */

const givesResult = (signature: Node): boolean => {
  try {
    return signatureOf(signature)?.returnType !== undefined;
  } catch {
    return false;
  }
};

interface Name {
  /** Written with a `!` where it was assigned. */
  marked: boolean;
  /** Its value is live, marked or not. */
  live: boolean;
  /** Where it is written without the `!`. */
  unmarked?: Site[];
}

/** Where a name is written: in a node, or in its text after `after`. */
export interface Site {
  at: Node;
  name: string;
  after?: string;
}

/** What may be written where the last line of a text ends. */
export interface LivePlace {
  /** An on-chain helper, `@calc!`. */
  helpers: boolean;
  /** The live variables that can be read there, without their `!`. */
  names: string[];
  /** What cannot be read as `$x`: the live variables in scope, and those of
   *  blocks that ended. */
  live: string[];
}

type ScopeKind = "script" | "block" | "own" | "smart" | "branch" | "call";

class Scope {
  readonly names = new Map<string, Name>();
  /** Of a `call`: the names of its parameters and options. */
  readonly parameters = new Set<string>();

  constructor(
    readonly kind: ScopeKind,
    readonly parent?: Scope,
    /** What opened an `own` scope or a `call`: "this loop". */
    readonly owner = "",
  ) {}

  find(name: string): { entry: Name; scope: Scope } | undefined {
    for (let scope: Scope | undefined = this; scope; scope = scope.parent) {
      const entry = scope.names.get(name);
      if (entry) return { entry, scope };
    }
  }

  nearest(...kinds: ScopeKind[]): Scope | undefined {
    for (let scope: Scope | undefined = this; scope; scope = scope.parent)
      if (kinds.includes(scope.kind)) return scope;
  }
}

/** Where a line is. */
interface Place {
  scope: Scope;
  /** In a smart block, or in a definition that one may call. */
  smart: boolean;
  /** The definition of a module it is in, which keeps its variables. */
  module?: Scope;
  /** What the definition it is in assigns for the script. */
  gives?: Map<string, Name>;
}

interface Definition {
  params: ArgDef[];
  opts: string[];
  /** The parameters and options that are something when not given. */
  defaults: (ArgDef | OptDef)[];
  /** The tokens their amounts are of. */
  tokens: Node[];
  optTypes: Map<string, AbiParameter>;
  result?: AbiParameter;
  gives: Map<string, Name>;
  /** Its parameters as its body sees them, and where they are declared. */
  own: Map<string, Name>;
  signature: Node;
}

export interface NameHost {
  isStd(c: CommandExpressionNode, name: string): boolean;
  resolve(c: CommandExpressionNode): Promise<ICommand | undefined>;
  /** The line with the name of what it gives after it. */
  outputAtEnd(
    c: CommandExpressionNode,
    cmd: ICommand | undefined,
  ): CommandExpressionNode;
  /** The variables a command assigns through its arguments and options. */
  variables(c: CommandExpressionNode, cmd: ICommand): Set<string>;
  report(
    at: Node,
    message: string,
    code: string,
    severity?: "error" | "warning",
    /** The names that a `!` would put right, complete after the check. */
    fix?: Site[],
  ): void;
  /** `node` is given to a definition where it declares an EVM type. */
  takes(node: Node, type: AbiParameter): void;
  customTypes(): Parameters<typeof validateArgType>[3];
}

const LITERALS = new Set<Node["type"]>([
  NodeType.AddressLiteral,
  NodeType.BoolLiteral,
  NodeType.BytesLiteral,
  NodeType.NumberLiteral,
  NodeType.StringLiteral,
  NodeType.Bareword,
]);
const CHECKED_TYPES = new Set(["address", "number", "bool", "bytes32"]);

function children(node: Node): Node[] {
  switch (node.type) {
    case NodeType.ArrayExpression:
      return (node as any).elements;
    case NodeType.HelperFunctionExpression:
      return (node as HelperFunctionNode).args;
    case NodeType.CallExpression: {
      const { target, args } = node as CallExpressionNode;
      return [target, ...args];
    }
    case NodeType.NamedArg:
      return [(node as NamedArgNode).value];
    case NodeType.Signature:
      return signatureNodes(node);
    default:
      return [];
  }
}

/** The parts of an expression, itself first. Blocks are not entered. */
export function* parts(node: Node): Generator<Node> {
  yield node;
  for (const child of children(node)) yield* parts(child);
}

function names(slots: readonly DestructureSlot[]): string[] {
  return slots.flatMap((slot) =>
    Array.isArray(slot) ? names(slot) : slot === null ? [] : [slot],
  );
}

/** The variables an expression reads. */
function reads(node: Node): { name: string; marked: boolean; at: Node }[] {
  return [...parts(node)].flatMap((at) => {
    if (at.type === NodeType.VariableIdentifier) {
      const { value, live } = at as VariableIdentifierNode;
      return [{ name: value, marked: !!live, at }];
    }
    if (at.type === NodeType.DestructurePattern) {
      const { slots, live } = at as DestructurePatternNode;
      return names(slots).map((name) => ({
        name,
        marked: !!live?.includes(name),
        at,
      }));
    }
    return [];
  });
}

const blocks = (c: CommandExpressionNode) =>
  c.args.filter(
    (a): a is BlockExpressionNode => a.type === NodeType.BlockExpression,
  );

const KNOWN: Name = { marked: false, live: false };

/** Whether `at` is in no helper or call that runs before the transaction. */
function takesLive(node: Node, at: Node): boolean {
  if (node === at) return true;
  if (![...parts(node)].includes(at)) return false;
  // What is read from it is then live too: `$x!::{...}`.
  if (node.type === NodeType.CallExpression)
    if ((node as CallExpressionNode).target === at) return true;
  const known =
    (node.type === NodeType.HelperFunctionExpression &&
      !(node as HelperFunctionNode).name.endsWith("!")) ||
    (node.type === NodeType.CallExpression &&
      !(node as CallExpressionNode).bang);
  return !known && children(node).some((child) => takesLive(child, at));
}

const follows = (a: Node, b: Node): boolean => {
  const [x, y] = [a.loc?.end, b.loc?.end];
  return !!x && !!y && (x.line - y.line || x.col - y.col) > 0;
};

export class NameChecker {
  readonly #host: NameHost;
  readonly #script = new Scope("script");
  readonly #definitions = new Map<string, Definition>();
  /** The names that are ever assigned for the whole script. */
  readonly #shared = new Set<string>();
  /** The names of parameters, of loops, and of live variables. */
  readonly #passing = new Set<string>();
  /** The names that were assigned a live value so far. */
  readonly #wereLive = new Set<string>();
  #place: LivePlace = { helpers: false, names: [], live: [] };

  constructor(host: NameHost) {
    this.#host = host;
  }

  /** The place where the checked text ends. */
  get place(): LivePlace {
    return this.#place;
  }

  /** The line being checked may be the last one. */
  #at(place: Place, accepts: boolean, helpers = false): void {
    const live = new Map<string, boolean>();
    for (let s: Scope | undefined = place.scope; s; s = s.parent)
      for (const [name, { marked }] of s.names)
        if (!live.has(name)) live.set(name, marked);
    const names = [...live].flatMap(([name, marked]) => (marked ? [name] : []));
    // A definition is for smart blocks when it has a live parameter.
    const smart =
      place.smart &&
      (!!place.scope.nearest("smart") ||
        [...(place.scope.nearest("call")?.names ?? [])].some(
          ([name, { marked }]) =>
            marked && place.scope.nearest("call")?.parameters.has(name),
        ));
    this.#place = {
      helpers: accepts && (smart || helpers),
      names: accepts && (smart || helpers) ? names : [],
      live: [
        ...names,
        ...[...this.#wereLive].filter((name) => !live.has(name)),
      ],
    };
  }

  /** Whether the last value of a line may be live. */
  #lastTakesLive(
    c: CommandExpressionNode,
    cmd: ICommand | undefined,
    definition: Definition | undefined,
  ): boolean {
    const option = c.opts.findLast(({ value }) =>
      c.args.every((arg) => follows(value, arg)),
    );
    if (option)
      return !!cmd?.optDefs.find((o) => o.name === option.name)?.runtime;
    if (!c.args.length) return false;
    const params = definition?.params ?? cmd?.argDefs ?? [];
    const field = params[resolveArgDefIndex(params, c.args, c.args.length - 1)];
    return !!(definition ? field?.live : field?.runtime);
  }

  async check(body: CommandExpressionNode[]): Promise<void> {
    await this.#collect(body);
    await this.#lines(body, { scope: this.#script, smart: false });
  }

  async #collect(body: CommandExpressionNode[]): Promise<void> {
    for (const written of body) {
      let c = written;
      if (this.#host.isStd(c, "def")) {
        const signature = this.#signature(c);
        for (const { name } of signature?.params ?? [])
          this.#passing.add(`$${name}`);
        for (const name of signature?.opts ?? []) this.#passing.add(`$${name}`);
      } else {
        const cmd = await this.#host.resolve(c);
        c = this.#host.outputAtEnd(c, cmd);
        const assigned = cmd ? this.#host.variables(c, cmd) : [];
        const loop = this.#host.isStd(c, "loop");
        for (const name of assigned)
          (loop ? this.#passing : this.#shared).add(name);
        for (const name of this.#captured(c)) this.#shared.add(name);
        for (const name of names(c.outputCapture ?? []))
          if (!c.outputLive?.includes(name)) this.#shared.add(`$${name}`);
        for (const name of names(c.returnCapture ?? []))
          this.#passing.add(`$${name}`);
      }
      for (const block of blocks(c)) await this.#collect(block.body);
    }
  }

  #signature(c: CommandExpressionNode) {
    try {
      const signature = signatureOf(c.args[1]);
      if (!signature) return;
      const { params, opts, returnAbiType } = signature;
      return {
        params,
        opts: opts.map((o) => o.name),
        tokens: [...params, ...opts].flatMap((p) => p.tokenNode ?? []),
        defaults: [...params, ...opts].filter((p) => p.defaultNode),
        optTypes: new Map(
          opts.flatMap((o) => (o.abiType ? [[o.name, o.abiType]] : [])),
        ),
        result: returnAbiType,
      };
    } catch {
      // Reported where the definition is checked.
    }
  }

  /** The known variables the captures of a line assign. */
  #captured(c: CommandExpressionNode): string[] {
    return [
      ...(c.eventCaptures ?? []).flatMap((e) => names(e.captures)),
      ...(c.errorCaptures ?? []).flatMap((e) => [
        ...names(e.captures),
        ...(e.boolVar ? [e.boolVar] : []),
      ]),
      ...(c.txCaptures ?? []).map((t) => t.variable),
    ].map((name) => `$${name}`);
  }

  async #lines(body: CommandExpressionNode[], place: Place): Promise<void> {
    const defined = new Set<string>();
    for (const c of body) {
      if (this.#host.isStd(c, "def")) this.#checkDefinedOnce(c, defined);
      await this.#line(c, place);
    }
  }

  /** A block has one definition of each name; one inside it may hide it. */
  #checkDefinedOnce(c: CommandExpressionNode, defined: Set<string>): void {
    const [name] = c.args;
    if (!name || c.args.length < 3) return;
    const helper = name.type === NodeType.HelperFunctionExpression;
    if (!helper && (name.type !== NodeType.Bareword || name.value === "module"))
      return;
    const key = helper
      ? `@${(name as HelperFunctionNode).name}`
      : String(name.value);
    if (defined.has(key))
      this.#host.report(
        name,
        `${key} is already defined in this block: use another name`,
        "duplicate-def",
      );
    defined.add(key);
  }

  async #line(written: CommandExpressionNode, place: Place): Promise<void> {
    let c = written;
    if (this.#host.isStd(c, "def")) {
      this.#at(place, false);
      return this.#define(c, place);
    }

    const cmd = await this.#host.resolve(c);
    c = this.#host.outputAtEnd(c, cmd);
    const definition = this.#definitions.get(
      c.module ? `${c.module}:${c.name}` : c.name,
    );
    this.#at(
      place,
      this.#lastTakesLive(c, cmd, definition),
      this.#host.isStd(c, "assert"),
    );
    const assigned = cmd ? this.#host.variables(c, cmd) : new Set<string>();
    const isTarget = (node: Node) =>
      (node.type === NodeType.VariableIdentifier &&
        assigned.has((node as VariableIdentifierNode).value) &&
        (cmd?.argDefs[c.args.indexOf(node)]?.type === "variable" ||
          c.opts.some((o) => o.value === node))) ||
      (node.type === NodeType.DestructurePattern && node === c.args[0]);

    for (const node of [
      ...c.args,
      ...c.opts.map((o) => o.value),
      ...(c.eventCaptures ?? []).flatMap((e) => e.contractFilter ?? []),
    ]) {
      if (!isTarget(node) || !cmd) this.#read(node, place);
      for (const part of parts(node))
        if (part.type === NodeType.HelperFunctionExpression) {
          const h = part as HelperFunctionNode;
          const def = this.#definitions.get(
            h.module ? `@${h.module}:${h.name}` : `@${h.name}`,
          );
          if (def) this.#call(h, h.args, [], def, place);
        }
    }

    if (definition) {
      for (const { name, value } of c.opts) {
        const type = definition.optTypes.get(name);
        if (type) this.#host.takes(value, type);
      }
      this.#call(
        c,
        c.args,
        c.opts.map((o) => o.name),
        definition,
        place,
      );
      if (!c.module)
        for (const [name, entry] of definition.gives)
          this.#assign(c, name, entry, place, false);
    }

    const isLoop = this.#host.isStd(c, "loop");
    if (this.#host.isStd(c, "set") && c.args.length === 2) {
      const [target, value] = c.args;
      const pattern = target as DestructurePatternNode;
      const live = this.#isLive(value, place);
      for (const name of assigned) {
        const marked =
          target.type === NodeType.DestructurePattern
            ? !!pattern.live?.includes(name)
            : !!(target as VariableIdentifierNode).live;
        this.#assign(target, name, { marked, live: live || marked }, place);
      }
    } else if (!isLoop)
      for (const name of assigned) this.#assign(c, name, KNOWN, place);

    for (const name of this.#captured(c)) this.#assign(c, name, KNOWN, place);
    for (const name of names(c.outputCapture ?? [])) {
      const marked = !!c.outputLive?.includes(name);
      this.#assign(c, `$${name}`, { marked, live: marked }, place);
    }
    for (const name of names(c.returnCapture ?? []))
      this.#assign(
        c,
        `$${name}`,
        { marked: !!c.returnLive?.includes(name), live: true },
        place,
        true,
        " > ",
      );

    if (isLoop) return this.#loop(c, place);
    const branch = this.#host.isStd(c, "if") && this.#isLive(c.args[0], place);
    const opensBatch = !!cmd?.createsBatchContext;
    const smart = new Set(
      commandBlockArguments(cmd?.argDefs ?? [], c.args)
        .filter(
          ({ block, definition: d }) => block.smart && d?.supportsSmartBlock,
        )
        .map(({ block }) => block),
    );
    for (const block of blocks(c)) {
      const kind = smart.has(block) ? "smart" : branch ? "branch" : "block";
      await this.#lines(block.body, {
        ...place,
        scope: new Scope(kind, place.scope),
        smart: opensBatch ? smart.has(block) : place.smart,
      });
    }
  }

  async #loop(c: CommandExpressionNode, place: Place): Promise<void> {
    const variable = c.args[0] as VariableIdentifierNode | undefined;
    const own = new Scope("own", place.scope, "the variable of this loop");
    let branch = false;
    if (variable?.type === NodeType.VariableIdentifier) {
      const live = this.#isLive(c.args[2], place);
      const marked = !!variable.live;
      const unmarked: Site[] = marked
        ? []
        : [{ at: variable, name: variable.value }];
      if (marked) this.#needsSmart(variable, variable.value, place);
      else if (live && place.smart)
        this.#unmarked(
          variable,
          variable.value,
          "each item of the list is live",
          unmarked,
        );
      own.names.set(variable.value, {
        marked,
        live: live || marked,
        unmarked,
      });
      // The passes over a list of unknown length are conditional. One that
      // cannot be told from the text is refused when the batch is prepared.
      const list = c.args[2] as CallExpressionNode | undefined;
      branch =
        live &&
        list?.type === NodeType.CallExpression &&
        /\[\]\s*\)$/.test(list.outputTypes ?? "");
    } else branch = this.#isLive(c.args[1], place);
    for (const block of blocks(c))
      await this.#lines(block.body, {
        ...place,
        scope: new Scope(branch ? "branch" : "block", own),
      });
  }

  #checkSignature(nameNode: Node, signature: Node): void {
    const list = signature.type === NodeType.Signature;
    const written = String(signature.value);
    let issues = signatureIssues(written);
    if (list && !issues.length)
      try {
        signatureOf(signature);
      } catch (error) {
        issues = [(error as Error).message];
      }
    if (list && !issues.length) {
      const custom = this.#host.customTypes();
      const unknown = unknownType(signature, (type) =>
        Object.hasOwn(custom ?? {}, type),
      );
      if (unknown) issues = [unknown];
    }
    if (nameNode?.type === NodeType.Bareword && givesResult(signature))
      issues.push(
        list
          ? "a command gives no result: write its block after the list"
          : `a command gives no result, so "${written}" has one too many`,
      );
    const word =
      !issues.length &&
      nameNode?.type === NodeType.HelperFunctionExpression &&
      signatureOf(signature)?.params.find((p) => p.type === "keyword");
    if (word)
      this.#host.report(
        signature,
        `the arguments of a helper have no words between them: "${word.name}" is only for commands`,
        "def-signature",
      );
    for (const issue of issues)
      this.#host.report(
        signature,
        list
          ? issue
          : `${issue}: a signature like this will be an error in the next version`,
        "def-signature",
        list ? "error" : "warning",
      );
  }

  /** A default has the names of the script, and a value known when the
   *  definition is called. */
  #checkDefaults({ defaults }: Definition): void {
    const place: Place = { scope: this.#script, smart: false };
    for (const { name, abiType, defaultNode } of defaults) {
      const node = defaultNode as Node;
      if (this.#isLive(node, { ...place, smart: true }))
        this.#host.report(
          node,
          `what ${name} is when it is not given is known when the script is read, and this is live`,
          "live-context",
        );
      else this.#read(node, place);
      if (abiType) this.#host.takes(node, abiType);
    }
  }

  /** The names of a definition are those of its own parameters and of the
   *  script. It does not see its caller's. */
  async #define(
    c: CommandExpressionNode,
    place: Place,
    module?: string,
  ): Promise<void> {
    const [nameNode, signatureNode, body] = c.args;
    if (nameNode?.type === NodeType.Bareword) {
      if (nameNode.value === "return") return;
      if (nameNode.value === "module") {
        const name = String(c.args[1]?.value);
        for (const def of blocks(c)[0]?.body ?? [])
          if (this.#host.isStd(def, "def"))
            await this.#define(def, place, name);
        return;
      }
    }
    if (isSignature(signatureNode))
      this.#checkSignature(nameNode, signatureNode);
    const signature = this.#signature(c);
    if (!signature || !nameNode || !body) return;

    const helper = nameNode.type === NodeType.HelperFunctionExpression;
    const bare = helper
      ? (nameNode as HelperFunctionNode).name
      : String(nameNode.value);
    const key = `${helper ? "@" : ""}${module ? `${module}:` : ""}${bare}`;
    const definition: Definition = {
      ...signature,
      gives: new Map(),
      own: new Map(),
      signature: signatureNode,
    };
    this.#checkDefaults(definition);
    this.#definitions.set(key, definition);
    if (helper && signature.result) this.#host.takes(body, signature.result);

    const scope = new Scope(
      "call",
      this.#script,
      "a parameter of this definition",
    );
    for (const { name, live, type } of signature.params)
      if (type !== "keyword")
        scope.names.set(`$${name}`, {
          marked: !!live,
          live: !!live,
          unmarked: [],
        });
    for (const [name, entry] of scope.names) definition.own.set(name, entry);
    for (const name of signature.opts) scope.names.set(`$${name}`, KNOWN);
    for (const name of scope.names.keys()) scope.parameters.add(name);
    const inside: Place = {
      scope,
      smart: true,
      gives: definition.gives,
      ...(module ? { module: scope } : {}),
    };
    for (const token of signature.tokens) this.#read(token, inside);
    if (body.type === NodeType.BlockExpression)
      await this.#lines((body as BlockExpressionNode).body, {
        ...inside,
        scope: new Scope("block", scope),
      });
    else {
      const onchain = helper && bare.endsWith("!");
      this.#at(inside, onchain, onchain);
      this.#read(body, inside);
    }
  }

  /** Whether an expression has a value only while a transaction executes. */
  #isLive(node: Node | undefined, place: Place): boolean {
    if (!node) return false;
    for (const part of parts(node))
      if (
        (part.type === NodeType.HelperFunctionExpression &&
          (part as HelperFunctionNode).name.endsWith("!")) ||
        (part.type === NodeType.CallExpression &&
          (part as CallExpressionNode).bang)
      )
        return true;
    return reads(node).some(
      ({ name, marked }) => marked || place.scope.find(name)?.entry.live,
    );
  }

  #needsSmart(at: Node, name: string, { smart }: Place): boolean {
    if (smart) return true;
    this.#host.report(
      at,
      `${name}! is live, so it exists only in a smart block: write \`!(\`, or ${name} for a value known now`,
      "live-context",
    );
    return false;
  }

  #unmarked(at: Node, name: string, why: string, fix?: Site[]): void {
    this.#host.report(
      at,
      `${why}, so write ${name}! here and where it is used: the \`!\` will be required in the next version`,
      "live-name",
      "warning",
      fix,
    );
  }

  /** Where a parameter would be marked. */
  #parameter({ own, signature }: Definition, name: string): Site[] {
    const entry = own.get(`$${name}`);
    const declared = { at: signature, name: `$${name}` };
    if (!entry?.unmarked) return [declared];
    if (!entry.unmarked.some(({ at }) => at === signature))
      entry.unmarked.unshift(declared);
    return entry.unmarked;
  }

  #configName(at: Node, name: string, marked: boolean): boolean {
    if (!name.includes(":")) return false;
    if (marked)
      this.#host.report(
        at,
        `${name} is set at build time. Remove the ! from config variables.`,
        "live-context",
      );
    return true;
  }

  #read(node: Node, place: Place): void {
    for (const { name, marked, at } of reads(node)) {
      if (this.#configName(at, name, marked)) continue;
      const found = place.scope.find(name);
      if (found) {
        const { entry } = found;
        if (!marked) entry.unmarked?.push({ at, name });
        if (entry.marked === marked) continue;
        const fix = marked
          ? entry.live
            ? entry.unmarked
            : undefined
          : place.smart && takesLive(node, at)
            ? [{ at, name }]
            : undefined;
        this.#host.report(
          at,
          marked
            ? `${name}! was assigned as ${name}: write it the same way in both places`
            : `${name} was assigned as ${name}!: write it the same way in both places`,
          "live-mixed",
          "error",
          fix,
        );
      } else if (marked) {
        if (this.#needsSmart(at, name, place))
          this.#host.report(
            at,
            `${name}! is not assigned before this line in this ${place.gives ? "definition" : "smart block"}`,
            "live-undefined",
          );
      } else if (
        place.gives &&
        this.#passing.has(name) &&
        !this.#shared.has(name)
      )
        this.#host.report(
          at,
          `${name} is a variable of the caller, which a definition will not see in the next version: declare it as a parameter`,
          "caller-variable",
          "warning",
        );
    }
  }

  #assign(
    at: Node,
    name: string,
    value: Name,
    place: Place,
    written = true,
    after?: string,
  ): void {
    if (this.#configName(at, name, value.marked)) return;
    const { scope } = place;
    if (value.marked && !this.#needsSmart(at, name, place)) return;
    const found = scope.find(name);
    // One of the script's cannot be live: this one needs another name.
    const smart = scope.nearest("smart", "call");
    const shared = !!found && !(smart && this.#within(found.scope, smart));
    const unmarked = value.unmarked ?? (shared ? [] : found?.entry.unmarked);
    const entry: Name = { ...value, unmarked: unmarked ?? [] };
    if (entry.live) this.#wereLive.add(name);
    if (written && !entry.marked) entry.unmarked?.push({ at, name, after });
    if (written && entry.live && !entry.marked && place.smart)
      this.#unmarked(
        at,
        name,
        "this value is live",
        shared ? undefined : entry.unmarked,
      );

    if (found && found.entry.marked !== entry.marked) {
      this.#host.report(
        at,
        `${name} and ${name}! are one variable, and it is assigned as ${name}${found.entry.marked ? "!" : ""} before: use another name`,
        "live-mixed",
      );
      return;
    }

    const branch = scope.nearest("branch");
    const held = found?.scope;
    if (branch && held && !this.#within(held, branch)) {
      this.#host.report(
        at,
        `${name} is assigned outside this block, which may not run: that is decided on-chain. Use another name, or choose the value with @ifElse!`,
        "live-branch-assignment",
      );
      return;
    }
    const home =
      place.module ??
      (entry.live ? scope.nearest("smart", "call") : this.#script) ??
      this.#script;
    const target = branch && this.#within(branch, home) ? branch : home;
    if (
      held &&
      held !== target &&
      (held.kind === "own" || held.parameters.has(name)) &&
      this.#within(held, target)
    ) {
      this.#host.report(
        at,
        `${name} is ${held.owner}, so what is assigned here would not be seen: use another name`,
        "hidden-name",
      );
      return;
    }
    // A definition assigns when it is called.
    if (place.gives && !place.module && target !== branch) {
      place.gives.set(name, entry);
      scope.nearest("call")?.names.set(name, entry);
    } else target.names.set(name, entry);
  }

  /** Whether `inner` is `outer` or a scope inside it. */
  #within(inner: Scope, outer: Scope): boolean {
    for (let scope: Scope | undefined = inner; scope; scope = scope.parent)
      if (scope === outer) return true;
    return false;
  }

  /** What a call of a definition of the script gives its parameters. */
  #call(
    at: Node,
    args: readonly Node[],
    opts: readonly string[],
    definition: Definition,
    place: Place,
  ): void {
    const { params } = definition;
    const given: { param: ArgDef; node: Node }[] = [];
    const named = args.filter((a) => a.type === NodeType.NamedArg);
    for (const node of named as NamedArgNode[]) {
      const param = params.find((p) => p.name === node.name);
      if (param) given.push({ param, node: node.value });
    }
    const open = params.filter((p) => !given.some((g) => g.param === p));
    args
      .filter((a) => a.type !== NodeType.NamedArg)
      .forEach((node, i) => {
        const param = open[i] ?? (open.at(-1)?.rest ? open.at(-1) : undefined);
        if (param) given.push({ param, node });
      });
    given.sort((a, b) => params.indexOf(a.param) - params.indexOf(b.param));

    // A helper with fewer arguments may be one given to another, as in
    // `@map($list @double)`, which adds them where it calls it.
    const absent =
      at.type === NodeType.CommandExpression &&
      params.find(
        (p) => !p.optional && !p.rest && !given.some((g) => g.param === p),
      );
    if (absent || (!named.length && args.length > given.length))
      this.#host.report(
        at,
        `${this.#title(at)} expects ${this.#count(params)}, got ${args.length}`,
        "arg-count",
      );
    // Those of a module are checked as those of any command.
    if (!(at as CommandExpressionNode).module)
      for (const { param, node } of given)
        if (
          param.type === "keyword" &&
          (node.type !== NodeType.Bareword || node.value !== param.name)
        )
          this.#host.report(
            node,
            wrongKeyword(param.name, node),
            "wrong-keyword",
          );

    const onchain =
      at.type === NodeType.HelperFunctionExpression &&
      (at as HelperFunctionNode).name.endsWith("!");
    // A callback, `@map!($list @double!)`, gets live items.
    const gets = onchain
      ? params.find((p) => {
          const node = given.find((g) => g.param === p)?.node;
          return !p.live && (node ? this.#isLive(node, place) : !p.optional);
        })
      : undefined;
    if (gets)
      this.#host.report(
        at,
        `${this.#title(at)} gets a live value as $${gets.name}: declare it as $${gets.name}!, and write $${gets.name}! in its body`,
        "live-parameter",
        "error",
        this.#parameter(definition, gets.name),
      );
    given.forEach(({ param, node }, i) => {
      const earlier = given.slice(0, i).find(
        (g) =>
          g.param !== param &&
          reads(node).some(({ name }) => name === `$${g.param.name}`) &&
          // The same variable under the same name has the same value.
          !(
            g.node.type === NodeType.VariableIdentifier &&
            g.node.value === `$${g.param.name}`
          ),
      );
      if (earlier && definition.signature.type !== NodeType.Signature)
        this.#host.report(
          node,
          `$${earlier.param.name} is read here as the parameter of the definition, not as your variable. In the next version it will be yours: give the variable another name to keep the meaning`,
          "caller-scope",
          "warning",
        );
      if (!onchain && !param.live && place.smart && this.#isLive(node, place))
        this.#host.report(
          node,
          `<${param.name}> gets a live value: declare it as $${param.name}! in the definition. The \`!\` will be required in the next version`,
          "live-name",
          "warning",
          this.#parameter(definition, param.name),
        );
      this.#checkType(param, node);
    });

    const missing = [
      ...params
        .filter((p) => p.optional && !given.some((g) => g.param === p))
        .map((p) => p.name),
      ...definition.opts.filter((o) => !opts.includes(o)),
    ].find(
      (name) =>
        this.#shared.has(`$${name}`) &&
        !definition.defaults.some((d) => d.name === name),
    );
    if (missing)
      this.#host.report(
        at,
        `${missing} is not given, so the definition reads the script's $${missing}. In the next version it will not: give it, or rename one of the two`,
        "caller-scope",
        "warning",
      );
  }

  #title(at: Node): string {
    const { name, module } = at as HelperFunctionNode;
    const full = module ? `${module}:${name}` : name;
    return at.type === NodeType.HelperFunctionExpression ? `@${full}` : full;
  }

  #count(params: readonly ArgDef[]): string {
    const required = params.filter((p) => !p.optional && !p.rest).length;
    if (params.some((p) => p.rest)) return `at least ${required} argument(s)`;
    const most = params.length;
    return `${required}${most === required ? "" : `-${most}`} argument(s)`;
  }

  #checkType(param: ArgDef, node: Node): void {
    const { type, abiType } = param;
    if (abiType) {
      this.#host.takes(node, abiType);
      return;
    }
    if (
      Array.isArray(type) ||
      isSpecialArgType(type) ||
      !CHECKED_TYPES.has(type) ||
      !LITERALS.has(node.type)
    )
      return;
    try {
      validateArgType(
        `<${param.name}>`,
        node.value,
        type,
        this.#host.customTypes(),
      );
    } catch (error) {
      this.#host.report(
        node,
        `${(error as Error).message}. This will be an error in the next version`,
        "def-argument-type",
        "warning",
      );
    }
  }
}
