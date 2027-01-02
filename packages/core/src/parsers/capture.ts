import type { DestructureSlot, HelperFunctionNode, Node } from "@evmcrispr/sdk";
import { NodeType } from "@evmcrispr/sdk";
import type {
  ErrorCaptureNode,
  EventCaptureNode,
  NodeParser,
  TxCaptureNode,
} from "@evmcrispr/sdk/host";
import { balancedParens, buildParserError, regex } from "@evmcrispr/sdk/host";
import {
  char,
  choice,
  coroutine,
  lookAhead,
  many,
  possibly,
  recursiveParser,
  sequenceOf,
  str,
} from "arcsecond";
import { withoutMarks } from "./destructure";
import { helperFunctionParser } from "./helper";
import {
  addNewError,
  createNodeLocation,
  currentContexDataParser,
  locate,
  optionalWhitespace,
  whitespace,
} from "./utils";

export const CAPTURE_PARSER_ERROR = "CaptureParserError";

/**
 * Matches the `->` arrow token.
 */
const captureArrowParser = str("->");

/**
 * Matches an event name: a PascalCase/camelCase identifier.
 */
const eventNameParser = regex(/^[a-zA-Z_][a-zA-Z0-9_]*/);

/**
 * Matches inline event param types inside parentheses.
 * e.g. `(uint,address)` -> ["uint", "address"]
 * e.g. `(uint256,(address,uint256)[])` -> ["uint256", "(address,uint256)[]"]
 *
 * Supports nested parentheses for tuple types.
 */
const eventParamsParser = coroutine((run) => {
  run(char("("));

  // Each tuple is read once, whatever its depth. One pattern for the whole
  // list had to try every way of splitting an unclosed tuple, which is the
  // state every tuple is in while it is being typed.
  const innerContent: string = run(
    many(choice([balancedParens, regex(/^[^()]+/)])),
  ).join("");
  run(char(")"));

  const params: string[] = [];
  let parenDepth = 0;
  let current = "";
  for (const ch of innerContent) {
    if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth--;

    if (ch === "," && parenDepth === 0) {
      params.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) {
    params.push(current.trim());
  }

  return params;
});

/**
 * Matches `$variableName` and returns just the name (without $).
 */
const captureVariableParser = regex(/^\$[a-zA-Z_][a-zA-Z0-9_-]*!?/).map(
  (v: string) => v.slice(1),
);

/** What an event, an error or a transaction leaves is known once the
 *  transaction is included, so it is not live. */
const knownNames = (run: (parser: any) => any, slots: DestructureSlot[]) => {
  const { slots: names, live } = withoutMarks(slots);
  if (live.length) {
    const { line, index, offset } = run(currentContexDataParser)!;
    run(
      addNewError(
        `${CAPTURE_PARSER_ERROR}(${line}:${index - offset}): $${live[0]}! is not live here: only \`>\` names live values, so write $${live[0]}`,
      ),
    );
  }
  return names;
};

const captureHoleParser = char("_").map(() => null);

/**
 * Parses a single capture destructure slot (variable names WITHOUT $):
 *   - `_` -> null (hole)
 *   - `$variable` -> string (without $ prefix)
 *   - nested `[...]` -> DestructureSlot[]
 */
const captureSlotParser: NodeParser<DestructureSlot> = recursiveParser(() =>
  choice([captureHoleParser, captureVariableParser, captureSlotsParser]),
) as NodeParser<DestructureSlot>;

/**
 * Parses a `[...]` destructure pattern for event captures.
 * Variable names are stored WITHOUT the $ prefix.
 * `_` marks a hole (null).
 */
export const captureSlotsParser: NodeParser<DestructureSlot[]> =
  recursiveParser(() =>
    coroutine((run) => {
      run(char("["));
      run(optionalWhitespace);

      const slots: DestructureSlot[] = [];

      if (run(possibly(char("]")))) return slots;

      slots.push(run(captureSlotParser));
      run(optionalWhitespace);

      while (!run(possibly(char("]")))) {
        slots.push(run(captureSlotParser));
        run(optionalWhitespace);
      }

      return slots;
    }),
  );

/**
 * A token symbol before `:` (`ETH:`, `USDC:`), read as `@token(SYMBOL)`:
 * the chain's native symbol is the native currency, whose transfers a
 * chain logs from Glamsterdam (EIP-7708), any other a token of the list.
 */
const symbolFilterParser: NodeParser<HelperFunctionNode> =
  locate<HelperFunctionNode>(
    coroutine((run) => {
      const symbol: string = run(
        regex(/^[A-Za-z0-9][A-Za-z0-9._]*(?=:[a-zA-Z])/),
      );
      return [symbol];
    }),
    ({ data, index, result: [initialContext, [symbol]] }) => {
      const loc = createNodeLocation(initialContext, {
        line: data.line,
        index,
        offset: data.offset,
      });
      return {
        type: NodeType.HelperFunctionExpression,
        name: "token",
        args: [{ type: NodeType.Bareword, value: symbol as string, loc }],
        loc,
      };
    },
  );

/**
 * Matches the emitter filter prefix: `$var:`, `0xADDRESS:`, a helper call
 * (`@token(ETH):`) or a token symbol (`ETH:`, `USDC:`).
 * Returns a Node (VariableIdentifierNode, AddressLiteralNode or
 * HelperFunctionNode).
 */
const contractFilterParser = coroutine((run) => {
  const varMatch = run(
    possibly(
      lookAhead(
        sequenceOf([
          regex(/^\$[a-zA-Z_][a-zA-Z0-9_]*/),
          char(":"),
          regex(/^[a-zA-Z]/),
        ]),
      ),
    ),
  );

  if (varMatch) {
    const varName: string = run(regex(/^\$[a-zA-Z_][a-zA-Z0-9_]*/));
    run(char(":"));
    return {
      type: NodeType.VariableIdentifier,
      value: varName,
    } as Node;
  }

  const addrMatch = run(
    possibly(
      lookAhead(
        sequenceOf([
          regex(/^0x[a-fA-F0-9]{40}/),
          char(":"),
          regex(/^[a-zA-Z]/),
        ]),
      ),
    ),
  );

  if (addrMatch) {
    const addr: string = run(regex(/^0x[a-fA-F0-9]{40}/));
    run(char(":"));
    return {
      type: NodeType.AddressLiteral,
      value: addr,
    } as Node;
  }

  const helper: [HelperFunctionNode, string] | null = run(
    possibly(
      sequenceOf([
        helperFunctionParser,
        char(":"),
        lookAhead(regex(/^[a-zA-Z]/)),
      ]) as never,
    ),
  );
  if (helper) return helper[0] as Node;

  const symbol: HelperFunctionNode | null = run(possibly(symbolFilterParser));
  if (symbol) {
    run(char(":"));
    return symbol as Node;
  }

  return null;
});

/**
 * Matches a complete event capture clause:
 *   `-> (contractFilter:)? EventName(params)?#occurrence? [captures]`
 *
 * Examples:
 *   `-> Withdrawn [$amount]`
 *   `-> Withdrawn(uint,address) [$amount $to]`
 *   `-> Withdrawn(address,uint) [_ $amount]`
 *   `-> Withdrawn#1 [$secondAmount]`
 *   `-> $c:Withdrawn(uint,address) [_ $to]`
 *   `-> Evt(uint,(address,uint)) [$x [_ $y]]`
 */
export const eventCaptureParser: NodeParser<EventCaptureNode> = recursiveParser(
  () =>
    locate<EventCaptureNode>(
      coroutine((run) => {
        run(captureArrowParser);
        run(whitespace);

        // Optional contract filter
        const filter: Node | null = run(contractFilterParser);

        // Event name
        const eventName: string = run(
          eventNameParser.errorMap((err) =>
            buildParserError(
              err,
              CAPTURE_PARSER_ERROR,
              'Expected an event name after "->" (e.g. -> Transfer(address,address,uint256) [$from $to $amt])',
            ),
          ),
        );

        // Optional inline event params
        const eventParams: string[] | null = run(possibly(eventParamsParser));

        // Optional occurrence selector #N
        let occurrence: number | undefined;
        const occStr: string | null = run(
          possibly(sequenceOf([char("#"), regex(/^\d+/)]).map(([, n]) => n)),
        );
        if (occStr !== null) {
          occurrence = parseInt(occStr, 10);
        }

        // Capture destructure pattern [...]
        run(whitespace);
        const captures = knownNames(run, run(captureSlotsParser));

        return [filter, eventName, eventParams, occurrence, captures];
      }).errorMap((err) =>
        buildParserError(
          err,
          CAPTURE_PARSER_ERROR,
          "Invalid event capture. Syntax: -> EventName(types)? #n? [$var _ …]",
        ),
      ),
      ({
        data,
        index,
        result: [
          initialContext,
          [filter, eventName, eventParams, occurrence, captures],
        ],
      }) => {
        const node: EventCaptureNode = {
          type: NodeType.EventCapture,
          eventName: eventName as string,
          captures: captures as DestructureSlot[],
          loc: createNodeLocation(initialContext, {
            line: data.line,
            index,
            offset: data.offset,
          }),
        };

        if (filter) {
          node.contractFilter = filter as Node;
        }
        if (eventParams) {
          node.eventParams = eventParams as string[];
        }
        if (occurrence !== undefined) {
          node.occurrence = occurrence as number;
        }

        return node;
      },
    ),
);

// ── Output capture parser ────────────────────────────────────────────

/** What a name after `>` starts with. `$>` is an older arrow, not a name. */
const outputSlotAhead = possibly(
  lookAhead(sequenceOf([whitespace, regex(/^(?:\$[a-zA-Z_]|_|\[)/)])),
);

/**
 * Matches `> $name _ [$first $second]`: a name for each value the command
 * gives, or that its call returns in a smart block. `_` skips one and `[...]`
 * takes a list apart.
 */
export const outputCaptureParser: NodeParser<DestructureSlot[]> = coroutine(
  (run) => {
    run(char(">"));
    const slots: DestructureSlot[] = [];
    while (run(outputSlotAhead)) {
      run(whitespace);
      slots.push(run(captureSlotParser));
    }
    return slots;
  },
) as never;

// ── Error capture parsers ────────────────────────────────────────────

/**
 * The four error-capture arrow tokens, longest first so the parser choice
 * doesn't stop on a shorter prefix of a longer token.
 *
 *   `?!>` optional refusal   `!>` required refusal
 *   `-?!>` optional revert    `-!>` required revert
 */
export const ERROR_CAPTURE_ARROWS = ["-?!>", "-!>", "?!>", "!>"] as const;

/**
 * Matches one of the four error-capture arrows and maps it to its timing
 * ("refusal" = build-time failure of the line, "revert" = on-chain
 * failure of its transaction) and whether it's optional.
 */
const errorCaptureArrowParser = choice([
  str("?!>").map(() => ({ timing: "refusal", optional: true }) as const),
  str("!>").map(() => ({ timing: "refusal", optional: false }) as const),
  str("-?!>").map(() => ({ timing: "revert", optional: true }) as const),
  str("-!>").map(() => ({ timing: "revert", optional: false }) as const),
]);

/**
 * Matches a complete error capture clause:
 *   `(!> | ?!> | -!> | -?!>) ErrorName(params)? ([captures] | $boolVar)?`
 *   `(!> | ?!> | -!> | -?!>) [captures]`  (generic catch-all + destructure)
 *   `(!> | ?!> | -!> | -?!>) $boolVar`    (generic catch-all + bool var)
 *
 * Examples:
 *   `-!> InsufficientBalance(uint256,uint256) [$balance $required]`
 *   `-!> Error(string) [$reason]`
 *   `-!> Panic(uint256) [$code]`
 *   `-!> Unauthorized()`
 *   `-!> [$reason]`
 *   `-!> $e`
 *   `-?!> Unauthorized() $e`
 *   `-?!> CustomError(address) [$addr]`
 *   `!> SameToken`
 *   `?!> NoExplorer [$chain]`
 */
export const errorCaptureParser: NodeParser<ErrorCaptureNode> = recursiveParser(
  () =>
    locate<ErrorCaptureNode>(
      coroutine((run) => {
        const { timing, optional } = run(errorCaptureArrowParser) as {
          timing: "refusal" | "revert";
          optional: boolean;
        };
        run(whitespace);

        const nextChar = run(
          possibly(lookAhead(choice([char("["), char("$")]))),
        );

        let errorName: string | undefined;
        let errorParams: string[] | null = null;
        let captures: DestructureSlot[] = [];
        let boolVar: string | undefined;

        if (nextChar === "[") {
          captures = run(captureSlotsParser);
        } else if (nextChar === "$") {
          boolVar = run(captureVariableParser);
        } else {
          errorName = run(
            eventNameParser.errorMap((err) =>
              buildParserError(
                err,
                CAPTURE_PARSER_ERROR,
                'Expected an error name, a [$var …] destructure, or a $boolVar after "-!>" (e.g. -!> Error(string) [$reason])',
              ),
            ),
          );

          errorParams = run(possibly(eventParamsParser));

          const hasDestructure = run(
            possibly(lookAhead(sequenceOf([whitespace, char("[")]))),
          );
          const hasBoolVar =
            !hasDestructure &&
            run(possibly(lookAhead(sequenceOf([whitespace, char("$")]))));

          if (hasDestructure) {
            run(whitespace);
            captures = run(captureSlotsParser);
          } else if (hasBoolVar) {
            run(whitespace);
            boolVar = run(captureVariableParser);
          }
        }

        captures = knownNames(run, captures);
        if (boolVar) [boolVar] = knownNames(run, [boolVar]) as string[];
        return [timing, optional, errorName, errorParams, captures, boolVar];
      }).errorMap((err) =>
        buildParserError(
          err,
          CAPTURE_PARSER_ERROR,
          "Invalid error capture. Syntax: (!> | ?!> | -!> | -?!>) ErrorName(types)? ([$var …] | $boolVar)?",
        ),
      ),
      ({
        data,
        index,
        result: [
          initialContext,
          [timing, optional, errorName, errorParams, captures, boolVar],
        ],
      }) => {
        const node: ErrorCaptureNode = {
          type: NodeType.ErrorCapture,
          timing: timing as "refusal" | "revert",
          optional: optional as boolean,
          captures: captures as DestructureSlot[],
          loc: createNodeLocation(initialContext, {
            line: data.line,
            index,
            offset: data.offset,
          }),
        };

        if (errorName) {
          node.errorName = errorName as string;
        }
        if (errorParams) {
          node.errorParams = errorParams as string[];
        }
        if (boolVar) {
          node.boolVar = boolVar as string;
        }

        return node;
      },
    ),
);

// ── Transaction-hash capture parsers ─────────────────────────────────

/** The arrows of a transaction's hash, `$>` and `$*>` being the older ones. */
export const TX_CAPTURE_ARROWS = ["-*>", "$*>", "$>"] as const;

/** Whether `-> $name` comes, and not an event with its emitter: `-> $c:Paid`. */
export const txNameAhead = lookAhead(
  sequenceOf([
    str("->"),
    whitespace,
    regex(/^\$[a-zA-Z_][a-zA-Z0-9_-]*!?(?![a-zA-Z0-9_:!-])/),
  ]),
);

/**
 * Matches a complete transaction-hash capture clause:
 *   `-> $var`  — bind the LAST transaction's hash (the command's primary tx)
 *   `-*> $var` — bind EVERY transaction hash as an array
 *
 * Examples:
 *   `exec @token(DAI) transfer(@me 1e18) -> $tx`
 *   `ens:register myname.eth @me 1y -*> $txs`
 *
 * They were `$>` and `$*>` in 0.11.
 */
export const txCaptureParser: NodeParser<TxCaptureNode> = locate<TxCaptureNode>(
  coroutine((run) => {
    const arrow: string = run(
      choice([str("->"), ...TX_CAPTURE_ARROWS.map((a) => str(a))]),
    );
    run(whitespace);

    const variable: string = run(
      captureVariableParser.errorMap((err) =>
        buildParserError(
          err,
          CAPTURE_PARSER_ERROR,
          "Expected a variable for the transaction's hash (e.g. -> $tx, or -*> $txs for all of them)",
        ),
      ),
    );
    const [name] = knownNames(run, [variable]) as string[];

    return [arrow, name];
  }).errorMap((err) =>
    buildParserError(
      err,
      CAPTURE_PARSER_ERROR,
      "Invalid transaction capture. Syntax: -> $var (the last hash) or -*> $var (all the hashes)",
    ),
  ),
  ({ data, index, result: [initialContext, [arrow, variable]] }) => ({
    type: NodeType.TxCapture,
    variable: variable as string,
    all: (arrow as string).includes("*"),
    ...((arrow as string).startsWith("$") ? { older: true as const } : {}),
    loc: createNodeLocation(initialContext, {
      line: data.line,
      index,
      offset: data.offset,
    }),
  }),
);
