import type { Data } from "@evmcrispr/sdk";
import {
  dataOf,
  defineHelper,
  ErrorException,
  mapJsonNumbers,
  Num,
  text,
} from "@evmcrispr/sdk";
import type Http from "..";
import { navigatePath } from "../path";

function exactNumber(token: string): Num {
  const [mantissa, power = "0"] = token.split(/[eE]/);
  const exponent = Number(power);
  // Same bound as an EVML number literal, in either direction.
  if (Math.abs(exponent) > 10_000)
    throw new ErrorException("@json: number exponent exceeds 10000");
  const value = Num(mantissa);
  if (!exponent) return value;
  const factor = Num(10n ** BigInt(Math.abs(exponent)));
  return exponent < 0 ? value.div(factor) : value.mul(factor);
}

/** Keep the source of each number until the path has selected it. Negative
 * indices stand for the original tokens, leaving a computed length alone.
 * An object returned as JSON gets those same tokens back, still unquoted. */
function extract(json: string, path: string): Data {
  try {
    JSON.parse(json);
  } catch {
    throw new ErrorException("@json: invalid JSON input");
  }
  const numbers: string[] = [];
  const indexed = mapJsonNumbers(json, (token) => String(-numbers.push(token)));
  const original = (index: number) =>
    index < 0 ? numbers[-index - 1] : String(index);

  function jsonValue(value: unknown): Data {
    if (value === undefined)
      throw new ErrorException(`@json: path "${path}" resolved to undefined`);
    if (typeof value === "string") return dataOf(value);
    if (typeof value === "boolean") return value;
    if (value === null) return text("null");
    if (typeof value === "number") return exactNumber(original(value));
    if (Array.isArray(value)) return value.map(jsonValue);
    return text(
      mapJsonNumbers(JSON.stringify(value), (token) => original(Number(token))),
    );
  }
  return jsonValue(navigatePath(JSON.parse(indexed), path));
}

export default defineHelper({
  name: "json",
  description: "Parse a JSON string and extract a value by path.",
  returnType: "any",
  args: [
    { name: "data", type: "string", description: "JSON string to parse" },
    {
      name: "path",
      type: "json-path",
      description: "JSONPath expression (e.g. `data.items[0].name`)",
    },
  ],
  async run(_: Http, { data: { value: data }, path: pathArg }) {
    return extract(String(data), String(pathArg));
  },
});
