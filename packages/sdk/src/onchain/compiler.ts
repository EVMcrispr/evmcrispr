/**
 * `@evmcrispr/sdk/onchain/compiler` — the expression compiler itself: the
 * ERC-8211 encoding, the composition table, lambdas, collections and smart
 * batches. It is for the modules that extend the language (lang, std, math,
 * crypto) and for hosts, and changes with them.
 */
export {
  COLLECTIONS_ADDRESS,
  EXPRESSIONS_ADDRESS,
  OPERATIONS_ADDRESS,
} from "./addresses";
export {
  arrayLengthParam,
  arrayValuesParam,
  type CallArrayArg,
  concatArrayOperand,
  constantAbiType,
  constWordsPayload,
  packedArrayOperand,
  typedArrayArg,
  typedArrayFromOperand,
  typedArrayFromValue,
  typedArrayParts,
  wordArrayPath,
  wordsArg,
  wordsPayload,
} from "./arrays";
export {
  ASSERT_WRAP_HINT,
  type AssertionAction,
  type AssertionCheck,
  assertionAction,
  compileAssertion,
  compileNear,
  defaultCompileCtx,
  isAssertionAction,
  prepareAssertion,
  withinDelta,
} from "./assertion";
export { COLLECTION_SELECTORS, COLLECTIONS_ABI } from "./collection-abi";
export {
  abiEqualityCallback,
  compileCollectionCallback,
} from "./collection-callback";
export {
  canonicalArgSpec,
  collectionReadParam,
  encodeValuesParam,
} from "./collections";
export {
  applyValueLens,
  branchCompatible,
  chainArgWithLens,
  cmpCombine,
  compileArgSpecs,
  compileCallSelection,
  compileCallValue,
  compileChain,
  compileCheckedExpr,
  compileTopCall,
  compileTypedOperand,
  constIntArg,
  constOperand,
  decimalScale,
  formatParamType,
  formatReturnTuple,
  lenParam,
  lensPath,
  lensSelectData,
  lensSlots,
  notCombine,
  opCallParam,
  PRECOMPILED_OPERAND,
  payloadParam,
  requireBytesLike,
  scalarRead,
  scaleOf,
  signedAlike,
  stringDigest,
  variadicOperands,
  walkNavPath,
  wordPreimageHint,
} from "./compile";
export {
  allowedInfixOps,
  BITWISE_FN,
  INFIX_OPS,
  isWordCat,
  type OpFamily,
} from "./composition";
export { type ArgSpec, buildCall, callParam } from "./construct";
export { encodeIsValid, encodeRevertData, LEN_STEP } from "./core";
export {
  type ResolveOperandOpts,
  resolveCall,
  resolveOperand,
} from "./decode";
export { lookupOnchainDef } from "./defs";
export { compileOnchainHelper } from "./dispatch";
export {
  ASSERTIONS_ABI,
  balanceParam,
  CONSTRAINT_TYPE,
  type ComposableExecution,
  type Constraint,
  encodeComposable,
  inConstraint,
  targetParam,
  wordParam,
} from "./erc8211";
export { EXPRESSIONS_ABI } from "./expressions";
export { GraphBuilder, graphParam, probeCallParam } from "./graph";
export {
  ACCUMULATOR_MARKER,
  compilePredicateTemplate,
  ELEMENT_MARKER,
  extractLambdaTemplate,
  type LambdaTemplate,
  splitComparison,
} from "./lambda";
export { abiKind, branchAbi } from "./live";
export { compileMembership } from "./membership";
export { mapNodes, plainForm, variablesOf } from "./nodes";
export { FOLD_EXIT, OPERATIONS_ABI, REDUCE, REDUCE_CMP } from "./operators";
export {
  calldataArgsParam,
  charsetParam,
  enumerateParam,
  filterWordsParam,
  foldParam,
  includesParam,
  mapWordsParam,
  oneLiveBytesCallParam,
  reduceWordsParam,
  replaceParam,
  sha256Param,
  sumWordsParam,
  uniqueWordsParam,
  unzipParam,
  wordAtParam,
  wordCountParam,
  wordIndexOfParam,
  zipParam,
} from "./recipes";
export {
  createSmartBatchState,
  interpretSmartValue,
  withSmartCompileContext,
} from "./smart";
export {
  runSmartUntil,
  smartLoopControl,
  withSmartLoop,
  withSmartLoopBoundary,
} from "./smart-control";
export {
  checkSmartAccountReceipt,
  ERC7579_BATCH_MODE,
  ERC7579_SINGLE_MODE,
  ERC7579_SMART_ABI,
  prepareSmartAccountSimulation,
  prepareSmartAccountTransaction,
} from "./smart-execution";
export {
  deserializeSmartBatchPlan,
  serializeSmartBatchPlan,
} from "./smart-serialization";
export {
  assignInScope,
  hasSmartCondition,
  isLiveInDefinition,
  type SmartLoopFrame,
  smartBranchScope,
} from "./smart-types";
export { captured, checkStepValue, computed, stepValues } from "./value";
