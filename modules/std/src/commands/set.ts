import type {
  DestructurePatternNode,
  DestructureSlot,
  Node,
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
  assignInScope,
  hasSmartCondition,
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

    const pending: [string, Value][] = [];
    const configs: [string, Value][] = [];
    applyDestructure(module, [variable], [value], (name, item) => {
      if (name.includes(":")) {
        const cfg = parseConfigVarName(name);
        if (!cfg)
          throw new ErrorException(
            `${name} is not a valid config variable name — expected $<module>:<key> with a letters-and-digits key`,
          );
        if (conditional)
          throw new ErrorException(
            "config assignments cannot depend on a runtime condition",
          );
        if (hasRuntimeValue(item))
          throw new ErrorException(
            "config variables require build-time values",
          );
        const def = checkConfigAccess(
          bindings,
          cfg.module,
          cfg.key,
          interpreters.origin,
          "write",
        );
        validateArgType(name, item, def.type);
        configs.push([name, item as Value]);
        return;
      }
      pending.push([name, item as Value]);
    });
    // Validate every slot before publishing either kind of binding.
    assignInScope(bindings, smartState, pending, live);
    for (const [name, value] of configs) module.setVariable(name, value);
  },
});
