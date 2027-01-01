/** Safe reads and transaction-building primitives shared with other modules.
 * This entry point does not load the Safe DSL module or its service client. */
export {
  CANONICAL_DEPLOYMENT,
  CREATE2_DEPLOYMENT,
  FALLBACK_HANDLER_STORAGE_SLOT,
  isDeployment,
  MODULE_GUARD_STORAGE_SLOT,
  type SafeDeployment,
  SINGLETON_STORAGE_SLOT,
  safeDeployment,
} from "./addresses";
export {
  encodeSafeDeployment,
  multichainSafe,
  predictSafeAddress,
  safeFactoryAbi,
  safeInitializer,
} from "./utils/deployment";
export { encodeMultiSendCall } from "./utils/multisend";
export { stringifySafeTransaction } from "./utils/offline";
export {
  getGuard,
  getOwners,
  getSlotAddress,
  getThreshold,
} from "./utils/reads";
export {
  buildSafeTx,
  encodeExecTransaction,
  preValidatedSignature,
} from "./utils/safeTx";
export * from "./utils/signables";
