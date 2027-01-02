import type {
  Action,
  CommandExpressionNode,
  DeclaredErrorFieldValue,
  HelperFunctionNode,
  Node,
} from "./types";

function defineNonEnumerable(
  instance: Record<string, any>,
  name: string,
  value: any,
) {
  Object.defineProperty(instance, name, { value, enumerable: false });
}

/**
 * An options object
 * @category Error
 */
export type ErrorOptions = {
  /**
   * The error's name.
   */
  name?: string;
  /**
   * The error's code.
   */
  code?: string;
};

/**
 * A general error that denotes something unexpected happened.
 * @category Error
 */
export class ErrorException extends Error {
  constructor(
    message = "An unexpected error happened.",
    options: ErrorOptions = {},
  ) {
    super(message);
    // We define these as non-enumarable to prevent them
    // from appearing with the error in the console.
    defineNonEnumerable(this, "name", options.name || this.constructor.name);
    defineNonEnumerable(this, "code", options.code || this.constructor.name);
  }
}

/**
 * The resource doesn’t seem to be valid.
 * @category Error
 */
export class ErrorInvalid extends ErrorException {
  constructor(
    message = "The resource doesn't seem to be valid.",
    { code = "ErrorInvalid", name = "ErrorInvalid" }: ErrorOptions = {},
  ) {
    super(message, { code, name });
  }
}

/**
 * The resource couldn’t be found.
 * @category Error
 */
export class ErrorNotFound extends ErrorException {
  constructor(
    message = "The resource couldn't be found.",
    { code = "ErrorNotFound", name = "ErrorNotFound" }: ErrorOptions = {},
  ) {
    super(message, { code, name });
  }
}

/**
 * The requested module/command/helper/option is experimental and
 * `VITE_PUBLIC_EXPERIMENTAL` is not enabled.
 * @category Error
 */
export class ExperimentalDisabledError extends ErrorException {
  constructor(
    message = "This feature is experimental and not enabled.",
    {
      code = "ExperimentalDisabledError",
      name = "ExperimentalDisabledError",
    }: ErrorOptions = {},
  ) {
    super(message, { code, name });
  }
}

export class ErrorConnection extends ErrorException {
  constructor(
    message = "An error happened while communicating with a remote server.",
    { code = "ErrorConnection", name = "ErrorConnection" }: ErrorOptions = {},
  ) {
    super(message, { code, name });
  }
}

export class ErrorUnexpectedResult extends ErrorException {
  constructor(
    message = "The resource doesn’t correspond to the expected result.",
    {
      code = "ErrorUnexpectedResult",
      name = "ErrorUnexpectedResult",
    }: ErrorOptions = {},
  ) {
    super(message, { code, name });
  }
}

export class NodeError extends ErrorException {
  constructor(
    nodeName: string,
    { loc }: Node,
    msg: string,
    { code = "NodeError", name = "NodeError" }: ErrorOptions = {},
  ) {
    let location = "";
    if (loc) {
      const { start, end } = loc;
      location = `${start.line}:${start.col},${end.line}:${end.col}`;
    }
    super(`${nodeName}(${location}): ${msg}`, { code, name });
  }
}
export class CommandError extends NodeError {
  constructor(
    c: CommandExpressionNode,
    msg = "an error happened while executing the command",
    { code = "CommandError", name = "CommandError" }: ErrorOptions = {},
  ) {
    const commandName = `${c.module ? `${c.module}:` : ""}${c.name}`;
    super(commandName, c, msg, { code, name });
  }
}

export class HelperFunctionError extends NodeError {
  constructor(
    h: HelperFunctionNode,
    msg = "an error happened while executing the helper",
    {
      code = "HelperFunctionError",
      name = "HelperFunctionError",
    }: ErrorOptions = {},
  ) {
    super(`@${h.name}`, h, msg, { code, name });
  }
}

export class ExpressionError extends NodeError {
  constructor(
    n: Node,
    message = "an error happened with an expression",
    { code = "ExpressionError", name = "ExpressionError" }: ErrorOptions = {},
  ) {
    super(name, n, message, { code, name });
  }
}

/**
 * One side of an on-chain assertion failed to compile. Carries the span of
 * the offending side (the subject or the expected expression) rather than
 * the whole command, so an editor can mark the exact expression; the
 * interpreter rethrows it untouched like every NodeError. Whole-assertion
 * checks stay plain errors and get the command span from CommandError.
 * @category Error
 */
export class CompileError extends NodeError {
  constructor(
    n: Node,
    message = "the expression failed to compile",
    { code = "CompileError", name = "CompileError" }: ErrorOptions = {},
  ) {
    super(name, n, message, { code, name });
  }
}

/**
 * A blockchain transaction revert carrying the raw ABI-encoded revert data.
 * Used by error capture (`-!>` / `-?!>`) to decode revert reasons and custom errors.
 * @category Error
 */
export class RevertError extends ErrorException {
  revertData: `0x${string}` | undefined;
  /** A mined revert consumes a nonce. An estimate that reverted has no block. */
  readonly blockNumber?: bigint;
  constructor(
    message: string,
    revertData?: `0x${string}`,
    blockNumber?: bigint,
  ) {
    super(message, { name: "RevertError", code: "RevertError" });
    this.revertData = revertData;
    this.blockNumber = blockNumber;
  }
}

/**
 * A named refusal a command or helper declared in its `errors` block and
 * raised with the run context's `fail`. It carries the declaration's ABI
 * encoding as `revertData` so error captures (`-!>` / `-?!>`) decode it
 * exactly like a contract's custom error — but it is an off-chain
 * module-contract failure, not proof that the chain reverted, so it is
 * deliberately NOT a `RevertError` and never an `isChainFailure`.
 * @category Error
 */
export class DeclaredError extends ErrorException {
  /** The declared name, e.g. `BelowMinimum`. */
  readonly errorName: string;
  /** The validated fields, in declaration order, as ABI-ready values. */
  readonly fields: Readonly<Record<string, DeclaredErrorFieldValue>>;
  /** The ABI-encoded custom error: selector plus encoded fields. */
  readonly revertData: `0x${string}`;

  constructor(
    errorName: string,
    /** The raise-site message, written where the failure is detected. */
    message: string,
    fields: Readonly<Record<string, DeclaredErrorFieldValue>>,
    revertData: `0x${string}`,
  ) {
    super(message, { name: "DeclaredError", code: "DeclaredError" });
    this.errorName = errorName;
    this.fields = fields;
    this.revertData = revertData;
  }
}

/** Where a command starts in the script: its line from 1, its column from 0. */
export interface SourcePlace {
  line: number;
  col: number;
}

/** Why a read could not be answered after the script's earlier actions. Plain
 *  data, the only part of the failure that a host is given besides its text:
 *  no request, signature or client belongs in it. */
export interface ProjectionDiagnostic {
  /** Stable, for a program: "missing-capability", "unknown-route". */
  reason: string;
  /** What is wrong and what to do about it, without a full stop. */
  message: string;
  /** What was asked: an RPC method, a typed operation. */
  operation?: string;
  backend?: string;
  chainId?: number;
  /** The command whose action the state includes. */
  action?: SourcePlace;
  /** The command that read it. */
  read?: SourcePlace;
}

/**
 * The state after the script's earlier actions could not be had: no backend
 * can run them, the route of a batch is not known. It says nothing of the
 * contract that was read, so it is never an empty answer: the run ends with
 * it even when what was reading goes on without the value.
 * @category Error
 */
export class ProjectionError extends ErrorException {
  readonly diagnostic: Readonly<ProjectionDiagnostic>;

  constructor(
    message: string,
    details: Omit<ProjectionDiagnostic, "message">,
    /** The action that it could not go past. */
    readonly failedAction?: Action,
  ) {
    super(message, { name: "ProjectionError", code: "ProjectionError" });
    defineNonEnumerable(this, "failedAction", failedAction);
    const { reason, operation, backend, chainId, action, read } = details;
    this.diagnostic = {
      reason,
      message,
      operation,
      backend,
      chainId,
      action,
      read,
    };
  }
}

/** The projection failure that `error` is or comes from. */
export function projectionFailure(error: unknown): ProjectionError | undefined {
  let link = error;
  for (let depth = 0; link && depth < 12; depth++) {
    if (link instanceof ProjectionError) return link;
    link = (link as { cause?: unknown }).cause;
  }
}

/** What a host shows or stores of why a run failed, beside its message. */
export const failureDiagnostic = (
  error: unknown,
): Readonly<ProjectionDiagnostic> | undefined =>
  projectionFailure(error)?.diagnostic;

/** viem's errors for a request that came back with no answer about the
 *  chain. By name, since a module may carry its own copy of viem. */
const UNANSWERED = new Set([
  "HttpRequestError",
  "TimeoutError",
  "WebSocketRequestError",
  "SocketClosedError",
  "ProviderDisconnectedError",
  "ChainDisconnectedError",
]);

/** Codes an RPC gives only to a call that ran: a revert, a VM error. */
const EXECUTED_CODES = new Set([3, -32015]);

/** What nodes say of a call that ran and failed. Anything else an RPC
 *  answers with (a rate limit, a missing block, "internal error") is its own
 *  trouble, and every provider words that differently. */
const EXECUTED =
  /revert|invalid opcode|bad instruction|out ?of ?gas|gas required exceeds|invalid jump|stack ?(under|over)flow|VM (execution|exception)|EVM error/i;

/** How a simulation that runs here says that the RPC it forks failed. */
const FORK_UNANSWERED = /upstream RPC|error sending request/i;

interface Failure {
  name?: string;
  code?: unknown;
  shortMessage?: string;
  message?: string;
  details?: string;
  raw?: unknown;
  data?: unknown;
  revertData?: unknown;
  cause?: unknown;
}

const failureText = ({ details, shortMessage, message }: Failure): string =>
  details || shortMessage || message || "";

/** Data the contract returned with its revert: proof that it was asked. */
const hasRevertData = ({ raw, data, revertData }: Failure): boolean =>
  [raw, data, (data as Failure | undefined)?.data, revertData].some(
    (bytes) => typeof bytes === "string" && /^0x[0-9a-f]{8}/i.test(bytes),
  );

/** The link of `error`'s chain of causes that says the network did not
 *  answer, if that is why it failed. */
function unansweredIn(error: unknown): Failure | undefined {
  const links: Failure[] = [];
  for (
    let link = error as Failure | undefined;
    link && links.length < 12;
    link = link.cause as Failure | undefined
  )
    links.push(link);
  if (links.some(hasRevertData)) return undefined;
  return links.find((link) => {
    if (UNANSWERED.has(link.name ?? "")) return true;
    const text = failureText(link);
    if (link.name === "RpcRequestError")
      return !EXECUTED_CODES.has(Number(link.code)) && !EXECUTED.test(text);
    return !link.cause && FORK_UNANSWERED.test(text) && !EXECUTED.test(text);
  });
}

/**
 * For the `catch` of a read whose failure means something ("it reverted, so
 * this is not a Safe"): throws when the read failed because the network did
 * not answer, which says nothing about the contract, and returns when the
 * contract is what refused.
 */
export function rethrowUnanswered(error: unknown): void {
  const projection = projectionFailure(error);
  if (projection) throw projection;
  const failure = unansweredIn(error);
  if (!failure) return;
  // What an RPC says is in the details; a failed request's may hold its URL.
  const why = (
    (failure.name !== "RpcRequestError" && failure.shortMessage) ||
    failureText(failure)
  ).trim();
  const unanswered = new ErrorException(
    `the network did not answer, try again${why ? ` (${why.replace(/\.$/, "")})` : ""}`,
  );
  unanswered.cause = error;
  throw unanswered;
}

/** viem error names that mean "the chain executed the call and it did not
 *  produce a value": a revert (with or without a reason), or a response the
 *  ABI cannot decode because there was nothing there — a call into an
 *  address with no code, which on-chain leaves the core's `read` with no
 *  word to splice and so reverts too. */
const CHAIN_FAILURE_NAMES = new Set([
  "ContractFunctionRevertedError",
  "ExecutionRevertedError",
  "RawContractError",
  "AbiDecodingZeroDataError",
  "ContractFunctionZeroDataError",
  "RevertError",
]);

/**
 * Whether an error means the CHAIN rejected a read, as opposed to the
 * script being wrong about it (no ABI, bad target, unknown variable) or the
 * node being unreachable.
 *
 * The distinction is what makes an off-chain revert probe honest: `@reverts`
 * may only answer `true` for a failure the on-chain `isValid()` primitive
 * would also see. Errors are walked through their `cause` chain, since
 * viem nests the revert several wrappers deep and the interpreter adds its
 * own node-located error on top.
 */
export function isChainFailure(err: unknown): boolean {
  if (projectionFailure(err)) return false;
  if (unansweredIn(err)) return false;
  for (let e: unknown = err, depth = 0; e && depth < 10; depth++) {
    if (e instanceof Error && CHAIN_FAILURE_NAMES.has(e.name)) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Base class for interpreter control-flow signals (`exit`, `loop break`,
 * `loop continue`, `def return`). Not errors — they unwind interpretation
 * to the construct that handles them. The interpreter re-throws them
 * untouched instead of wrapping them in a `CommandError`.
 * @category Error
 */
export class ControlFlowSignal extends ErrorException {
  /** Actions the interrupted block(s) produced before the signal, collected
   *  while unwinding so the construct that catches the signal can still
   *  return them (execution mode has already streamed them through the
   *  action callback; collection mode would otherwise lose them). */
  actions: Action[] = [];
}

/**
 * Thrown by the `exit` command to cleanly stop script execution.
 * Signals an intentional early stop, never caught by loops or defs.
 * @category Error
 */
export class ExitSignal extends ControlFlowSignal {
  constructor(
    message?: string,
    { code = "ExitSignal", name = "ExitSignal" }: ErrorOptions = {},
  ) {
    super(message ?? "Script execution stopped by exit.", { code, name });
  }
}

/**
 * Thrown by `loop break`; caught by the nearest enclosing `loop`.
 * @category Error
 */
export class BreakSignal extends ControlFlowSignal {
  constructor(
    message?: string,
    { code = "BreakSignal", name = "BreakSignal" }: ErrorOptions = {},
  ) {
    super(message ?? '"loop break" can only be used inside a loop block', {
      code,
      name,
    });
  }
}

/**
 * Thrown by `loop continue`; caught by the nearest enclosing `loop`.
 * @category Error
 */
export class ContinueSignal extends ControlFlowSignal {
  constructor(
    message?: string,
    { code = "ContinueSignal", name = "ContinueSignal" }: ErrorOptions = {},
  ) {
    super(message ?? '"loop continue" can only be used inside a loop block', {
      code,
      name,
    });
  }
}

/**
 * Thrown by `def return`; caught by the enclosing def command body.
 * @category Error
 */
export class ReturnSignal extends ControlFlowSignal {
  constructor(
    message?: string,
    { code = "ReturnSignal", name = "ReturnSignal" }: ErrorOptions = {},
  ) {
    super(
      message ?? '"def return" can only be used inside a def command body',
      { code, name },
    );
  }
}
