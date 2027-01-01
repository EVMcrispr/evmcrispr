/**
 * `@evmcrispr/sdk/onchain` — what a module gives its commands and helpers an
 * on-chain face with: reads, the targets and values they take, approvals and
 * runtime amounts.
 */
export { guardAbiInteger } from "./abi-guards";
export { CORE_ADDRESS } from "./addresses";
export {
  ALLOWANCE_LIMITS,
  type Allowance,
  type AllowanceChoice,
  type Approval,
  allowanceCompletions,
  allowanceOption,
  approvalNeedsReset,
  approvalsFor,
  buildApprovalActions,
  increasedAllowance,
  releaseAllowance,
  reserveAllowance,
  reservedAllowance,
  withoutReservations,
} from "./approvals";
export { assertParamAction, checkReadOnlyAssertion } from "./assert";
export { markCrossChain } from "./assertion";
export {
  canonicalBytesParam,
  concatenateResolved,
  unwrapBytesParam,
} from "./collections";
export {
  arithCombine,
  byteLenParamOf,
  chainParam,
  compileExpr,
  compileOperand,
  constBigInt,
  coreCall,
  hashParamOf,
  lensedDataOperand,
  materializeWord,
  operandNode,
  opReadParam,
  opsCall,
  requireChainArg,
  wordOpParam,
} from "./compile";
export {
  CORE_ABI,
  conditionalCallFields,
  encodeChain,
  encodeCond,
  encodeNav,
  encodeOpRead,
  encodeOrElse,
  encodePick,
  encodeRead,
  encodeResolve,
  failedAssertion,
  PAYLOAD_STEP,
} from "./core";
export { isBangHelperNode } from "./dispatch";
export {
  COMPOSABLE_EXECUTOR_ABI,
  constraint,
  encodeAssertParam,
  FETCHER_TYPE,
  fixedCall,
  fixedCallFields,
  type InputParam,
  OUTPUT_FETCHER_TYPE,
  type OutputParam,
  PARAM_TYPE,
  rawParam,
  staticCallParam,
  toWord,
} from "./erc8211";
export { kindOf, liveArray, liveRead } from "./live";
export { firstWordOf, firstWordParam } from "./narrow-words";
export { encodeOperator, OP_SELECTORS, opSelector } from "./operators";
export {
  connectedAccount,
  defineReadHelper,
  type ReadHelperConfig,
} from "./read-helper";
export {
  callReadOperand,
  fixedArg,
  isLiveArg,
  type ReadArg,
  type ReadTarget,
  readTarget,
  targetCallParam,
  tokenRead,
} from "./reads";
export {
  arrayWordsParam,
  type BytesPart,
  concatParam,
  wordPartParam,
} from "./recipes";
export {
  COMPOSABLE_EXECUTOR_ADDRESS,
  COMPOSABLE_STORAGE_ADDRESS,
  compileSmartBatch,
  getSmartCompileContext,
  lowerSmartBatch,
  runtimeValue,
  smartValueParam,
  withoutSmartCompileContext,
} from "./smart";
export {
  assertSmartComparison,
  boundedRuntimeAmount,
  parseAmount,
  parseAmountOrMax,
  positiveRuntimeAmount,
  type SmartAmount,
  smartArithmetic,
  smartArrayLength,
  smartOperation,
  smartRead,
  smartReadLens,
  smartReadOutput,
  smartValueAs,
  smartValueElement,
  snapshotSmartAmount,
  snapshotSmartValue,
} from "./smart-amounts";
export { forEachSmartArray, smartIterationLimit } from "./smart-control";
export {
  smartAbiParameters,
  smartAddressBytes,
  smartDataAction,
  smartFunctionData,
  smartRawAction,
  smartSignatureCall,
} from "./smart-encoding";
export {
  SMART_EXECUTOR_CODE_HASH,
  verifySmartDeployment,
} from "./smart-execution";
export {
  hasRuntimeValue,
  isPlanRead,
  isRuntimeValue,
  type Live,
  type SmartBatchPlan,
} from "./smart-types";
export type { CompileCtx, HelperCompile, OperatorKind, Scalar } from "./types";
export {
  add,
  compileValue,
  defineValueHelper,
  div,
  type Expression,
  type ExpressionInput,
  eq,
  gt,
  knownToBe,
  mulDiv,
  ne,
  orElse,
  orStop,
  plainOnly,
  pow,
  read,
  type StepValue,
  sub,
  targetValue,
  type ValueHelperConfig,
  when,
} from "./value";
export { constrainWord } from "./word-constraints";
