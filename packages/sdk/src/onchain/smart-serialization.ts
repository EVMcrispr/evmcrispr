import { isAddress, maxUint256 } from "viem";
import { ErrorException } from "../errors";
import { assertJsonIntegers } from "../utils/json";
import { fixedCallFields, OUTPUT_FETCHER_TYPE } from "./erc8211";
import type { SmartBatchPlan, SmartBatchStep } from "./smart-types";

const bytes = (value: unknown) =>
  typeof value === "string" &&
  value.length % 2 === 0 &&
  /^0x[0-9a-fA-F]*$/.test(value);

/** Lowering and review must agree on which steps send a transaction.
 * The only compiler entry without call inputs is a read-only snapshot. */
function validStep(step: SmartBatchStep, plan: SmartBatchPlan): boolean {
  if (step?.kind === "transaction") {
    const { action } = step;
    return (
      !!action &&
      typeof action === "object" &&
      !("type" in action) &&
      typeof action.to === "string" &&
      isAddress(action.to, { strict: false }) &&
      (action.from === undefined ||
        (typeof action.from === "string" &&
          action.from.toLowerCase() === plan.account.toLowerCase())) &&
      (action.chainId === undefined || action.chainId === plan.chainId) &&
      (action.operation === undefined ||
        action.operation === 0 ||
        action.operation === 1) &&
      (action.data === undefined || bytes(action.data)) &&
      (action.value === undefined ||
        (typeof action.value === "bigint" &&
          action.value >= 0n &&
          action.value <= maxUint256))
    );
  }
  if (step?.kind !== "composable") return false;
  const wire = step.execution;
  if (!Array.isArray(wire?.inputParams) || !Array.isArray(wire.outputParams))
    return false;
  if (!wire.inputParams.length)
    return (
      !step.call &&
      wire.functionSig === "0x00000000" &&
      wire.outputParams.length === 1 &&
      wire.outputParams[0]?.fetcherType === OUTPUT_FETCHER_TYPE.StaticCall &&
      bytes(wire.outputParams[0].paramData)
    );
  return (
    !!fixedCallFields(wire) &&
    wire.inputParams.every((input) => Array.isArray(input.constraints)) &&
    wire.outputParams.every(
      (output) =>
        output?.fetcherType === OUTPUT_FETCHER_TYPE.ExecResult &&
        bytes(output.paramData),
    )
  );
}

/** JSON transport for plans containing ordinary calls with bigint values. */
export function serializeSmartBatchPlan(plan: SmartBatchPlan): string {
  return JSON.stringify(plan, (_key, value) =>
    typeof value === "bigint" ? { $bigint: value.toString() } : value,
  );
}

/** Deployment/account verification still runs before executing a restored plan. */
export function deserializeSmartBatchPlan(json: string): SmartBatchPlan {
  const plan = JSON.parse(json, (_key, value) =>
    value &&
    typeof value === "object" &&
    Object.keys(value).length === 1 &&
    typeof value.$bigint === "string" &&
    /^-?\d+$/.test(value.$bigint)
      ? BigInt(value.$bigint)
      : value,
  );
  // The serializer wraps bigints. Plain numeric fields must survive
  // JSON parsing exactly, including the version and chain identifier.
  assertJsonIntegers(json, "Smart-batch plans require safe JSON integers");
  if (
    plan?.version !== 1 ||
    !Number.isSafeInteger(plan.chainId) ||
    plan.chainId <= 0 ||
    (plan.route !== "executor" && plan.route !== "delegatecall") ||
    ![plan.account, plan.executor, plan.storage].every(
      (address) =>
        typeof address === "string" && isAddress(address, { strict: false }),
    ) ||
    !Array.isArray(plan.steps) ||
    !plan.steps.every((step: SmartBatchStep) => validStep(step, plan)) ||
    (plan.crossChain !== undefined && typeof plan.crossChain !== "boolean") ||
    !Array.isArray(plan.captures) ||
    !Array.isArray(plan.dependencies) ||
    typeof plan.salt !== "string" ||
    !/^0x[\da-fA-F]{64}$/.test(plan.salt)
  )
    throw new ErrorException("invalid smart-batch plan");
  return plan as SmartBatchPlan;
}
