/**
 * `@evmcrispr/sdk/host` — what the programs that read, check and run scripts
 * use: the interpreter, the editor, the CLI and the apps. A module does not
 * need it.
 */

export {
  CommandError,
  DeclaredError,
  type ErrorOptions,
  ExpressionError,
  failureDiagnostic,
  NodeError,
  type ProjectionDiagnostic,
  projectionFailure,
  type SourcePlace,
} from "./errors";
export { IPFS_GATEWAY, IPFSResolver } from "./IPFSResolver";
export { notePreparedTransaction } from "./Module";
export type { OperatorKind } from "./onchain/composition";
export { plannedActions } from "./onchain/smart";
export type { SmartBatchAction } from "./onchain/smart-types";
export {
  type AddressLiteralNode,
  type ArgumentExpressionNode,
  ASTType,
  type BooleanLiteralNode,
  type BytesLiteralNode,
  type CommandArgExpressionNode,
  type CommandOptNode,
  type ErrorCaptureNode,
  type EventCaptureNode,
  type LiteralExpression,
  type LiteralExpressionNode,
  type Location,
  type NamedArgNode,
  type NodeWithArguments,
  type NumericLiteralNode,
  type Position,
  type PrimaryExpressionNode,
  type StringLiteralNode,
  type TxCaptureNode,
  type VariableIdentifierNode,
} from "./types/ast";
export type {
  AbiBinding,
  IBinding,
  ModuleBinding,
  ModuleData,
  NoNullableBinding,
  NullableBinding,
  RelativeBinding,
  RelativeNullableBinding,
  UserBinding,
} from "./types/bindings";
export type {
  CompletionContext,
  CompletionItemKind,
  HelperResolver,
} from "./types/completions";
export type {
  DeclaredErrorFieldValue,
  NormalizedDeclaredErrors,
} from "./types/declaredErrors";
export type {
  Entry,
  EntryOptions,
  EntryState,
  EntryUpdate,
  Severity,
} from "./types/entries";
export {
  type CommandFunction,
  type Commands,
  type DefinitionBox,
  type ExecutionOrigin,
  type GivenValue,
  type HelperFunctions,
  type InterpretOptions,
  type ModuleExports,
  type NodeInterpreter,
  type NodesInterpreter,
  type OffchainOverlay,
  type ProvenanceFrame,
  resolveCommand,
  resolveHelper,
} from "./types/modules";
export type { ActionHoldState, ActionReport } from "./types/outcomes";
export type {
  EnclosingNodeParser,
  LocationData,
  NodeParser,
  NodeParserState,
} from "./types/parsers";
export type {
  Progress,
  ProgressAmount,
  ProgressReporter,
} from "./types/progress";
export {
  type AskOptions,
  type PlannedStep,
  type ReturnedTask,
  returned,
  type SendOptions,
  type StepOptions,
  type TaskOptions,
  type WorkOptions,
} from "./types/task";
export { isAbiResponse } from "./utils/abis";
export {
  isSpecialArgType,
  nodeMatchesSpecialType,
  resolveArgDefIndex,
} from "./utils/argAlignment";
export {
  buildArgsLengthErrorMsg,
  type Comparison,
  ComparisonType,
} from "./utils/args";
export {
  commandBlockArguments,
  computeCommandArity,
  unsupportedSmartBlockMessage,
} from "./utils/arity";
export {
  calculateCurrentArgIndex,
  getDeepestNodeWithArgs,
  hasCommandsBlock,
} from "./utils/ast";
export {
  defaultTransport,
  registerChains,
  registeredChains,
  setChainUrlPolicy,
  toViemChain,
  transportUrl,
} from "./utils/chains";
export { UINT256_MAX } from "./utils/checkedArithmetic";
export { matchesContractRecord } from "./utils/clients";
export { categoryOf, comparisonIssue } from "./utils/compare";
export {
  clearContractSourceCache,
  fetchContractSource,
  renderContractSource,
} from "./utils/contract-source";
export {
  CONTRACT_API_URL,
  clearContractVerificationCache,
  readEtherscanApiKey,
  setContractApi,
  setEtherscanProxy,
  setSourcifyApi,
} from "./utils/contract-verification";
export {
  createFail,
  declaredErrorAbi,
  declaredErrorEntries,
  findDeclaredError,
  MAX_CAUSE_DEPTH,
} from "./utils/declaredErrors";
export { givesNothing } from "./utils/defineCommand";
export { facesDifferMessage, noPlainFormMessage } from "./utils/defineHelper";
export {
  type BatchCall,
  delegatedBatch,
  walletBatchCalls,
} from "./utils/delegated-batch";
export { applyDestructure } from "./utils/destructure";
export { endEntry } from "./utils/endEntry";
export {
  captureListRequiresFailure,
  failureTiming,
  resolveErrorCaptures,
  setBoolVarsFalse,
} from "./utils/error-capture";
export {
  type DeclaredErrorEntry,
  type DeclaredErrorOwnerKind,
  errorSignature,
  indexDeclaredErrors,
  selectCaptureErrorAbis,
} from "./utils/error-signatures";
export { resolveEventCaptures } from "./utils/events";
export {
  experimentalDisabledMessage,
  isExperimentalEnabled,
  transformExperimentalMd,
} from "./utils/experimental";
export { progressAmount } from "./utils/format";
export { outputAtEnd } from "./utils/formerOutput";
export {
  chainGateway,
  gatewayEstimateFailure,
  quoteThroughGateway,
  revertShowsCrossChain,
  tracesCrossChainProxy,
} from "./utils/gateway";
export { ErrorTooLargeToPin, IPFS_PIN_URL, pinToIpfs } from "./utils/ipfsPin";
export { literalNumber, outOfLimits } from "./utils/literalNumber";
export { resolveHelperArgDef } from "./utils/namedArgs";
export { createOffchainOverlay } from "./utils/offchain";
export {
  buildParserError,
  digits,
  everyCharUntil,
  regex,
} from "./utils/parsers";
export {
  fill,
  type NamedPart,
  namedIn,
  readAll,
  readInTime,
  readPhrase,
  shown,
} from "./utils/phrase";
export {
  type ArgType,
  type ChainGatewayDef,
  completionsForType,
  findAbiArgForRest,
  isBuiltinType,
  isChainGatewayDef,
  wrongKeyword,
} from "./utils/schema";
export {
  checkSubmittedReceipt,
  isTxHash,
  sendInline,
  waitForSubmittedTransaction,
} from "./utils/sendInline";
export {
  EvmlRaw,
  EvmlSerializationError,
  type EvmlValue,
  serializeEvmlValue,
  serializeTemplate,
} from "./utils/serialize";
export {
  decryptPayload,
  decryptScript,
  type EncryptedScriptEnvelope,
  encryptPayload,
  encryptScript,
  fromBase64url,
  isEncryptedEnvelope,
  LANGUAGE_VERSION,
  NewerLanguageError,
  SHARE_FALLBACK_SCRIPT,
  SHARE_FALLBACK_TITLE,
  SHARE_MIN_VERSION,
  SHARE_SUPPORTED_VERSION,
  type ShareableScript,
  type SharePayload,
  SPACE_FALLBACK_SCRIPT,
  SPACE_MIN_VERSION,
  toBase64url,
  unsupportedMinVersion,
} from "./utils/shareEnvelope";
export { silentReport } from "./utils/silentReport";
export { sliceNodeText } from "./utils/sliceNodeText";
export {
  type ReadStage,
  type ReadStages,
  readStages,
  stageEnd,
} from "./utils/stages";
export {
  BASE_UNITS_COMMENT,
  describeSentence,
  renameSuggestionVariable,
  suggestionScript,
  suggestionSource,
} from "./utils/suggestions";
export { PLAIN_WORD } from "./utils/tokenlist";
export { assertTransactionFields } from "./utils/transaction-options";
export { displayAddress, hostValue, toValue } from "./utils/value";
export {
  type IpfsEntity,
  isCid,
  primeIpfsContent,
  SINGLE_BLOCK_LIMIT,
  singleBlockCid,
  verifiedIpfsEntity,
  verifiedIpfsFetch,
} from "./utils/verifiedIpfs";
export {
  balancedParens,
  parseReadAbiParamTypes,
  parseSignatureParamTypes,
} from "./utils/web3";
