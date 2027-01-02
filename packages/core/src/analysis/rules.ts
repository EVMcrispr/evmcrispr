import type { CommandExpressionNode } from "@evmcrispr/sdk";
import { BindingsManager, BindingsSpace } from "@evmcrispr/sdk";
import type { ModuleData } from "@evmcrispr/sdk/host";
import type { ParseDiagnostic } from "../diagnostics";
import { SemanticAnalyzer } from ".";
import { ModuleSchemaProvider } from "./moduleSchemas";

/** The rules of the language that are decided from the text alone. A script
 *  that breaks one is rejected whole, before anything of it is sent. The other
 *  diagnostics are left to the line that fails, as a branch that never runs
 *  may hold them. */
const RULES = new Set([
  "arg-count",
  "decimals-without-unit",
  "duplicate-def",
  "duplicate-option",
  "unknown-option",
  "event-capture-with-failure",
  "event-capture-in-block",
  "control-flow-placement",
  "live-mixed",
  "live-parameter",
  "live-context",
  "live-undefined",
  "live-branch-assignment",
  "hidden-name",
  "return-capture-marker",
  "empty-capture",
]);

export const breaksRule = (d: ParseDiagnostic): boolean =>
  d.severity === "error" && RULES.has(d.code ?? "");

/** The first rule a script breaks. `modules` are the schemas of std and of
 *  what the script loads; what is not among them is not judged. */
export async function firstBrokenRule(
  body: CommandExpressionNode[],
  modules: Iterable<readonly [string, ModuleData]>,
): Promise<ParseDiagnostic | undefined> {
  const cache = new BindingsManager();
  for (const [name, data] of modules)
    cache.setBinding(name, data, BindingsSpace.MODULE);
  const schemas = new ModuleSchemaProvider(cache, []);
  return (await new SemanticAnalyzer(schemas).analyze(body)).find(breaksRule);
}
