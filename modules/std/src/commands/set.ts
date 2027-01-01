import type {
  DestructurePatternNode,
  DestructureSlot,
  Node,
  Param,
  Value,
} from "@evmcrispr/sdk";
import {
  BindingsSpace,
  checkConfigAccess,
  defineCommand,
  ErrorException,
  parseConfigVarName,
  validateArgType,
} from "@evmcrispr/sdk";
import {
  hasRuntimeValue,
  isRuntimeValue,
  smartValueElement,
  snapshotSmartValue,
} from "@evmcrispr/sdk/onchain";
import {
  hasSmartCondition,
  smartBranchScope,
} from "@evmcrispr/sdk/onchain/compiler";
import type Std from "..";

const { USER } = BindingsSpace;

function applyDestructure(
  module: Std,
  slots: DestructureSlot[],
  value: unknown,
  assign: (name: string, value: unknown) => void,
): void {
  const fixedLength = isRuntimeValue(value)
    ? value.abiType.type.match(/\[(\d+)\]$/)?.[1]
    : undefined;
  const tuple = isRuntimeValue(value) && value.abiType.type === "tuple";
  const arr =
    isRuntimeValue(value) && (fixedLength || tuple)
      ? Array.from(
          {
            length: fixedLength
              ? Math.min(Number(fixedLength), slots.length)
              : Math.min(
                  (value.abiType as any).components.length,
                  slots.length,
                ),
          },
          (_, i) => smartValueElement(module, value, i),
        )
      : Array.isArray(value)
        ? value
        : [value];
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (slot === null) continue;
    if (i >= arr.length) {
      throw new ErrorException(
        `destructure index ${i} out of bounds (value has ${arr.length} elements)`,
      );
    }
    if (typeof slot === "string") {
      assign(slot, arr[i]);
    } else {
      applyDestructure(module, slot, arr[i], assign);
    }
  }
}

export default defineCommand({
  smartSupport: {
    kind: "runtime",
    reason:
      "Runtime values are captured at assignment and scoped to the smart block.",
  },
  name: "set",
  description: "Assign a value to a variable for use later in the script.",
  args: [
    {
      name: "variable",
      type: "variable",
      description: "Variable name",
      allowConfig: true,
      pattern: true,
    },
    {
      name: "value",
      type: "any",
      runtime: true,
      description: "Value to assign",
    },
  ],
  async run(module: Std, { variable, value }, { interpreters, node }) {
    const smartState = interpreters.batchContext?.smartState;
    const conditional = smartState && hasSmartCondition(smartState);
    // Config variables (`$mod:key`): declared-key + write-access checks and
    // type validation against the declaration.
    const cfg =
      typeof variable === "string" ? parseConfigVarName(variable) : null;
    if (typeof variable === "string" && variable.includes(":") && !cfg) {
      throw new ErrorException(
        `${variable} is not a valid config variable name — expected $<module>:<key> with a letters-and-digits key`,
      );
    }
    if (cfg && typeof variable === "string") {
      if (conditional)
        throw new ErrorException(
          "config assignments cannot depend on a runtime condition",
        );
      if (hasRuntimeValue(value))
        throw new ErrorException("config variables require build-time values");
      const def = checkConfigAccess(
        module.bindingsManager,
        cfg.module,
        cfg.key,
        interpreters.origin,
        "write",
      );
      validateArgType(variable, value, def.type);
      module.setVariable(variable, value);
      return;
    }

    const bindings = module.bindingsManager;
    const target = node.args[0];
    const marked = !!(
      (target as Node & { live?: boolean }).live ||
      (target as DestructurePatternNode).live
    );
    if (marked && !smartState)
      throw new ErrorException(
        "a variable written with `!` is live: it exists only in a smart block `!(`",
      );
    const holdsLive = (slot: DestructureSlot): boolean =>
      typeof slot === "string"
        ? hasRuntimeValue(bindings.getBindingValue(slot, USER))
        : Array.isArray(slot) && slot.some(holdsLive);
    const live = marked || hasRuntimeValue(value) || holdsLive(variable);
    if (hasRuntimeValue(value)) value = await snapshotSmartValue(module, value);

    // A known variable belongs to the script and a live one to its smart
    // block, wherever they are assigned. What a definition of a module sets
    // ends with its call, and what a live branch sets, with the branch.
    const branch = smartState && smartBranchScope(smartState);
    const scope = Math.max(
      bindings.callDepth ?? 0,
      live ? (smartState?.scope ?? bindings.depth) : 0,
      branch ?? 0,
    );
    const pending: [string, Param | Value][] = [];
    applyDestructure(module, [variable], [value], (name, item) => {
      const held = bindings.depthOf(name, USER);
      if (branch !== undefined && held !== undefined && held < branch)
        throw new ErrorException(
          `${name} is assigned outside this block, which may not run: that is decided on-chain. Use another name, or choose the value with @ifElse!`,
        );
      pending.push([name, item as Param | Value]);
    });
    bindings.assignManyAt(Math.min(scope, bindings.depth), pending, USER);
  },
});
