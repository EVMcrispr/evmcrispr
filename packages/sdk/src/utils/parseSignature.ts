import { type AbiParameter, parseAbiParameters } from "viem";
import { ErrorException } from "../errors";
import type { Node, SignatureNode } from "../types";
import { NodeType } from "../types";
import { type ArgDef, isBuiltinType, type OptDef } from "./schema";

export interface ParsedSignature {
  params: ArgDef[];
  opts: OptDef[];
  returnType?: string;
  returnAbiType?: AbiParameter;
  /** Written as a list: every type is checked, and not only the EVM ones. */
  strict?: boolean;
}

const REQUIRED_RE = /^\$(\w[\w-]*!?):\s*(\S+)$/;
const OPTIONAL_RE = /^\[\$(\w[\w-]*!?):\s*(\S+)\]$/;
const REST_RE = /^\.\.\.\$(\w[\w-]*!?):\s*(\S+)$/;
const OPTION_RE = /^\[--(\w[\w-]*):\s*(\S+)\]$/;
const HELPER_PARAM_RE = /^@(\w[\w-]*)$/;
const BARE_PARAM_RE = /^\$(\w[\w-]*!?)$/;
const RETURN_RE = /\s*->\s*(\S+)\s*$/;
const TOKEN_RE =
  /\[--\w[\w-]*:\s*\S+\]|\[\$\w[\w-]*!?:\s*\S+\]|\.\.\.\$\w[\w-]*!?:\s*\S+|\$\w[\w-]*!?:\s*\S+|\$\w[\w-]*!?|@\w[\w-]*/g;

function abiAnnotation(type: string): { type: string; abiType?: AbiParameter } {
  if (type === "()") return { type };
  if (
    !/^(u?int(\d+)?|bytes([1-9]|[12][0-9]|3[01]))$/.test(type) &&
    !type.includes("[") &&
    !type.startsWith("(")
  )
    return { type };
  try {
    const [abiType] = parseAbiParameters(type);
    const generic =
      abiType.type === "tuple"
        ? "any"
        : abiType.type.includes("[")
          ? "array"
          : /^u?int/.test(abiType.type)
            ? "number"
            : /^bytes\d+$/.test(abiType.type) && abiType.type !== "bytes32"
              ? "bytes"
              : abiType.type;
    return { type: generic, abiType };
  } catch {
    throw new ErrorException(`there is no type "${type}"`);
  }
}

/** `$name!` accepts a live value. */
const paramName = (written: string): Pick<ArgDef, "name" | "live"> =>
  written.endsWith("!")
    ? { name: written.slice(0, -1), live: true }
    : { name: written };

/** The parameters and options of a signature between quotes, each as it is
 *  written in a list, without its default. */
export const signatureItems = (
  sig: string,
): { name: string; written: string; optional: boolean }[] =>
  (sig.trim().replace(RETURN_RE, "").match(TOKEN_RE) ?? []).map((token) => {
    const optional = token.startsWith("[");
    const item = (optional ? token.slice(1, -1) : token)
      .replace(/^(\.\.\.)?\$/, "$1")
      .replace(/:\s*/, ": ");
    return {
      name: /[\w][\w-]*/.exec(item)![0],
      optional,
      written: item.startsWith("@")
        ? `${item.slice(1)}: helper`
        : item.includes(":")
          ? item
          : `${item}: any`,
    };
  });

/** What a signature says that is not read: text that is no parameter, and
 *  names given twice. */
export function signatureIssues(sig: string): string[] {
  const body = sig.trim().replace(RETURN_RE, "");
  if (!/[$@]|--/.test(body)) return [];
  const issues: string[] = [];
  const stray = body.replace(TOKEN_RE, " ").trim();
  if (stray) issues.push(`"${stray}" is not a parameter`);
  const names = (body.match(TOKEN_RE) ?? []).map(
    (token) => /[\w][\w-]*/.exec(token)![0],
  );
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice) issues.push(`"${twice}" is declared twice`);
  return issues;
}

export function parseSignature(sig: string): ParsedSignature {
  const trimmed = sig.trim();

  if (trimmed === "") {
    return { params: [], opts: [] };
  }

  if (
    !trimmed.includes("$") &&
    !trimmed.includes("--") &&
    !trimmed.includes("@")
  ) {
    const annotated = abiAnnotation(trimmed.replace(/^->\s*/, ""));
    return {
      params: [],
      opts: [],
      returnType: annotated.type,
      ...(annotated.abiType ? { returnAbiType: annotated.abiType } : {}),
    };
  }

  let body = trimmed;
  let returnType: string | undefined;

  const returnMatch = body.match(RETURN_RE);
  if (returnMatch) {
    returnType = returnMatch[1];
    body = body.slice(0, -returnMatch[0].length);
  }

  const params: ArgDef[] = [];
  const opts: OptDef[] = [];
  const tokens = body.match(TOKEN_RE) ?? [];

  let seenOptional = false;

  for (const token of tokens) {
    let m: RegExpMatchArray | null;

    if ((m = token.match(OPTION_RE))) {
      opts.push({ name: m[1], ...abiAnnotation(m[2]) });
      continue;
    }

    if ((m = token.match(REST_RE))) {
      if (params.length > 0 && params.at(-1)?.rest) {
        throw new ErrorException("only one rest parameter is allowed");
      }
      params.push({ ...paramName(m[1]), ...abiAnnotation(m[2]), rest: true });
      continue;
    }

    if ((m = token.match(OPTIONAL_RE))) {
      seenOptional = true;
      params.push({
        ...paramName(m[1]),
        ...abiAnnotation(m[2]),
        optional: true,
      });
      continue;
    }

    if ((m = token.match(HELPER_PARAM_RE))) {
      if (seenOptional) {
        throw new ErrorException(
          "required parameters must come before optional ones",
        );
      }
      params.push({ ...paramName(m[1]), type: "helper" });
      continue;
    }

    if ((m = token.match(REQUIRED_RE))) {
      if (seenOptional) {
        throw new ErrorException(
          "required parameters must come before optional ones",
        );
      }
      params.push({ ...paramName(m[1]), ...abiAnnotation(m[2]) });
      continue;
    }

    if ((m = token.match(BARE_PARAM_RE))) {
      if (seenOptional) {
        throw new ErrorException(
          "required parameters must come before optional ones",
        );
      }
      params.push({ ...paramName(m[1]), type: "any" });
    }
  }

  const restIndex = params.findIndex((p) => p.rest);
  if (restIndex !== -1 && restIndex !== params.length - 1) {
    throw new ErrorException("rest parameter must be the last parameter");
  }

  const annotated = returnType ? abiAnnotation(returnType) : undefined;
  return {
    params,
    opts,
    returnType: annotated?.type,
    ...(annotated?.abiType ? { returnAbiType: annotated.abiType } : {}),
  };
}

/** Types of the language that are EVM ones too. */
const evmType = (type: unknown): AbiParameter | undefined =>
  /^(address|bool|string|bytes|bytes32)$/.test(String(type))
    ? { type: type as string }
    : undefined;

/** Whether a node is the signature of a definition: a list, or a text. */
export const isSignature = (node: Node | undefined): node is Node =>
  node?.type === NodeType.StringLiteral || node?.type === NodeType.Signature;

/** The expressions of a signature: the tokens of its amounts, and its
 *  defaults. */
export const signatureNodes = (node: Node): Node[] =>
  (node as SignatureNode).params.flatMap(({ of, value }) => [
    ...(of ? [of] : []),
    ...(value ? [value] : []),
  ]);

const EVM_TYPE =
  /^(address|bool|string|bytes([1-9]|[12]\d|3[0-2])?|u?int(\d+)?)$/;

function isEvmType(name: string): boolean {
  const [, , , bits] = EVM_TYPE.exec(name) ?? [];
  return (
    EVM_TYPE.test(name) &&
    (!bits || (Number(bits) % 8 === 0 && Number(bits) > 0 && +bits <= 256))
  );
}

/** What is wrong with a signature written as a list whose types do not exist:
 *  they are those of the language, of the EVM, and `custom` ones of modules. */
export function unknownType(
  signature: Node,
  custom: (type: string) => boolean,
): string | undefined {
  if (signature.type !== NodeType.Signature) return;
  const text = String(signature.value);
  const types = [
    ...(text.match(TOKEN_RE) ?? []).flatMap(
      (token) => /:\s*([^\s]+?)\]?$/.exec(token)?.[1] ?? [],
    ),
    ...(RETURN_RE.exec(text)?.slice(1) ?? []),
  ].map((type) => (type.endsWith("[") ? `${type}]` : type));
  for (const type of types) {
    const whole = !/[([]/.test(type);
    const wrong = (type.match(/[a-zA-Z][\w-]*/g) ?? []).find(
      (name) =>
        !isEvmType(name) && !(whole && (isBuiltinType(name) || custom(name))),
    );
    if (wrong) return `there is no type "${wrong}"`;
  }
}

/** The signature a definition is written with, undefined when it has none.
 *  Throws when it says something that cannot be. */
export function signatureOf(
  node: Node | undefined,
): ParsedSignature | undefined {
  if (!isSignature(node)) return undefined;
  const text = String(node.value);
  const parsed = parseSignature(text);
  if (node.type !== NodeType.Signature) return parsed;
  const [issue] = signatureIssues(text);
  if (issue) throw new ErrorException(issue);
  const written = new Map(
    (node as SignatureNode).params.map((param) => [param.name, param]),
  );
  const notNumber = [...parsed.params, ...parsed.opts].find(
    ({ name, type }) => written.get(name)?.of && type !== "number",
  );
  if (notNumber)
    throw new ErrorException(
      `only a number is an amount of a token, and ${notNumber.name} is not one`,
    );
  const complete = <T extends ArgDef | OptDef>(def: T): T => ({
    ...def,
    abiType: def.abiType ?? evmType(def.type),
    defaultNode: written.get(def.name)?.value,
    tokenNode: written.get(def.name)?.of,
  });
  return {
    ...parsed,
    params: parsed.params.map(complete),
    opts: parsed.opts.map(complete),
    returnAbiType: parsed.returnAbiType ?? evmType(parsed.returnType),
    strict: true,
  };
}
