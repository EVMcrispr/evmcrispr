export enum ASTType {
  Program = "Program",
}

export enum NodeType {
  AddressLiteral = "AddressLiteral",
  BoolLiteral = "BoolLiteral",
  BytesLiteral = "BytesLiteral",
  NumberLiteral = "NumberLiteral",
  StringLiteral = "StringLiteral",

  ArrayExpression = "ArrayExpression",
  BlockExpression = "BlockExpression",
  CallExpression = "CallExpression",
  CommandExpression = "CommandExpression",
  HelperFunctionExpression = "HelperFunctionExpression",

  Bareword = "Bareword",
  VariableIdentifier = "VariableIdentifier",

  DestructurePattern = "DestructurePattern",

  CommandOpt = "CommandOpt",
  NamedArg = "NamedArg",
  Signature = "Signature",
  EventCapture = "EventCapture",
  ErrorCapture = "ErrorCapture",
  TxCapture = "TxCapture",
}

export type LiteralExpression =
  | NodeType.AddressLiteral
  | NodeType.BoolLiteral
  | NodeType.BytesLiteral
  | NodeType.NumberLiteral
  | NodeType.StringLiteral;

export type Position = {
  line: number;
  col: number;
};

export type Location = {
  start: Position;
  end: Position;
};

export interface Node {
  type: NodeType;
  value?: any;
  loc?: Location;
}

export interface AddressLiteralNode extends Node {
  type: NodeType.AddressLiteral;
  value: string;
}

export interface BytesLiteralNode extends Node {
  type: NodeType.BytesLiteral;
  value: string;
}

export interface StringLiteralNode extends Node {
  type: NodeType.StringLiteral;
  value: string;
  /** Sentinel of the heredoc form (`<<<SOL … SOL`) the literal was written
   *  in, when it was; content is raw (no escape processing). */
  heredoc?: string;
}

export interface BooleanLiteralNode extends Node {
  type: NodeType.BoolLiteral;
  value: boolean;
}

export interface NumericLiteralNode extends Node {
  type: NodeType.NumberLiteral;
  value: string;
  power?: number;
  timeUnit?: string;
  /** Rate literal (`1000e18/mo`): divide by the time unit instead of multiplying. */
  perTime?: boolean;
}

export interface ArrayExpressionNode extends Node {
  type: NodeType.ArrayExpression;
  elements: Node[];
}

export interface BarewordNode extends Node {
  type: NodeType.Bareword;
  value: string;
}

export interface VariableIdentifierNode extends Node {
  type: NodeType.VariableIdentifier;
  /** The name, with its `$` and without the `!` of a live variable. */
  value: string;
  /** Written `$name!`: its value exists only while a transaction executes. */
  live?: boolean;
}

export interface CallExpressionNode extends Node {
  type: NodeType.CallExpression;
  target: ArgumentExpressionNode;
  method: string;
  args: Node[];
  /** On-chain read hop (`::!` instead of `::`): the target value — any
   *  expression, not just an address chain — becomes the read target of a
   *  core `read` constructed at assertion time. Only valid inside on-chain
   *  expressions, and always carries an inline ABI (`inputTypes`/
   *  `outputTypes`) — there is no composition-time address to fetch an
   *  ABI from. */
  bang?: boolean;
  /** Inline ABI input types, e.g. "(address)" — from ::{method(inputs)(outputs)} syntax. */
  inputTypes?: string;
  /** Inline ABI output types, e.g. "(uint256)" — from ::{method(inputs)(outputs)} syntax. */
  outputTypes?: string;
  /** Positional lens applied to the return value. `"$"` = take, `null` = skip,
   *  array = descend, `"..."` = rest marker (slots after it anchor from the end). */
  returnDestructure?: DestructureSlot[];
}

export interface HelperFunctionNode extends Node {
  type: NodeType.HelperFunctionExpression;
  /** Module namespace from `@module:name(...)` syntax. Absent = unqualified. */
  module?: string;
  name: string;
  args: ArgumentExpressionNode[];
  /** Rename target from `@name>@newName` — only meaningful inside a `load`
   *  import list; a semantic error anywhere else. */
  rename?: string;
  /** Set in the plain form of an on-chain definition (`plainForm`): it was
   *  written with a `!`. */
  wasOnchain?: boolean;
}

/** Recursive destructure slot: variable name, hole (null), or nested pattern.
 *  In return-value lenses the strings `"$"` (take) and `"..."` (rest marker)
 *  are also valid slots; command captures never produce them. */
export type DestructureSlot = string | null | DestructureSlot[];

export interface DestructurePatternNode extends Node {
  type: NodeType.DestructurePattern;
  /** Each slot is a variable name (with $), null (hole/skip), or nested pattern. */
  slots: DestructureSlot[];
  /** The names (with $) written with a `!`. */
  live?: string[];
}

export interface EventCaptureNode extends Node {
  type: NodeType.EventCapture;
  /** Optional contract address filter node ($var or address literal) */
  contractFilter?: Node;
  /** Event name, e.g. "Withdrawn" */
  eventName: string;
  /** Inline event param types, e.g. ["uint","address"] from Withdrawn(uint,address) */
  eventParams?: string[];
  /** Which occurrence of the event to capture (from #N syntax, 0-based) */
  occurrence?: number;
  /** Positional capture slots (variable names without $, null = skip, array = nested). */
  captures: DestructureSlot[];
}

export interface ErrorCaptureNode extends Node {
  type: NodeType.ErrorCapture;
  /**
   * When the failure this clause catches happens: "refusal" is a
   * build-time failure of the line itself (`!>` / `?!>`, never reaches
   * the chain); "revert" is an on-chain failure of its transaction
   * (`-!>` / `-?!>`).
   */
  timing: "refusal" | "revert";
  /** Error name (e.g. "InsufficientBalance"). Undefined = generic catch-all. */
  errorName?: string;
  /** Inline error param types from ErrorName(uint,address) syntax. */
  errorParams?: string[];
  /** If true, this is the optional arrow variant (no failure is not an error). */
  optional: boolean;
  /** Positional capture slots (variable names without $, null = skip, array = nested). */
  captures: DestructureSlot[];
  /** Variable name (without $) for boolean capture — mutually exclusive with captures. */
  boolVar?: string;
}

export interface TxCaptureNode extends Node {
  type: NodeType.TxCapture;
  /** Variable name (without $) the hash(es) bind to. */
  variable: string;
  /** `-*> $var` — capture every tx hash as an array. `-> $var` binds
   *  the last (primary) transaction's hash only. */
  all: boolean;
  /** Written `$>` or `$*>`, as in 0.11. */
  older?: true;
}

export interface CommandExpressionNode extends Node {
  type: NodeType.CommandExpression;
  module?: string;
  name: string;
  args: Node[];
  opts: CommandOptNode[];
  eventCaptures?: EventCaptureNode[];
  errorCaptures?: ErrorCaptureNode[];
  txCaptures?: TxCaptureNode[];
  /** What `> $name` names of what the command gives; without the $. */
  outputCapture?: DestructureSlot[];
  /** The names of `outputCapture` written with a `!`. */
  outputLive?: string[];
  /** `outputCapture`, when the command gives nothing by itself: what its
   *  call returns in a smart block. See `lineAsWritten`. */
  returnCapture?: DestructureSlot[];
  /** The names of `returnCapture` written with a `!`. */
  returnLive?: string[];
}

export interface CommandOptNode extends Node {
  type: NodeType.CommandOpt;
  name: string;
  value: ArgumentExpressionNode;
}

/** `name:value` inside helper parens (named argument) or an array literal
 *  (record entry — sugar for the `[name value]` pair). */
export interface NamedArgNode extends Node {
  type: NodeType.NamedArg;
  name: string;
  value: ArgumentExpressionNode;
}

/** What a definition takes and gives: `[amount: number  to: address = @me]`. */
export interface SignatureNode extends Node {
  type: NodeType.Signature;
  /** The same written between quotes, without the defaults. */
  value: string;
  params: {
    name: string;
    /** The token it is an amount of: `amount: uint256 of $token`. */
    of?: ArgumentExpressionNode;
    /** What it is when it is not given. */
    value?: ArgumentExpressionNode;
    loc?: Location;
  }[];
}

export interface BlockExpressionNode extends Node {
  type: NodeType.BlockExpression;
  /** Explicit smart payload (`!(...)`); ordinary blocks inherit context. */
  smart?: boolean;
  body: CommandExpressionNode[];
}

export type NodeWithArguments =
  | CommandExpressionNode
  | HelperFunctionNode
  | CallExpressionNode;

export type LiteralExpressionNode =
  | AddressLiteralNode
  | BooleanLiteralNode
  | BytesLiteralNode
  | NumericLiteralNode
  | StringLiteralNode;

export type PrimaryExpressionNode =
  | LiteralExpressionNode
  | BarewordNode
  | VariableIdentifierNode;

export type ArgumentExpressionNode =
  | ArrayExpressionNode
  | DestructurePatternNode
  | CallExpressionNode
  | HelperFunctionNode
  | NamedArgNode
  | PrimaryExpressionNode;

export type CommandArgExpressionNode =
  | ArgumentExpressionNode
  | BlockExpressionNode
  | CommandOptNode
  | SignatureNode;

export interface AST {
  type: ASTType;
  body: Node[];
}
