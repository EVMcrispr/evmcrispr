import type {
  BindingsManager,
  HelperArgDefEntry,
  ICommand,
} from "@evmcrispr/sdk";
import type { Position } from "@evmcrispr/sdk/host";
import { resolveArgDefIndex } from "@evmcrispr/sdk/host";

import { lookupAt } from "./definitions";
import { parseScript } from "./parsers/script";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ParameterInfo = {
  label: string;
  documentation?: string;
};

export type SignatureInfo = {
  label: string;
  documentation?: string;
  parameters: ParameterInfo[];
};

export type SignatureHelp = {
  signatures: SignatureInfo[];
  activeSignature: number;
  activeParameter: number;
};

// ---------------------------------------------------------------------------
// Text-based helper detection
// ---------------------------------------------------------------------------

/** The closing parenthesis is often still missing while typing. Track
 * arguments at each nesting level, skipping quoted text and comments.
 * A space after a complete argument moves to the next parameter. */
function findEnclosingHelper(text: string, offset: number) {
  interface Frame {
    module?: string;
    name?: string;
    activeParam: number;
    start?: number;
  }
  const stack: Frame[] = [];
  const before = text.slice(0, offset);
  const tokens =
    /"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|#[^\n]*|@(?:([\w-]+):)?([\w.-]+!?)\(|[()[\]{}]|[\s,]+|[^"'#@()[\]{},\s]+|@/g;
  for (const match of before.matchAll(tokens)) {
    const [token, module, name] = match;
    const frame = stack.at(-1);
    if (token.startsWith("#")) continue;
    if (/^[\s,]/.test(token)) {
      if (frame?.start !== undefined) {
        const arg = before.slice(frame.start, match.index);
        if (!/^[a-zA-Z][\w-]*:\s*$/.test(arg)) {
          if (!/^[a-zA-Z][\w-]*:/.test(arg)) frame.activeParam++;
          frame.start = undefined;
        }
      }
      continue;
    }
    if (frame) frame.start ??= match.index;
    if (name || token === "(" || token === "[" || token === "{")
      stack.push({ module, name, activeParam: 0 });
    else if (token === ")" || token === "]" || token === "}") stack.pop();
  }
  const frame = stack.findLast((entry) => entry.name);
  if (!frame?.name) return null;
  const activeParamName =
    frame.start === undefined
      ? undefined
      : /^([a-zA-Z][\w-]*):/.exec(before.slice(frame.start))?.[1];
  return { ...frame, name: frame.name, activeParamName };
}

/**
 * Convert a 1-indexed line + 0-indexed col position to a 0-indexed
 * character offset within `text`.
 */
function positionToOffset(text: string, pos: Position): number {
  const lines = text.split("\n");
  let offset = 0;
  for (let i = 0; i < pos.line - 1 && i < lines.length; i++) {
    offset += lines[i].length + 1; // +1 for newline
  }
  return offset + pos.col;
}

// ---------------------------------------------------------------------------
// Signature builders
// ---------------------------------------------------------------------------

function buildHelperSignature(
  helperName: string,
  argDefs: HelperArgDefEntry[],
  returnType: string | string[] | undefined,
  description: string | undefined,
): SignatureInfo {
  const params: ParameterInfo[] = argDefs.map((a) => {
    if (a.written) return { label: a.written, documentation: a.description };
    const typeLabel = Array.isArray(a.type) ? a.type.join(" | ") : a.type;
    // namedOnly defs render in call syntax: they can only be spelled
    // `name:value`.
    if (a.namedOnly) {
      return { label: `[${a.name}:${typeLabel}]` };
    }
    const suffix = a.rest ? "..." : "";
    const opt = a.optional ? "?" : "";
    return { label: `${a.name}${opt}: ${typeLabel}${suffix}` };
  });

  const paramLabels = params.map((p) => p.label).join(", ");
  const retLabel = Array.isArray(returnType)
    ? returnType.join(" | ")
    : returnType;
  const ret = retLabel ? ` → ${retLabel}` : "";
  const label = `@${helperName}(${paramLabels})${ret}`;

  return { label, documentation: description, parameters: params };
}

function buildCommandSignature(
  commandName: string,
  moduleName: string | undefined,
  command: ICommand,
): SignatureInfo {
  const prefix = moduleName && moduleName !== "std" ? `${moduleName}:` : "";

  const params: ParameterInfo[] = command.argDefs.map((a) => {
    if (a.written)
      return {
        label: a.optional ? `[${a.written}]` : a.written,
        documentation: a.description,
      };
    const suffix = a.rest ? "..." : "";
    const typeLabel = Array.isArray(a.type) ? a.type.join(" | ") : a.type;
    const label = `${a.name}: ${typeLabel}${suffix}`;
    return {
      label: a.optional || a.rest ? `[${label}]` : `<${label}>`,
    };
  });

  for (const o of command.optDefs) {
    params.push({
      label: `[${o.written ?? `--${o.name} ${o.type}`}]`,
      ...(o.written ? { documentation: o.description } : {}),
    });
  }

  const label = `${prefix}${commandName} ${params
    .map((p) => p.label)
    .join(" ")}`;

  return {
    label,
    documentation: command.description,
    parameters: params,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function getSignatureHelp(
  script: string,
  position: Position,
  moduleCache: BindingsManager,
): Promise<SignatureHelp | null> {
  const offset = positionToOffset(script, position);

  // 1. Check if we're inside a helper call  (text-based — works with
  //    incomplete input where the parser may not produce a node)
  const helper = findEnclosingHelper(script, offset);
  if (helper) {
    const info = lookupAt(script, position.line, moduleCache).helper(
      helper.name,
      helper.module,
    );
    if (info?.argDefs && info.argDefs.length > 0) {
      const sig = buildHelperSignature(
        helper.module ? `${helper.module}:${helper.name}` : helper.name,
        info.argDefs,
        info.result ?? info.returnType,
        info.description,
      );
      // A `name:` under the cursor targets its def directly.
      const namedIdx = helper.activeParamName
        ? info.argDefs.findIndex((d) => d.name === helper.activeParamName)
        : -1;
      return {
        signatures: [sig],
        activeSignature: 0,
        activeParameter:
          namedIdx >= 0
            ? namedIdx
            : Math.min(helper.activeParam, sig.parameters.length - 1),
      };
    }
  }

  // 2. Fall back to command signature help  (AST-based)
  let ast;
  try {
    ast = parseScript(script).ast;
  } catch {
    return null;
  }

  const commandNode = ast.getCommandAtLine(position.line);
  if (!commandNode) return null;

  const resolved = await lookupAt(script, position.line, moduleCache).command(
    commandNode.name,
    commandNode.module,
  );
  if (!resolved) return null;

  const { command } = resolved;
  if (command.argDefs.length === 0 && command.optDefs.length === 0) {
    return null;
  }

  // Determine if cursor is past the command name
  const startCol = commandNode.loc?.start.col ?? 0;
  const moduleLen = (commandNode.module ?? "").length;
  const colonLen = commandNode.module ? 1 : 0;
  const nameEnd = startCol + moduleLen + colonLen + commandNode.name.length;

  if (position.col <= nameEnd) return null;

  // A parameter stays active until the cursor moves past its value.
  const ended = (pos: Position) =>
    pos.line < position.line ||
    (pos.line === position.line && pos.col < position.col);
  let activeParam = commandNode.args.filter(
    (arg) => arg.loc && ended(arg.loc.end),
  ).length;
  // Map the positional index to its arg definition (optional special-typed
  // defs may have been skipped), then clamp to valid range
  const defIdx = resolveArgDefIndex(
    command.argDefs,
    commandNode.args,
    activeParam,
  );
  activeParam = defIdx >= 0 ? defIdx : activeParam;
  activeParam = Math.min(activeParam, command.argDefs.length - 1);
  if (activeParam < 0) activeParam = 0;

  const option = commandNode.opts.find(
    ({ loc }) => loc && ended(loc.start) && !ended(loc.end),
  );
  if (option) {
    const index = command.optDefs.findIndex((def) => def.name === option.name);
    if (index >= 0) activeParam = command.argDefs.length + index;
  }

  const sig = buildCommandSignature(
    commandNode.name,
    commandNode.module,
    command,
  );

  return {
    signatures: [sig],
    activeSignature: 0,
    activeParameter: activeParam,
  };
}
