import type {
  CommandExpressionNode,
  DestructureSlot,
  Node,
} from "@evmcrispr/sdk";
import { NodeType } from "@evmcrispr/sdk";
import type {
  CommandArgExpressionNode,
  CommandOptNode,
  ErrorCaptureNode,
  EventCaptureNode,
  NodeParser,
  TxCaptureNode,
} from "@evmcrispr/sdk/host";
import { buildParserError, everyCharUntil, regex } from "@evmcrispr/sdk/host";
import {
  char,
  choice,
  coroutine,
  either,
  endOfInput,
  fail,
  lookAhead,
  type Parser,
  possibly,
  recursiveParser,
  sequenceOf,
  str,
} from "arcsecond";
import {
  CAPTURE_PARSER_ERROR,
  ERROR_CAPTURE_ARROWS,
  errorCaptureParser,
  eventCaptureParser,
  outputCaptureParser,
  TX_CAPTURE_ARROWS,
  txCaptureParser,
  txNameAhead,
} from "./capture";
import { commentParser } from "./comment";

import { argumentExpressionParser, expressionParser } from "./expression";
import {
  addNewError,
  camelAndKebabCase,
  createNodeLocation,
  currentContexDataParser,
  enclose,
  endLine,
  endOfLine,
  locate,
  optionalWhitespace,
  optOperatorParser,
  whitespace,
} from "./utils";

type CommandName = {
  module?: string;
  name: string;
};

const COMMAND_NAME_REGEX =
  /^(?:(?<module>[a-zA-Z-]{1,63}(?<!-))(?::))?(?<command>[a-zA-Z-]{1,63}(?<!-)!?)/;

const commandNameParser = enclose(regex(COMMAND_NAME_REGEX))
  .errorMap((err) =>
    buildParserError(
      err,
      COMMAND_PARSER_ERROR,
      'Expected a command name like "set" or "aragonos:connect" (letters and dashes, with an optional trailing !)',
    ),
  )
  .map((value): CommandName => {
    const res = COMMAND_NAME_REGEX.exec(value);
    const { module, command } = res?.groups || {};

    const commandName: CommandName = { name: command };

    if (module) commandName.module = module;

    return commandName;
  });

export const commandOptParser: NodeParser<CommandOptNode> = recursiveParser(
  () =>
    locate<CommandOptNode>(
      sequenceOf([
        optOperatorParser,
        enclose(camelAndKebabCase).errorMap((err) =>
          buildParserError(
            err,
            COMMAND_PARSER_ERROR,
            'Expected an option name after "--" (e.g. --gas-limit 2e6)',
          ),
        ),
        whitespace,
        argumentExpressionParser(),
      ]),
      ({ data, index, result: [initialContext, [, name, , value]] }) => ({
        type: NodeType.CommandOpt,
        name: name as CommandOptNode["name"],
        value: value as CommandOptNode["value"],
        loc: createNodeLocation(initialContext, {
          line: data.line,
          index,
          offset: data.offset,
        }),
      }),
    ),
);

const arrowAhead = (arrows: readonly string[], ...after: Parser<any>[]) =>
  possibly(
    lookAhead(
      sequenceOf([
        whitespace,
        choice(arrows.map((arrow) => str(arrow))),
        ...after,
      ]),
    ),
  );

/** The captures begin at the first arrow with a blank on each side. */
const captureAhead = arrowAhead(
  [">", "->", ...ERROR_CAPTURE_ARROWS, ...TX_CAPTURE_ARROWS],
  whitespace,
);
const outputArrowAhead = arrowAhead([">"], whitespace);
const eventArrowAhead = arrowAhead(["->"]);
const errorArrowAhead = arrowAhead(ERROR_CAPTURE_ARROWS);
const txArrowAhead = arrowAhead(TX_CAPTURE_ARROWS, whitespace);
const txNameNext = possibly(lookAhead(sequenceOf([whitespace, txNameAhead])));
const optionAhead = possibly(
  lookAhead(sequenceOf([whitespace, optOperatorParser])),
);

const isLastParameter = possibly(
  lookAhead(sequenceOf([optionalWhitespace, choice([endOfLine, endOfInput])])),
);

const commandArgsParser = coroutine((run) => {
  let commandArgOrOpt: CommandArgExpressionNode;

  if (run(possibly(lookAhead(optOperatorParser)))) {
    commandArgOrOpt = run(commandOptParser);
  } else {
    commandArgOrOpt = run(expressionParser());
  }

  return commandArgOrOpt;
});

import { signatureParser } from "./signature";

/** After `def name` comes its signature, when it is a list. */
const takesSignature = (
  { module, name }: CommandName,
  before: readonly Node[],
): boolean =>
  name === "def" && (module ?? "std") === "std" && before.length === 1;

const lookedAtList = recursiveParser(() =>
  sequenceOf([lookAhead(char("[")), signatureParser]).map(([, node]) => node),
);

import { withoutMarks } from "./destructure";
export const COMMAND_PARSER_ERROR = "CommandParserError";

/**
 * `if c (A) else (B)` is `if c (A) (B)`, and `else if d (B) ...` is an `else`
 * whose block holds only that `if`: the tree has no word for either. An `else`
 * is looked for after a block, so it stays a word anywhere else.
 */
function withElse(
  { module, name }: CommandName,
  args: Node[],
): { args: Node[]; error?: { node: Node; message: string } } {
  const isBlock = (node?: Node) => node?.type === NodeType.BlockExpression;
  const isWord = (node: Node | undefined, word: string) =>
    node?.type === NodeType.Bareword && node.value === word;

  const at = args.findIndex(
    (a, i) => isWord(a, "else") && isBlock(args[i - 1]),
  );
  if (at < 0) return { args };
  const node = args[at];
  if (name !== "if" || (module ?? "std") !== "std")
    return { args, error: { node, message: "`else` belongs to an `if`" } };
  if (args.slice(0, at).filter(isBlock).length > 1)
    return {
      args,
      error: { node, message: "this `if` has its second block already" },
    };

  const before = args.slice(0, at);
  const rest = args.slice(at + 1);
  if (isWord(rest[0], "if")) {
    const inner = withElse({ module, name }, rest.slice(1));
    const loc = rest[0].loc && {
      start: rest[0].loc.start,
      end: rest.at(-1)!.loc!.end,
    };
    const nested: CommandExpressionNode = {
      type: NodeType.CommandExpression,
      ...(module ? { module } : {}),
      name,
      args: inner.args,
      opts: [],
      loc,
    } as CommandExpressionNode;
    const block = { type: NodeType.BlockExpression, body: [nested], loc };
    return { args: [...before, block as Node], error: inner.error };
  }
  if (rest.length !== 1 || !isBlock(rest[0]))
    return {
      args,
      error: {
        node,
        message:
          "after `else` comes a block `( ... )`, or `if` and its condition",
      },
    };
  return { args: [...before, rest[0]] };
}

export const endOfCommandParser = choice([endLine, lookAhead(endOfInput)]);

export const commandExpressionParser: NodeParser<CommandExpressionNode> =
  recursiveParser(() =>
    sequenceOf([
      optionalWhitespace,
      locate<CommandExpressionNode>(
        coroutine((run) => {
          const commandName: CommandName = run(commandNameParser);

          const { name, module } = commandName;
          if (name === "else" && !module)
            return run(
              fail(
                "`else` goes on the line that closes the block before it: `) else (`",
              ),
            );

          const commandArgsAndOpts: (
            | CommandArgExpressionNode
            | CommandOptNode
          )[] = [];

          if (
            run(
              possibly(
                lookAhead(
                  sequenceOf([
                    optionalWhitespace,
                    choice([endOfLine, endOfInput]),
                  ]),
                ),
              ),
            )
          ) {
            return [module, name, [], [], [], [], []];
          }

          do {
            /**
             * Check if there's a comment ahead but don't consume it
             * to avoid having an incorrect loc property
             */
            if (run(possibly(lookAhead(commentParser)))) {
              break;
            }

            // The captures come after the arguments and the options.
            if (run(captureAhead)) break;

            run(whitespace);

            const res: {
              isError: boolean;
              value: any;
            } = run(
              either(
                takesSignature(commandName, commandArgsAndOpts)
                  ? choice([lookedAtList, commandArgsParser])
                  : commandArgsParser,
              ),
            );

            if (res.isError) {
              run(addNewError(res.value));
              run(everyCharUntil(choice([whitespace, endOfLine])));
            } else {
              commandArgsAndOpts.push(res.value);
            }
          } while (!run(isLastParameter));

          // The captures, in any order:
          //   > $name _ [$a $b]     what the command gives, or its call returns
          //   !> / ?!> Name         what it refuses
          //   -> $tx / -*> $txs     the hash of its transaction, or of all
          //   -> Event [...]        what its transaction emits
          //   -!> / -?!> Name       how its transaction reverts
          let outputCapture: DestructureSlot[] | undefined;
          const eventCaptures: EventCaptureNode[] = [];
          const errorCaptures: ErrorCaptureNode[] = [];
          const txCaptures: TxCaptureNode[] = [];
          const refuse = (message: string) => {
            const { line, index, offset } = run(currentContexDataParser)!;
            return run(
              fail(
                `${CAPTURE_PARSER_ERROR}(${line}:${index - offset}): ${message}`,
              ),
            );
          };
          for (;;) {
            if (run(outputArrowAhead)) {
              run(whitespace);
              if (name === "assert" && (module ?? "std") === "std")
                return refuse(
                  "a comparison goes in brackets: assert [$a > $b]",
                );
              if (outputCapture)
                return refuse(
                  "one `>` names all that the command gives: `> $first $second`",
                );
              outputCapture = run(outputCaptureParser);
              if (!outputCapture!.length)
                return refuse(
                  "after `>` come the names of what the command gives: `> $name`",
                );
            } else if (run(txNameNext) || run(txArrowAhead)) {
              run(whitespace);
              txCaptures.push(run(txCaptureParser));
            } else if (run(eventArrowAhead)) {
              run(whitespace);
              eventCaptures.push(run(eventCaptureParser));
            } else if (run(errorArrowAhead)) {
              run(whitespace);
              errorCaptures.push(run(errorCaptureParser));
            } else break;
          }
          if (run(optionAhead))
            return refuse("the captures come after the options");

          const written = commandArgsAndOpts.filter(
            (cArg) => cArg.type !== NodeType.CommandOpt,
          );
          const { args, error } = withElse(commandName, written as Node[]);
          if (error) {
            const { line, col } = error.node.loc!.start;
            run(
              addNewError(
                `${COMMAND_PARSER_ERROR}(${line}:${col}): ${error.message}`,
              ),
            );
          }

          const opts = commandArgsAndOpts.filter(
            (cArg) => cArg.type === NodeType.CommandOpt,
          ) as CommandOptNode[];

          return [
            module,
            name,
            args,
            opts,
            eventCaptures,
            errorCaptures,
            txCaptures,
            outputCapture,
          ];
        }),
        ({
          data,
          index,
          result: [
            initialContext,
            [
              module,
              name,
              args,
              opts,
              eventCaptures,
              errorCaptures,
              txCaptures,
              outputCapture,
            ],
          ],
        }) => {
          const node: CommandExpressionNode = {
            type: NodeType.CommandExpression,
            ...(module ? { module } : {}),
            name: name as string,
            args: args as Node[],
            opts: opts as CommandOptNode[],
            loc: createNodeLocation(initialContext, {
              line: data.line,
              index,
              offset: data.offset,
            }),
          };
          if (outputCapture) {
            const { slots, live } = withoutMarks(
              outputCapture as DestructureSlot[],
            );
            node.outputCapture = slots;
            if (live.length) node.outputLive = live;
          }
          const evtCaptures = eventCaptures as EventCaptureNode[];
          if (evtCaptures && evtCaptures.length > 0) {
            node.eventCaptures = evtCaptures;
          }
          const errCaptures = errorCaptures as ErrorCaptureNode[];
          if (errCaptures && errCaptures.length > 0) {
            node.errorCaptures = errCaptures;
          }
          const hashCaptures = txCaptures as TxCaptureNode[];
          if (hashCaptures && hashCaptures.length > 0) {
            node.txCaptures = hashCaptures;
          }
          return node;
        },
      ),
      choice([
        commentParser,
        sequenceOf([optionalWhitespace, endOfCommandParser]),
      ]),
    ]).map(([, commandNode]) => {
      return commandNode;
    }),
  );
