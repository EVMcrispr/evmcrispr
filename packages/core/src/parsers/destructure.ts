import type { DestructurePatternNode, DestructureSlot } from "@evmcrispr/sdk";
import { NodeType } from "@evmcrispr/sdk";
import type { NodeParser } from "@evmcrispr/sdk/host";
import { regex } from "@evmcrispr/sdk/host";
import { char, choice, coroutine, possibly, recursiveParser } from "arcsecond";
import { liveName } from "./primaries/identifiers";
import { createNodeLocation, locate, optionalWhitespace } from "./utils";

/** Take the `!` of live variables off the names of a pattern. */
export function withoutMarks(written: readonly DestructureSlot[]): {
  slots: DestructureSlot[];
  live: string[];
} {
  const live: string[] = [];
  const read = (slot: DestructureSlot): DestructureSlot => {
    if (Array.isArray(slot)) return slot.map(read);
    if (slot === null) return null;
    const name = liveName(slot);
    if (name.live) live.push(name.value);
    return name.value;
  };
  return { slots: written.map(read), live };
}

const destructureVariableParser = regex(/^\$(?:(?!::|--|\(|\)|\[|\]|,|\s).)+/);

const holeParser = char("_").map(() => null);

const destructureSlotParser: NodeParser<DestructureSlot> = recursiveParser(() =>
  choice([holeParser, destructureVariableParser, slotsParser]),
) as NodeParser<DestructureSlot>;

/**
 * Parses a `[...]` destructure pattern with space-separated slots.
 * `_` marks a hole (null).
 */
const slotsParser: NodeParser<DestructureSlot[]> = recursiveParser(() =>
  coroutine((run) => {
    run(char("["));
    run(optionalWhitespace);

    const slots: DestructureSlot[] = [];

    if (run(possibly(char("]")))) return slots;

    slots.push(run(destructureSlotParser));
    run(optionalWhitespace);

    while (!run(possibly(char("]")))) {
      slots.push(run(destructureSlotParser));
      run(optionalWhitespace);
    }

    return slots;
  }),
);

/**
 * Top-level parser for a destructure pattern node: `[$a $b]`, `[_ $b]`, etc.
 */
export const destructurePatternParser: NodeParser<DestructurePatternNode> =
  recursiveParser(() =>
    locate<DestructurePatternNode>(
      slotsParser,
      ({ data, index, result: [initialContext, written] }) => {
        const { slots, live } = withoutMarks(written as DestructureSlot[]);
        return {
          type: NodeType.DestructurePattern,
          slots,
          ...(live.length ? { live } : {}),
          loc: createNodeLocation(initialContext, {
            line: data.line,
            index,
            offset: data.offset,
          }),
        };
      },
    ),
  );
