/**
 * `@evmcrispr/sdk` — what a module is written with.
 *
 * A name is listed here when module authors need it. What only the programs
 * that run scripts use is in `@evmcrispr/sdk/host`, and what only the SDK's
 * own code uses is not exported.
 */
export type { Abi, Chain } from "viem";
export { BindingsManager } from "./BindingsManager";
export { EvmlModule } from "./EvmlModule";
export {
  BreakSignal,
  ContinueSignal,
  ControlFlowSignal,
  ErrorException,
  ErrorInvalid,
  ErrorNotFound,
  ExitSignal,
  ExperimentalDisabledError,
  HelperFunctionError,
  isChainFailure,
  ProjectionError,
  ReturnSignal,
  RevertError,
  rethrowUnanswered,
} from "./errors";
export { Module } from "./Module";
export {
  type Action,
  addNative,
  addToken,
  type BatchedAction,
  type ForkAction,
  isBatchedAction,
  isForkAction,
  isRpcAction,
  isSmartBatchAction,
  isTerminalAction,
  isTransactionAction,
  isWalletAction,
  type RpcAction,
  type TerminalAction,
  type TransactionAction,
  type WalletAction,
  writeStorage,
} from "./types/actions";
export {
  type ArrayExpressionNode,
  type AST,
  type BarewordNode,
  type BlockExpressionNode,
  type CallExpressionNode,
  type CommandExpressionNode,
  type DestructurePatternNode,
  type DestructureSlot,
  type HelperFunctionNode,
  type Node,
  NodeType,
  type SignatureNode,
} from "./types/ast";
export {
  type Binding,
  BindingsSpace,
  type DefHelperValue,
  type DefValue,
  type ImportValue,
  type Nullable,
} from "./types/bindings";
export type {
  ArgCompletionFn,
  CompletionItem,
  CompletionOverrides,
} from "./types/completions";
export type {
  DeclaredErrorDef,
  DeclaredErrorField,
  DeclaredErrors,
  FailFn,
  NoDeclaredErrors,
} from "./types/declaredErrors";
export type { EntryHandle, Eta, Step } from "./types/entries";
export type {
  BatchableSpec,
  BatchContext,
  CommandImportMap,
  HelperArgDefEntry,
  HelperFunction,
  HelperImportMap,
  ICommand,
  IModuleConstructor,
  ModuleContext,
  NodesInterpreters,
  PreparedAction,
  PreparedActions,
} from "./types/modules";
export type { ActionOutcome, WatchContext } from "./types/outcomes";
export type { OutputDef } from "./types/outputs";
export type { CommandReport, Report } from "./types/report";
export type { Reading, Stage, Task } from "./types/task";
export {
  abiResult,
  abiValues,
} from "./utils/abiNumbers";
export { abiBindingKey, fetchAbi } from "./utils/abis";
export {
  type AddressInfo,
  classifyAddress,
  detectDelegation,
  isContract,
} from "./utils/address-info";
export { fetchAddressTransactions } from "./utils/address-transactions";
export { AddressMap, AddressSet, sameAddress } from "./utils/addresses";
export {
  checkOpts,
  getOptValue,
  isBoolean,
  isHexString,
  isNum,
  isString,
} from "./utils/args";
export {
  artifactName,
  downloadProgress,
  type FetchContext,
  fetchArtifact,
  fetchFile,
} from "./utils/artifacts";
export {
  assertionBrackets,
  assertionForm,
  isComparison,
  wordOf,
} from "./utils/assertionForm";
export {
  asCalls,
  type BlockOptions,
  collectBlock,
  type PlainCall,
  passedOnContext,
  unseenBy,
} from "./utils/block";
export {
  chainArgType,
  chainIdForName,
  chainNameForId,
  chainNames,
  resolveChainId,
  resolveChainNode,
  trackChainAssignment,
} from "./utils/chainArgType";
export {
  explorerLink,
  registeredChain,
  resolveChain,
  synthesizeChain,
  viemChainById,
} from "./utils/chains";
export {
  type ArithmeticTree,
  checkedInteger,
  checkedRange,
  evaluateCheckedExpression,
  INT256_MAX,
  isSignedInteger,
  markSignedInteger,
  mayBeOperator,
  parseCheckedExpression,
  roundExactInteger,
} from "./utils/checkedArithmetic";
export { assertTxHash, clientFor } from "./utils/clients";
export {
  asCondition,
  asNum,
  compareSymbol,
  naturalCompare,
  valueEq,
  valueKey,
} from "./utils/compare";
export {
  checkConfigAccess,
  parseConfigVarName,
  readConfigValue,
} from "./utils/configVars";
export {
  type EtherscanSourceResult,
  etherscanUrl,
  fetchContractCreation,
  fetchVerifiedContract,
  fetchVerifiedContractFull,
  hasEtherscanAccess,
  type VerifiedContractInfo,
} from "./utils/contract-verification";
export { defineErrors } from "./utils/declaredErrors";
export {
  type CommandConfig,
  type CommandContext,
  checkOutputs,
  defineCommand,
} from "./utils/defineCommand";
export {
  defineHelper,
  type HelperConfig,
  type HelperContext,
} from "./utils/defineHelper";
export { defineModule, type ModuleDefinition } from "./utils/defineModule";
export { encodeBatchExecute } from "./utils/delegated-batch";
export { described, descriptionOf } from "./utils/described";
export {
  actionFunction,
  coerceAbiArgs,
  coerceAbiValue,
  constructorInputs,
  encodeAction,
  encodeCalldata,
  encodeConstructorParams,
  encodeParams,
  encodeSignatureCall,
  getEncodedCall,
  nativeValue,
  normalizeSignature,
  wholeBytes,
} from "./utils/encoders";
export { normalizeEnsName, resolveName } from "./utils/ens";
export { describeRevertData, extractRevertData } from "./utils/error-capture";
export { errorAbiFromSignature, errorSelector } from "./utils/error-signatures";
export { type EventLog, fetchEventLogs } from "./utils/eventLogs";
export { decodeNativeLog, NATIVE_LOG_ADDRESS } from "./utils/events";
export { evmlCommand, evmlHelper } from "./utils/evmlDefinition";
export { failureText } from "./utils/failure";
export { blobFeeFromHistory, chargedFees, unpaidFeeError } from "./utils/fees";
export { expWad, lnWad, log2, rpow } from "./utils/fixed";
export {
  chainLabel,
  compactAmount,
  nativeAmount,
  outsideText,
  tokenAmountFormatter,
  tokenLabel,
  tokenMeta,
  truncateAddress,
} from "./utils/format";
export { commaListItems, listItems, lowerFirst } from "./utils/formatters";
export { isCrossChainProxy } from "./utils/gateway";
export { parseImportList } from "./utils/imports";
export { assertTypedDataIntegers, mapJsonNumbers } from "./utils/json";
export { requireLive } from "./utils/live";
export { decodeLocalCall } from "./utils/localAbi";
export {
  checkLogOrigin,
  checkReceiptEvents,
  matchingLogs,
  receiptLogs,
  withReceiptChecks,
} from "./utils/logs";
export { modularPower } from "./utils/modular";
export { resolveModuleSource } from "./utils/moduleSource";
export { Num } from "./utils/Num";
export { isNamedArgNode, partitionHelperArgs } from "./utils/namedArgs";
export { fetchVerifiedNpmFile } from "./utils/npmRegistry";
export { overlaid } from "./utils/offchain";
export { conformToAbi } from "./utils/paramTypes";
export {
  isSignature,
  type ParsedSignature,
  parseSignature,
  signatureIssues,
  signatureItems,
  signatureNodes,
  signatureOf,
  unknownType,
} from "./utils/parseSignature";
export { type PassedOn, passOn } from "./utils/passOn";
export {
  asWritten,
  chainName,
  functionName,
  type Given,
  isUnlimited,
  Phrase,
  phrase,
  type Said,
  tokenAmount,
  tokenSymbol,
  webLink,
} from "./utils/phrase";
export { addressFromSlot, fetchImplementationAddress } from "./utils/proxies";
export {
  type EnsResolver,
  makeEnsResolver,
  renderAbiData,
  renderAbiValue,
} from "./utils/renderEvmlValue";
export {
  type ArgDef,
  type ChainDef,
  type ConfigDef,
  type CustomArgType,
  type CustomArgTypes,
  coerceArgType,
  fieldItem,
  type ModuleChainDef,
  type OptDef,
  validateArgType,
  variableItem,
} from "./utils/schema";
export { withSender } from "./utils/sender";
export {
  findAbiFunctionBySelector,
  lookupFunctionSignature,
} from "./utils/signatures";
export {
  activeSimMode,
  type CallFrame,
  type ComposeCtx,
  type ComposeFork,
  type ComposeTx,
  type DeliveryContext,
  defineRelay,
  type OpenCalls,
  type PendingTask,
  type ReceiptLog,
  type Relay,
  type RelaySourceEvent,
  type RootSimulation,
  type SimCapability,
  type SimulatedTransfer,
  type SimulationProvider,
  type SimulationScope,
  type SimulationSession,
  simulatedTransfers,
} from "./utils/simulation";
export {
  collectSources,
  fetchSource,
  isSourceUrl,
  resolveSource,
  type SourceLanguage,
} from "./utils/sources";
export {
  etaFrom,
  isNear,
  LONGEST_WAIT_SECONDS,
  optionalRead,
  sighting,
  stageTiming,
  tokenVoteStage,
  utcLabel,
  wallTime,
} from "./utils/stages";
export {
  type AddressRef,
  type AmountRef,
  account,
  atLeast,
  balanceChecks,
  budgetedRead,
  type Candidate,
  type CompanionView,
  collectSuggestions,
  contract,
  defineEvent,
  type EventDef,
  type EventImportMap,
  type EventLogs,
  exactly,
  GAS_ALLOWANCE_FACTOR,
  type LineTemplate,
  lastBy,
  line,
  MAX_SUGGESTION_LOGS,
  MAX_SUGGESTION_READS,
  type NativeRun,
  type RawLog,
  type SentencePart,
  type SuggestEnv,
  type Suggestion,
  type SuggestionRef,
  safeSymbol,
  sameValue,
  say,
  stateCandidate,
  suggestionLogs,
  type TokenInfo,
  type TokenRef,
  token,
} from "./utils/suggestions";
export {
  asTask,
  checkReal,
  complete,
  defineTaskKind,
  detailOf,
  endLive,
  happen,
  hasStarted,
  openTask,
  reference,
  simulatedOutcome,
  simulatedTasks,
  type TaskEnd,
  type TaskEvent,
  type TaskEventContext,
  type TaskKind,
  type TaskOutcome,
  TaskReference,
  taskOf,
  taskValues,
} from "./utils/taskReference";
export { timeText, timeUnits } from "./utils/time";
export { fetchTokenHoldings } from "./utils/token-holdings";
export {
  fetchTokenList,
  symbolInList,
  type TokenListEntry,
  tokenInList,
  tokenSymbolCompletions,
} from "./utils/tokenlist";
export {
  applySlippageDown,
  applySlippageUp,
  defaultDeadline,
  pctToBps,
  WRAPPED_NATIVE,
} from "./utils/trade";
export {
  applyTransactionOptions,
  transactionFeeOpts,
  transactionValue,
} from "./utils/transaction-options";
export {
  type Address,
  address,
  type Bool,
  type Bytes,
  bytes,
  type Data,
  dataOf,
  isTagged,
  type Text,
  text,
  tupleNames,
  unwrap,
  type Value,
} from "./utils/value";
export { splitReadAbiSignature } from "./utils/web3";
export {
  fetchGraphql,
  fetchJson,
  type WebRequest,
  WebRequestError,
} from "./utils/webRequest";
