import type { CallExpressionNode, DestructureSlot } from "@evmcrispr/sdk";
import { NodeType } from "@evmcrispr/sdk";
import type {
  LocationData,
  NodeParser,
  NodeParserState,
} from "@evmcrispr/sdk/host";
import { balancedParens, buildParserError, regex } from "@evmcrispr/sdk/host";
import type { Parser } from "arcsecond";
import {
  char,
  choice,
  coroutine,
  lookAhead,
  possibly,
  recursiveParser,
  str,
} from "arcsecond";
import { argumentExpressionParser, argumentsParser } from "./expression";
import { helperFunctionParser } from "./helper";
import {
  addressParser,
  barewordParser,
  variableIdentifierParser,
} from "./primaries";
import {
  chainOperatorParser,
  createNodeLocation,
  currentContexDataParser,
  type HopMark,
  hopOperatorParser,
  optionalMultilineWhitespace,
  optionalWhitespace,
} from "./utils";

// ---------------------------------------------------------------------------
// Return-value destructure lens: [_ [[_ $]]]
// Bare `$` = "take this value", `_` = skip (null), nested [...] = descend,
// `...` = rest marker: slots after it anchor from the end ([... $] = last).
// ---------------------------------------------------------------------------

const returnLensHoleParser = char("_").map(() => null);

const returnLensSlotParser: NodeParser<DestructureSlot> = recursiveParser(() =>
  choice([
    str("...").map(() => "..." as DestructureSlot),
    returnLensHoleParser,
    char("$").map(() => "$" as DestructureSlot),
    returnLensSlotsParser,
  ]),
) as NodeParser<DestructureSlot>;

const returnLensSlotsParser: NodeParser<DestructureSlot[]> = recursiveParser(
  () =>
    coroutine((run) => {
      run(char("["));
      run(optionalWhitespace);

      const slots: DestructureSlot[] = [];

      if (run(possibly(char("]")))) return slots;

      slots.push(run(returnLensSlotParser));
      run(optionalWhitespace);

      while (!run(possibly(char("]")))) {
        slots.push(run(returnLensSlotParser));
        run(optionalWhitespace);
      }

      return slots;
    }),
);

// ---------------------------------------------------------------------------
// Inline ABI call: ::{method(inputs)(outputs) arg1 arg2 ...}
// ---------------------------------------------------------------------------

type InlineAbiResult = {
  method: string;
  inputTypes: string;
  outputTypes: string;
  args: CallExpressionNode["args"];
};

const methodNameRegex = /^[a-zA-Z_][a-zA-Z0-9_]*/;

export const CALL_PARSER_ERROR = "CallParserError";

/** The mark is on both sides of the `::`. */
const TWO_MARKS_ERROR =
  "What is before `::` is live already, so the call is too: write one `!`, as in $x!::{owner()(address)}";

/** A `::!` read hop has no composition-time address to fetch an ABI from,
 *  so the named-method form is impossible — the signature must be inline. */
const BANG_INLINE_ABI_ERROR =
  'Expected the inline ABI form after "::!" (e.g. ::!{fee()(uint24)}) — a ::! hop constructs its call at assertion time, so the signature must be written inline as ::!{method(argTypes)(returnTypes) args...}';

/** The `{` of a call that is read when the transaction runs. */
const liveCallStart = (
  mark: HopMark,
): Parser<string, string, NodeParserState> =>
  coroutine((run) => {
    const twice =
      mark === "target" && run(possibly(lookAhead(char("!")))) !== null;
    return run(
      char("{").errorMap((err) =>
        buildParserError(
          err,
          CALL_PARSER_ERROR,
          twice ? TWO_MARKS_ERROR : BANG_INLINE_ABI_ERROR,
        ),
      ),
    );
  });

const _inlineAbiCallParser: NodeParser<InlineAbiResult> = recursiveParser(() =>
  coroutine((run) => {
    run(char("{"));

    const method: string = run(regex(methodNameRegex));
    const inputTypes: string = run(balancedParens);
    const outputTypes: string = run(balancedParens);

    const args: CallExpressionNode["args"] = [];

    run(optionalMultilineWhitespace);
    while (!run(possibly(lookAhead(char("}"))))) {
      const arg = run(possibly(argumentExpressionParser([char("}")])));
      if (arg === null) break;
      args.push(arg);
      run(optionalMultilineWhitespace);
    }

    run(char("}"));

    return { method, inputTypes, outputTypes, args } as InlineAbiResult;
  }),
) as NodeParser<InlineAbiResult>;

// ---------------------------------------------------------------------------
// Chained call expression (after the first :: in a chain)
// ---------------------------------------------------------------------------

const chainedCallExpressionParser = (
  target: CallExpressionNode,
  mark: HopMark,
): Parser<CallExpressionNode, string, NodeParserState> =>
  recursiveParser(() =>
    coroutine((run) => {
      const initialContext: LocationData = run(currentContexDataParser);

      let n: CallExpressionNode;

      const isInlineAbi: string | null = mark
        ? run(liveCallStart(mark))
        : run(possibly(char("{")));

      if (isInlineAbi !== null) {
        const method: string = run(regex(methodNameRegex));
        const inputTypes: string = run(balancedParens);
        const outputTypes: string = run(balancedParens);

        const args: CallExpressionNode["args"] = [];
        run(optionalMultilineWhitespace);
        while (!run(possibly(lookAhead(char("}"))))) {
          const arg = run(possibly(argumentExpressionParser([char("}")])));
          if (arg === null) break;
          args.push(arg);
          run(optionalMultilineWhitespace);
        }
        run(char("}"));

        const finalContext: LocationData = run(currentContexDataParser);
        n = {
          type: NodeType.CallExpression,
          target,
          method,
          args,
          ...(mark ? { bang: true } : {}),
          inputTypes,
          outputTypes,
          loc: createNodeLocation(initialContext, finalContext),
        };
      } else {
        const method: CallExpressionNode["method"] = run(
          regex(methodNameRegex),
        );
        const args: CallExpressionNode["args"] = run(argumentsParser);
        const finalContext: LocationData = run(currentContexDataParser);
        n = {
          type: NodeType.CallExpression,
          target,
          method,
          args,
          loc: createNodeLocation(initialContext, finalContext),
        };
      }

      // Optional return destructure lens
      const lens: DestructureSlot[] | null = run(
        possibly(returnLensSlotsParser),
      );
      if (lens !== null) {
        n.returnDestructure = lens;
        const afterLens: LocationData = run(currentContexDataParser);
        n.loc = createNodeLocation(initialContext, afterLens);
      }

      const next: HopMark | null = run(possibly(hopOperatorParser));
      if (next !== null) {
        return run(chainedCallExpressionParser(n, next));
      }

      return n;
    }),
  );

// ---------------------------------------------------------------------------
// Top-level call expression
// ---------------------------------------------------------------------------

const enclosingParsers = [chainOperatorParser];

const callableExpressions = recursiveParser(() =>
  choice([
    addressParser(enclosingParsers),
    variableIdentifierParser(enclosingParsers),
    helperFunctionParser,
    barewordParser(enclosingParsers),
  ]),
);

export const callExpressionParser: NodeParser<CallExpressionNode> =
  recursiveParser(() =>
    coroutine((run) => {
      const initialContext: LocationData = run(currentContexDataParser);
      const target: CallExpressionNode["target"] = run(callableExpressions);

      const mark: HopMark = run(hopOperatorParser);

      let n: CallExpressionNode;

      const isInlineAbi: string | null = mark
        ? run(liveCallStart(mark))
        : run(possibly(char("{")));

      if (isInlineAbi !== null) {
        const method: string = run(regex(methodNameRegex));
        const inputTypes: string = run(balancedParens);
        const outputTypes: string = run(balancedParens);

        const args: CallExpressionNode["args"] = [];
        run(optionalMultilineWhitespace);
        while (!run(possibly(lookAhead(char("}"))))) {
          const arg = run(possibly(argumentExpressionParser([char("}")])));
          if (arg === null) break;
          args.push(arg);
          run(optionalMultilineWhitespace);
        }
        run(char("}"));

        const finalContext: LocationData = run(currentContexDataParser);
        n = {
          type: NodeType.CallExpression,
          target,
          method,
          args,
          ...(mark ? { bang: true } : {}),
          inputTypes,
          outputTypes,
          loc: createNodeLocation(initialContext, finalContext),
        };
      } else {
        const method: CallExpressionNode["method"] = run(
          regex(methodNameRegex),
        );
        const args: CallExpressionNode["args"] = run(
          argumentsParser.errorMap((err) => buildParserError(err, "")),
        );
        const finalContext: LocationData = run(currentContexDataParser);
        n = {
          type: NodeType.CallExpression,
          target,
          method,
          args,
          loc: createNodeLocation(initialContext, finalContext),
        };
      }

      // Optional return destructure lens
      const lens: DestructureSlot[] | null = run(
        possibly(returnLensSlotsParser),
      );
      if (lens !== null) {
        n.returnDestructure = lens;
        const afterLens: LocationData = run(currentContexDataParser);
        n.loc = createNodeLocation(initialContext, afterLens);
      }

      const next: HopMark | null = run(possibly(hopOperatorParser));
      if (next !== null) {
        return run(chainedCallExpressionParser(n, next));
      }

      return n;
    }),
  );
