import { ErrorException } from "../errors";
import type { CommandExpressionNode, NodeInterpreter } from "../types";
import { commaListItems } from "./formatters";
import { Num } from "./Num";
import { StringValue } from "./stringValue";
import { isTagged } from "./value";

export enum ComparisonType {
  Between = "Between",
  Equal = "Equal",
  Greater = "Greater",
}

export interface Comparison {
  type: ComparisonType;
  minValue: number;
  maxValue?: number;
}

export const checkComparisonError = (
  value: number,
  { type, minValue, maxValue }: Comparison,
): boolean => {
  switch (type) {
    case Equal:
      return value !== minValue;
    case Greater:
      return value < minValue;
    case Between:
      return !!maxValue && !(value >= minValue && value <= maxValue);
  }
};

const { Between, Equal, Greater } = ComparisonType;

export const buildArgsLengthErrorMsg = (
  length: number,
  { type: comparisonType, minValue, maxValue }: Comparison,
): string => {
  let comparisonText = "";

  switch (comparisonType) {
    case Between:
      comparisonText = `between ${minValue} and ${maxValue}`;
      break;
    case Equal:
      comparisonText = minValue.toString();
      break;
    case Greater:
      comparisonText = `at least ${minValue}`;
      break;
  }

  return `invalid number of arguments. Expected ${comparisonText} argument${
    minValue > 1 || maxValue ? "s" : ""
  }, but got ${length}.`;
};

export const checkOpts = (
  c: CommandExpressionNode,
  validOpts: string[] = [],
): void => {
  const invalidOpts = c.opts
    .filter((o) => !validOpts.includes(o.name))
    .map((o) => o.name);

  const repeated = c.opts.find(
    (o, i) => c.opts.findIndex((other) => other.name === o.name) !== i,
  );
  if (repeated)
    throw new ErrorException(
      `--${repeated.name} is given twice; an option is written once`,
    );

  if (invalidOpts.length) {
    throw new ErrorException(
      `the following provided options are not defined: ${commaListItems(
        invalidOpts,
      )}`,
    );
  }
};

export const getOptValue = (
  c: CommandExpressionNode,
  optName: string,
  interpretNode: NodeInterpreter,
): Promise<any | undefined> | (any | undefined) => {
  const opt = c.opts.find((o) => o.name === optName);

  if (!opt) {
    return;
  }

  return interpretNode(opt.value);
};

export function isNum(number: unknown): boolean {
  if (isTagged(number) && number.kind === "Text") number = number.value;
  return (
    number instanceof Num ||
    typeof number === "number" ||
    typeof number === "bigint" ||
    (typeof number === "string" && /^-?\d+(\.\d+)?$/.test(number))
  );
}

export function isString(value: any): boolean {
  return (
    typeof value === "string" || value instanceof StringValue || isTagged(value)
  );
}

export function isHexString(value: any): boolean {
  if (isTagged(value)) return value.kind !== "Text";
  if (value instanceof StringValue) return value.kind === "Bytes";
  return typeof value === "string" && /^0x[0-9a-fA-F]*$/.test(value);
}

export function isBoolean(value: any): boolean {
  return typeof value === "boolean";
}
