import type {
  Address,
  Hash,
  Hex,
  PublicClient,
  Transport,
  WalletClient,
} from "viem";
import type { ModuleAction, ModuleActionDescription } from "../types/actions";
import type { Report } from "../types/report";

/** What a module action's `send` is given: the host's wallet and clients,
 *  never a host type. Core passes its handler context as it is. */
export interface ModuleActionSendCtx {
  walletClient: WalletClient;
  getPublicClient(chainId?: number): PublicClient;
  /** Where it says what the user should know of what it sends. */
  report: Pick<Report, "note" | "warn"> & Partial<Pick<Report, "exact">>;
  /** The exact action the host explicitly approved. */
  reviewedAction?: ModuleAction;
  signal?: AbortSignal;
  /** Host-configured transports, keyed by chain id. */
  transports?: Record<number, Transport>;
  /** Optional ERC-4337 transport distinct from the host's chain RPC. */
  bundlerTransports?: Record<number, Transport>;
  /** The action was sent: its hash, for the action's box. */
  onSent?(hash: Hash): void;
}

/** One top-level call of a simulated action. */
export interface SimCallResult {
  /** False: reverted or halted. */
  success: boolean;
  returnData: Hex;
  /** Execution gas, without the intrinsic gas of a transaction. */
  gasUsed: bigint;
  /** State gas (EIP-8037), under a schedule that has it; 0 when the call
   *  failed (its state changes rolled back). */
  stateGasUsed?: bigint;
  /** Uncapped EIP-3529 refund for the call. Under "proof" this is a
   *  signed change to the transaction's running refund counter. */
  gasRefund?: bigint;
  logs: { address: Hex; topics: Hex[]; data: Hex }[];
  /** The revert or halt, when not a success. */
  error?: string;
  /** The steps the call was asked to `observe`, in order. */
  steps?: SimStep[];
}

/** One opcode a call ran, as `observe` reports it: before it runs. */
export interface SimStep {
  /** Its position among every step the call ran, from 0: two steps one
   *  after the other, whatever the depth, have consecutive indices. */
  index: number;
  opcode: number;
  /** The executing account (under a delegatecall, the caller's): the one
   *  whose storage SLOAD and SSTORE use. */
  address: Address;
  /** The top two stack words, top first (fewer on a shorter stack). */
  stack: bigint[];
}

/** What an extra opcode does, decided by the module: the backend pops the
 *  operands and applies the answer. */
export type SimOpcodeResult =
  | { push: bigint }
  | { write: { offset: bigint; data: Hex } }
  | { return: { offset: bigint; size: bigint } }
  | { fail: string };

/** An opcode a module's simulation adds for the calls it runs. `run` is
 *  synchronous and may be run again for the same call (a backend can
 *  replay a call after reading missing state). */
export interface SimOpcode {
  opcode: number;
  name: string;
  /** Stack operands it pops, top first. */
  pops: number;
  /** Fixed execution gas (0–65535). Defaults to 3. */
  baseGas?: number;
  /** Read a slice using zero-based operand indices. Only lengths within
   *  these inclusive bounds expand memory and pay 3 gas per 32-byte word.
   *  Nonempty reads past 4 MiB halt even with synthetic gas budgets. */
  memory?: {
    offsetOperand: number;
    lengthOperand: number;
    minLength: number;
    maxLength: number;
  };
  run(input: {
    /** The executing account (under a delegatecall, the caller's). */
    address: Address;
    operands: bigint[];
    /** Zero-padded slice, absent when unrequested or outside the bounds. */
    memory?: Hex;
    isStatic: boolean;
  }): SimOpcodeResult;
}

/** What a transaction changed, net: each value as it was before its first
 *  change, and as it is now; only those that differ. Each list is sorted
 *  ascending by address (slots then by slot). */
export interface SimStateChanges {
  balances: { address: Address; before: bigint; after: bigint }[];
  slots: { address: Address; slot: Hex; before: Hex; after: Hex }[];
  /** Code hashes. */
  codes: { address: Address; before: Hex; after: Hex }[];
}

/** What a simulation backend gives a module action's `simulate`. */
export interface ModuleActionSimCtx {
  chainId: number;
  /** Upstream block hash at the original fork height, when available. */
  blockHash?: Hex;
  blockNumber: bigint;
  timestamp: bigint;
  /** The base fee of the forked block: what a transaction that gives fees
   *  pays at least (`chargedFees`). */
  baseFee: bigint;
  /** One top-level call: no nonce change, no intrinsic gas, no fee. */
  call(args: {
    caller: Address;
    to: Address;
    data: Hex;
    value: bigint;
    gas: bigint;
    /** Unsigned 128-bit value seen by GASPRICE, default zero. A frame
     *  itself pays no fee here. */
    gasPrice?: bigint;
    isStatic: boolean;
    /** Emit EIP-7708's log for every value transfer to another account
     *  (the call's own value, CALL, CREATE, SELFDESTRUCT), where the value
     *  moves: from `0xff…fe`, topics Transfer(from, to), the amount as
     *  data. A reverted transfer's log goes with it. */
    transferLogs?: boolean;
    /** "hegota": the Hegota devnet's gas schedule (Amsterdam with EIP-8038's
     *  access costs; EIP-8037's state gas drawn from `stateGas` alone, a
     *  charge it cannot cover halting the call as out of gas). Without it,
     *  the forked chain's own rules. "proof" uses the proof-frame devnet's
     *  EIP-8038 prices and state-gas pool. */
    schedule?: "hegota" | "proof";
    /** Transaction refund counter at proof-frame entry, default zero. */
    priorGasRefund?: bigint;
    /** The call's state-gas pool under either frame schedule. */
    stateGas?: bigint;
    /** Opcodes to report in `steps`, wherever they run in the call: what a
     *  module checks a mempool's rules against. */
    observe?: readonly number[];
  }): Promise<SimCallResult>;
  checkpoint(): Promise<void>;
  commit(): Promise<void>;
  revert(): Promise<void>;
  /** The net changes since the first `checkpoint()` made through this
   *  context (what a POST_TX frame's TXTRACE reads). */
  stateChanges(): Promise<SimStateChanges>;
  getNonce(address: Address): Promise<bigint>;
  setNonce(address: Address, nonce: bigint): Promise<void>;
  getBalance(address: Address): Promise<bigint>;
  /** Sets an account's balance: what a module charges for a fee. */
  setBalance(address: Address, balance: bigint): Promise<void>;
  getCode(address: Address): Promise<Hex>;
  /** Whether an earlier call of this action reached `address` (EIP-2929):
   *  one action's calls share their warm addresses and slots, as one
   *  transaction's frames do. */
  isWarm(address: Address): boolean;
  /** Marks `address` warm for the action's later calls. */
  warm(address: Address): void;
  /** Runs `run` with these opcodes added to every call it makes. */
  withOpcodes<T>(
    opcodes: readonly SimOpcode[],
    run: () => Promise<T>,
  ): Promise<T>;
  /** The fork's synthetic hash for this action. */
  transactionHash: Hex;
  /** Where it says what the user should know of what it ran. */
  report: Pick<Report, "note" | "warn">;
}

/** What a simulated module action returns, as a fork records it. */
export interface SimulatedReceipt {
  status: "success";
  transactionHash: Hex;
  gasUsed?: bigint;
  logs: { address: Hex; topics: Hex[]; data: Hex; logIndex: number }[];
  [extra: string]: unknown;
}

export interface ModuleActionDef<D> {
  /** What a host's review shows. Called once, when the action is made. */
  describe(
    action: Omit<ModuleAction<D>, "description">,
  ): ModuleActionDescription;
  /** What executing the action does. */
  send(action: ModuleAction<D>, ctx: ModuleActionSendCtx): Promise<unknown>;
  /** What it does in a fork (`sim:fork`); without it, a fork refuses it. */
  simulate?(
    action: ModuleAction<D>,
    sim: ModuleActionSimCtx,
  ): Promise<SimulatedReceipt>;
}

export interface DefinedModuleAction<D> extends ModuleActionDef<D> {
  module: string;
  kind: string;
  /** The action, with its module's description. */
  create(fields: { chainId: number; from: Address; data: D }): ModuleAction<D>;
}

const defined = new Map<string, DefinedModuleAction<any>>();

/** A module action's definition, once its module's code is loaded. */
export function moduleActionDef(
  module: string,
  kind: string,
): DefinedModuleAction<unknown> | undefined {
  return defined.get(`${module}:${kind}`);
}

/**
 * A kind of action a module produces. List it in the module class's
 * `static readonly actions`, keyed by `kind`, so a host can send it.
 */
export function defineAction<D>(
  module: string,
  kind: string,
  def: ModuleActionDef<D>,
): DefinedModuleAction<D> {
  const action: DefinedModuleAction<D> = {
    ...def,
    module,
    kind,
    create(fields) {
      const action = { type: "module" as const, module, kind, ...fields };
      return { ...action, description: def.describe(action) };
    },
  };
  defined.set(`${module}:${kind}`, action);
  return action;
}
