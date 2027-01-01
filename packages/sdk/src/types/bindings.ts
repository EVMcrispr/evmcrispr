import type { AstSymbol } from "jsymbol";
import type { Param } from "../utils/encoders";
import type {
  ArgDef,
  ArgType,
  ConfigDef,
  CustomArgTypes,
  OptDef,
} from "../utils/schema";
import type { Value } from "../utils/value";
import type { Abi } from ".";
import type { CommandExpressionNode, Node } from "./ast";
import type {
  CommandFunction,
  Commands,
  HelperArgDefEntry,
  HelperFunction,
  HelperFunctions,
} from "./modules";

export enum BindingsSpace {
  USER = "USER",
  ABI = "ABI",
  MODULE = "MODULE",
  CACHE = "CACHE",
  DEF = "DEF",
  IMPORT = "IMPORT",
}

export type Nullable<T> = T | null;

/** What a value was computed from. Only the interpreter looks into it. */
export type BindingOrigin = ReadonlySet<object>;

export interface IBinding<V> extends AstSymbol<BindingsSpace> {
  type: BindingsSpace;
  value: Nullable<V>;
  /** Of a variable: see `BindingsManager.origin`. */
  origin?: BindingOrigin;
  parent?: IBinding<V>;
}

export type NoNullableBinding<B extends Binding = Binding> = Omit<
  B,
  "value"
> & {
  value: NonNullable<B["value"]>;
};

export type ModuleData = {
  commands: Commands<any>;
  helpers: HelperFunctions<any>;
  /** Return type declared by each helper (keyed by helper name). */
  helperReturnTypes?: Record<string, ArgType>;
  /** The same as it is written in a definition, `uint256` and not `number`. */
  helperResults?: Record<string, string>;
  /** Whether each helper accepts arguments (keyed by helper name). */
  helperHasArgs?: Record<string, boolean>;
  /** Argument definitions for each helper (keyed by helper name). */
  helperArgDefs?: Record<string, HelperArgDefEntry[]>;
  /** Human-readable descriptions for each helper (keyed by helper name). */
  helperDescriptions?: Record<string, string>;
  /** Registry keys that are on-chain faces (`name!` — keyed by that full
   *  registry key, value always true). */
  helperOnchain?: Record<string, boolean>;
  /** Declared `batchable: false` flags (keyed by helper name; only
   *  false values are recorded). */
  helperBatchable?: Record<string, boolean>;
  /** Helpers declared `switchesChain` (only true values recorded). */
  helperSwitchesChain?: Record<string, boolean>;
  /** On-chain faces that check the number of their arguments themselves. */
  helperCountsOwnArgs?: Record<string, boolean>;
  /** Human-readable descriptions for each command (keyed by command name). */
  commandDescriptions?: Record<string, string>;
  /** Module constants (zero-arg `@NAME` values). */
  constants?: Record<string, string>;
  types?: CustomArgTypes;
  /** Declared config variables (`$<module>:<name>`). */
  configs?: ConfigDef[];
  /** External module whose contents could not be fetched during analysis;
   *  unknown-name/arity/import checks are suppressed for it. */
  opaque?: boolean;
  /** Script-derived schema (inline `module` block or `load --from`) — not a
   *  real registry-loaded module; may be freely re-synthesized. */
  synthetic?: boolean;
  /** Command names omitted from `commands` because they are experimental
   *  and `VITE_PUBLIC_EXPERIMENTAL` is not enabled. */
  experimentalCommands?: string[];
  /** Helper names omitted from `helpers` for the same reason. */
  experimentalHelpers?: string[];
};

export interface AbiBinding extends IBinding<Abi> {
  type: BindingsSpace.ABI;
}

export interface ModuleBinding extends IBinding<ModuleData> {
  type: BindingsSpace.MODULE;
}

export interface UserBinding extends IBinding<Value> {
  type: BindingsSpace.USER;
  /** Editor fallback for an expression the prewarm walk could not evaluate. */
  syntax?: Node;
}

export interface CacheBinding extends IBinding<Param | Value> {
  type: BindingsSpace.CACHE;
}

interface DefValueBase {
  returnAbiType?: import("viem").AbiParameter;
  argDefs: ArgDef[];
  optDefs?: OptDef[];
  returnType?: ArgType;
  bodyNode: Node;
  /** The module that hands it out, of an on-chain one (`EvmlModule`). */
  module?: string;
  /** The original `def` command node, for slicing the def's source back
   *  out of the script. Absent on synthetic defs (on-chain helper proxies). */
  node?: CommandExpressionNode;
}

export interface DefCommandValue extends DefValueBase {
  kind: "command";
  run: CommandFunction;
}

export interface DefHelperValue extends DefValueBase {
  kind: "helper";
  run: HelperFunction;
  /** What `@x` is when only `@x!` is defined: the same without its `!`. */
  plain?: DefHelperValue;
}

export type DefValue = DefCommandValue | DefHelperValue;

export interface DefBinding extends IBinding<DefValue> {
  type: BindingsSpace.DEF;
}

/** An unqualified name bound by a `load` import list. Identifiers are keyed
 *  like DEF: `@name` for helpers/constants, bare `name` for commands. The
 *  value records which module export the name is frozen to. */
export type ImportValue = {
  /** Real module name (namespaces are never aliased). */
  module: string;
  /** The export's local name on that module (before any `>` rename). */
  name: string;
  kind: "command" | "helper" | "constant";
};

export interface ImportBinding extends IBinding<ImportValue> {
  type: BindingsSpace.IMPORT;
}

export type Binding =
  | AbiBinding
  | ModuleBinding
  | UserBinding
  | CacheBinding
  | DefBinding
  | ImportBinding;

export type NullableBinding<B extends Binding = Binding> = Omit<B, "value"> & {
  value: null | B["value"];
};

export type RelativeBinding<B extends BindingsSpace> =
  B extends BindingsSpace.ABI
    ? AbiBinding
    : B extends BindingsSpace.MODULE
      ? ModuleBinding
      : B extends BindingsSpace.USER
        ? UserBinding
        : B extends BindingsSpace.CACHE
          ? CacheBinding
          : B extends BindingsSpace.DEF
            ? DefBinding
            : B extends BindingsSpace.IMPORT
              ? ImportBinding
              : unknown;

export type RelativeNullableBinding<B extends BindingsSpace> =
  B extends BindingsSpace.ABI
    ? NullableBinding<AbiBinding>
    : B extends BindingsSpace.MODULE
      ? NullableBinding<ModuleBinding>
      : B extends BindingsSpace.USER
        ? NullableBinding<UserBinding>
        : B extends BindingsSpace.CACHE
          ? NullableBinding<CacheBinding>
          : B extends BindingsSpace.DEF
            ? NullableBinding<DefBinding>
            : B extends BindingsSpace.IMPORT
              ? NullableBinding<ImportBinding>
              : any;
