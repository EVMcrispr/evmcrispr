import type {
  CommandExpressionNode,
  DestructurePatternNode,
  DestructureSlot,
  Node,
} from "@evmcrispr/sdk";
import { NodeType } from "@evmcrispr/sdk";
import { CAPTURE_PARSER_ERROR } from "./capture";

const bare = (slot: DestructureSlot): DestructureSlot =>
  Array.isArray(slot)
    ? slot.map(bare)
    : slot === null
      ? null
      : slot.replace(/^\$/, "");

/** What the run and the editor say of a live value named without its `!`. */
export const unmarkedLiveMessage = (name: string) =>
  `${name} is live here, as it is known when the block runs: write ${name}!`;

const startOf = ({ loc }: Node) => loc?.start ?? { line: 1, col: 0 };
const isAfter = (a: Node, b: Node) => {
  const [at, from] = [startOf(a), startOf(b)];
  return at.line > from.line || (at.line === from.line && at.col > from.col);
};

/**
 * `=> [$order]` names what a command gives. Both parsers read it as a word
 * and a pattern after the arguments: here it leaves them, for its own place
 * in the tree. Gives what is wrong with each.
 */
export function liftOutputs(body: readonly CommandExpressionNode[]): string[] {
  const errors: string[] = [];
  for (const command of body) {
    for (const arg of command.args)
      if (arg.type === NodeType.BlockExpression)
        errors.push(
          ...liftOutputs(
            (arg as Node & { body: CommandExpressionNode[] }).body,
          ),
        );
    const at = command.args.findIndex(
      (arg) => arg.type === NodeType.Bareword && arg.value === "=>",
    );
    if (at < 0) continue;
    const arrow = command.args[at];
    const fail = (message: string) => {
      const { line, col } = startOf(arrow);
      errors.push(`${CAPTURE_PARSER_ERROR}(${line}:${col}): ${message}`);
    };
    const [pattern, ...rest] = command.args.slice(at + 1);
    command.args = command.args.slice(0, at);
    if (pattern?.type !== NodeType.DestructurePattern) {
      fail("after `=>` come the names of what the command gives: `=> [$name]`");
      continue;
    }
    const { slots, live } = pattern as DestructurePatternNode;
    if (rest.length || command.opts.some((opt) => isAfter(opt, arrow)))
      fail("`=>` comes after the arguments and the options");
    command.outputCapture = slots.map(bare);
    if (live?.length)
      command.outputLive = live.map((name) => name.replace(/^\$/, ""));
  }
  return errors;
}
