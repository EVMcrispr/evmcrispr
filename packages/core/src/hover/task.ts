import type {
  CommandExpressionNode,
  DestructureSlot,
  Node,
} from "@evmcrispr/sdk";
import { NodeType } from "@evmcrispr/sdk";
import type { Position, SourcePlace } from "@evmcrispr/sdk/host";
import { parseScript } from "../parsers/script";
import { slotNames } from "../slots";

/** A command, with the forks it is in, outermost first. */
interface Found {
  command: CommandExpressionNode;
  forks: CommandExpressionNode[];
}

const isCommand = (node: Node): node is CommandExpressionNode =>
  node.type === NodeType.CommandExpression;

const isFork = ({ module, name }: CommandExpressionNode) =>
  name === "fork" && (module === undefined || module === "sim");

function commandsOf(script: string): Found[] {
  const found: Found[] = [];
  const walk = (value: unknown, forks: CommandExpressionNode[]): void => {
    if (Array.isArray(value)) {
      for (const one of value) walk(one, forks);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    let within = forks;
    if (isCommand(value as Node)) {
      const command = value as CommandExpressionNode;
      found.push({ command, forks });
      if (isFork(command)) within = [...forks, command];
    }
    for (const child of Object.values(value)) walk(child, within);
  };
  walk(parseScript(script).ast.body, []);
  return found;
}

const bare = (name: string) => name.replace(/^\$/, "").replace(/!$/, "");

/** Every name that a command gives a value, whatever with. */
function namesGiven(command: CommandExpressionNode): string[] {
  const names: string[] = [];
  const slots = (given?: readonly DestructureSlot[]) =>
    given && slotNames(given, names);
  slots(command.outputCapture);
  slots(command.returnCapture);
  for (const { captures } of command.eventCaptures ?? []) slots(captures);
  for (const { captures, boolVar } of command.errorCaptures ?? []) {
    slots(captures);
    if (boolVar) names.push(boolVar);
  }
  for (const { variable } of command.txCaptures ?? []) names.push(variable);
  if (command.name === "set" || command.name === "loop") {
    const [target] = command.args as (Node & {
      value?: unknown;
      slots?: DestructureSlot[];
    })[];
    if (target?.type === NodeType.VariableIdentifier)
      names.push(String(target.value));
    slots(target?.slots);
  }
  return names.map(bare);
}

const placeOf = ({ loc }: Node): SourcePlace | undefined =>
  loc && { line: loc.start.line, col: loc.start.col };

const contains = ({ loc }: Node, { line, col }: Position): boolean =>
  loc !== undefined &&
  (line > loc.start.line ||
    (line === loc.start.line && col >= loc.start.col)) &&
  (line < loc.end.line || (line === loc.end.line && col <= loc.end.col));

/**
 * Where the command is whose task a hover at `position` is about: the one
 * whose name it is, or the one that gave the variable it is. Undefined when
 * that is not certain: two commands give the variable, or it is read in
 * another fork than it was given in, where the task may have gone on in
 * another way.
 */
export function taskCommandAt(
  script: string,
  position: Position,
): SourcePlace | undefined {
  const text = script.split("\n")[position.line - 1] ?? "";
  const word = [...text.matchAll(/\$?[\w:-]+/g)].find(
    ({ 0: token, index }) =>
      index <= position.col && position.col < index + token.length,
  );
  if (!word) return undefined;
  const all = commandsOf(script);
  const named = all.find(({ command }) => {
    const place = placeOf(command);
    return place?.line === position.line && place.col === word.index;
  });
  if (named) return placeOf(named.command);
  if (!word[0].startsWith("$")) return undefined;

  // The innermost one comes last.
  const here = all.filter(({ command }) => contains(command, position)).at(-1);
  if (!here) return undefined;
  let name = bare(word[0]);
  for (const seen = new Set<string>(); !seen.has(name); ) {
    seen.add(name);
    const given = all.filter(({ command }) =>
      namesGiven(command).includes(name),
    );
    if (given.length !== 1) return undefined;
    const [{ command, forks }] = given;
    if (forks.at(-1) !== here.forks.at(-1)) return undefined;
    if (command.outputCapture) return placeOf(command);
    const source = command.args[1];
    if (command.name !== "set" || source?.type !== NodeType.VariableIdentifier)
      return undefined;
    name = bare((source as Node & { value: string }).value);
  }
  return undefined;
}
