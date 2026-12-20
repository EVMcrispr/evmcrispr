/**
 * `@evmcrispr/sdk/onchain/compiler` — the expression compiler itself: the
 * ERC-8211 encoding, the composition table, lambdas, collections and smart
 * batches. It is for the modules that extend the language (lang, std, math,
 * crypto) and for hosts, and changes with them.
 */

export {
  inspectProtocolMigration,
  pinAccountReads,
  readAccountCode,
} from "./account-reads";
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
  assertionAction,
  compileAssertion,
  defaultCompileCtx,
  isAssertionAction,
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
  categoryFromAbiType,
  chainArgWithLens,
  cmpCombine,
  compileArgSpecs,
  compileCallValue,
  compileChain,
  compileCheckedExpr,
  compileTopCall,
  constIntArg,
  constOperand,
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
  scaleOf,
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
  abiTypeOfCategory,
  decodeResolved,
  decodeWord,
  type ResolvedValue,
  resolveCall,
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
export {
  type Erc8286Profile,
  type Erc8286Selection,
  inspectErc8286,
  requiredFrameModes,
  verifyErc8286,
} from "./erc8286";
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
export { FOLD_EXIT, OPERATIONS_ABI, REDUCE, REDUCE_CMP } from "./operators";
export {
  calldataArgsParam,
  charsetParam,
  enumerateParam,
  filterWordsParam,
  foldParam,
  includesParam,
  includesWordParam,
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
  encodeErc7579Execution,
  erc7579Profile,
  prepareSmartAccountSimulation,
  prepareSmartAccountTransaction,
} from "./smart-execution";
export {
  deserializeSmartBatchPlan,
  serializeSmartBatchPlan,
} from "./smart-serialization";
export { hasSmartCondition, type SmartLoopFrame } from "./smart-types";
