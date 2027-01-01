import { ErrorException } from "../errors";
import { Num } from "./Num";
import { isTagged } from "./value";

/** Verbatim interpolation escape hatch — see `evml.raw(...)`. */
export class EvmlRaw {
  constructor(readonly text: string) {}

  toString(): string {
    return this.text;
  }
}

// `ErrorException` already derives `name`/`code` from the constructor name.
export class EvmlSerializationError extends ErrorException {}

/** Values accepted by `${...}` interpolations in the `evml` tag. */
export type EvmlValue =
  | string
  | number
  | bigint
  | boolean
  | EvmlRaw
  | { toString(): string } // EvmlScript-shaped fragments compose via toString()
  | EvmlValue[];

const HEX_RE = /^0x[a-fA-F0-9]*$/;

/**
 * Quote a string for an EVML string literal. Every escape
 * produced here is understood by the string parser's `ESCAPE_RE`
 * (`packages/core/src/parsers/primaries/literals/string.ts`); control
 * characters go through `\u{...}` so no raw byte can terminate the quote.
 */
export function quoteString(value: string, quote: "'" | '"' = "'"): string {
  let out = "";
  for (const ch of value) {
    switch (ch) {
      case "\\":
        out += "\\\\";
        break;
      case quote:
        out += `\\${quote}`;
        break;
      case "\n":
        out += "\\n";
        break;
      case "\r":
        out += "\\r";
        break;
      case "\t":
        out += "\\t";
        break;
      default: {
        const code = ch.codePointAt(0)!;
        out += code < 0x20 ? `\\u{${code.toString(16)}}` : ch;
      }
    }
  }
  return quote + out + quote;
}

/**
 * Serialize a JS value into EVML source text.
 *
 * - hex-looking strings (`0x...`) are spliced bare so `${addr}` yields an
 *   address/bytes literal. Use `text(...)` to preserve hex-looking text.
 * - other strings become single-quoted literals, injection-safe
 * - numbers/bigints become decimal literals (negatives are valid EVML)
 * - arrays become space-separated `[a b c]` EVML arrays
 * - `EvmlRaw` and `EvmlScript` fragments are spliced verbatim
 */
export function serializeEvmlValue(value: unknown, index?: number): string {
  const at = index !== undefined ? ` at interpolation #${index + 1}` : "";

  if (value === null || value === undefined) {
    throw new EvmlSerializationError(
      `Cannot interpolate ${value === null ? "null" : "undefined"}${at}`,
    );
  }

  if (value instanceof EvmlRaw) return value.text;

  if (value instanceof Num) {
    if (value.unit !== 1n)
      throw new EvmlSerializationError(
        `A numeric literal cannot carry an encoding scale${at}. Pass .toScaledBigInt() for base units or .scale(1n) for the unscaled value.`,
      );
    // Num's display stops after 18 decimal places. Keep longer and
    // non-terminating fractions exact as an EVML calculation.
    const literal = value.toString();
    return Num.fromDecimalString(literal).eq(value)
      ? literal
      : `@std:num(${value.num} / ${value.den})`;
  }

  // Tagged data also has toString(), but is never a script fragment.
  if (isTagged(value)) {
    if (value.kind === "Text") {
      const literal = quoteString(value.value);
      return HEX_RE.test(value.value) ? `@std:str(${literal})` : literal;
    }
    if (value.kind === "Bytes" && value.value.length === 42)
      return `@std:bytes(${value.value})`;
    return value.value;
  }

  switch (typeof value) {
    case "string":
      return HEX_RE.test(value) ? value : quoteString(value);
    case "bigint":
      return value.toString();
    case "number": {
      if (!Number.isFinite(value)) {
        throw new EvmlSerializationError(
          `Cannot interpolate non-finite number ${value}${at}`,
        );
      }
      if (Number.isInteger(value) && !Number.isSafeInteger(value))
        throw new EvmlSerializationError(
          `Cannot interpolate unsafe integer ${value}${at}. Pass a bigint instead.`,
        );
      const text = value.toString();
      // toString() switches to exponent notation for very large/small
      // magnitudes, which EVML's grammar doesn't accept.
      if (text.includes("e") || text.includes("E")) {
        throw new EvmlSerializationError(
          `Cannot interpolate ${value}${at}: exponent notation is not a valid EVML literal. Use a bigint or a string instead.`,
        );
      }
      return text;
    }
    case "boolean":
      return value ? "true" : "false";
    case "object": {
      if (Array.isArray(value)) {
        return `[${value.map((v) => serializeEvmlValue(v, index)).join(" ")}]`;
      }
      // EvmlScript (or any fragment) composes through its source text via
      // a custom toString(); plain objects keep Object.prototype.toString
      // and are rejected.
      if (
        typeof (value as any).toString === "function" &&
        (value as any).toString !== Object.prototype.toString
      ) {
        return String(value);
      }
      throw new EvmlSerializationError(`Cannot interpolate object${at}`);
    }
    default:
      throw new EvmlSerializationError(
        `Cannot interpolate value of type ${typeof value}${at}`,
      );
  }
}

/** Join a tagged-template invocation into EVML source text. */
export function serializeTemplate(
  strings: TemplateStringsArray,
  values: EvmlValue[],
): string {
  let source = strings[0];
  for (let i = 0; i < values.length; i++) {
    source += serializeEvmlValue(values[i], i) + strings[i + 1];
  }
  return source;
}
