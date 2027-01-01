import type {
  AST,
  BlockExpressionNode,
  CommandExpressionNode,
  DefValue,
  HelperFunctionNode,
  Module,
  NodesInterpreters,
} from "@evmcrispr/sdk";
import {
  BindingsSpace,
  ErrorException,
  EvmlModule,
  NodeType,
  resolveModuleSource,
  signatureOf,
} from "@evmcrispr/sdk";

export function validModuleName(name: string): boolean {
  return /^[a-zA-Z][a-zA-Z-]{0,62}$/.test(name) && !name.endsWith("-");
}

/** Validate an EVML module name / load alias: charset, the reserved `std`
 *  prelude, and actual double-binding. Registered-but-unloaded names are
 *  deliberately allowed (local definitions shadow the registry) so scripts
 *  published today keep working when future built-in modules take the same
 *  name. */
export function checkEvmlModuleName(module: Module, name: string): void {
  if (!validModuleName(name)) {
    throw new ErrorException(
      `invalid module name "${name}" — use letters and dashes, starting with a letter`,
    );
  }
  if (name === "std") {
    throw new ErrorException(`module name "std" is reserved`);
  }
  if (module.context.modules.some((m) => m.name === name)) {
    throw new ErrorException(`module ${name} already loaded`);
  }
}

/** Check the declaration without executing the definitions. */
function checkModuleBody(
  blockNode: BlockExpressionNode,
  canonicalName: string,
): void {
  const names = new Set<string>();
  for (const node of blockNode.body) {
    if (node.name !== "def" || (node.module && node.module !== "std")) {
      throw new ErrorException(
        `module blocks may only contain def commands (found "${commandLabel(node)}")`,
      );
    }
    const [name, signature] = node.args;
    if (name?.type === NodeType.Bareword && name.value === "module") {
      throw new ErrorException(
        `nested module definitions are not allowed (in module ${canonicalName})`,
      );
    }
    if (name?.type === NodeType.Bareword && name.value === "return") {
      throw new ErrorException(
        `"def return" can only be used inside a def command body (in module ${canonicalName})`,
      );
    }
    if (node.args.length !== 3)
      throw new ErrorException("def expects <name> <params> <body>");
    const key =
      name.type === NodeType.HelperFunctionExpression
        ? `@${(name as HelperFunctionNode).name}`
        : String(name.value);
    if (names.has(key))
      throw new ErrorException(
        `Duplicate def name ${key} in module ${canonicalName}`,
      );
    names.add(key);
    signatureOf(signature);
  }
}

/**
 * Build an EvmlModule from a `module <name> ( ... )` block: validate the
 * block contains only `def` commands, interpret them in a throwaway scope
 * (def binds scope-locally), collect the resulting DefValues and wrap them
 * into a module instance named `alias`.
 */
export async function buildEvmlModule(
  module: Module,
  blockNode: BlockExpressionNode,
  alias: string,
  canonicalName: string,
  interpreters: NodesInterpreters,
  /** The file it comes from, when it is not of the script. */
  source?: string,
): Promise<EvmlModule> {
  // An external file has already passed this check in moduleDeclaration.
  if (!source) checkModuleBody(blockNode, canonicalName);

  const bm = module.bindingsManager;
  const defs = new Map<string, DefValue>();
  bm.enterScope();
  try {
    for (const defNode of blockNode.body) {
      try {
        await interpreters.interpretNode(defNode);
      } catch (err) {
        const msg = (err as Error).message;
        if (msg.includes("already exists")) {
          throw new ErrorException(
            `duplicate def name in module ${canonicalName}`,
          );
        }
        throw err;
      }
    }
    for (const binding of bm.getAllBindings({
      onlyLocal: true,
      spaceFilters: [BindingsSpace.DEF],
    })) {
      defs.set(binding.identifier, binding.value as DefValue);
    }
  } finally {
    bm.exitScope();
  }

  return new EvmlModule(alias, canonicalName, defs, module.context, source);
}

/** Register a built EVML module for execution: publish its metadata to the
 *  MODULE space (mirroring `load`) and add it to the loaded-modules list. */
export function registerEvmlModule(module: Module, instance: EvmlModule): void {
  module.bindingsManager.setBinding(
    instance.name,
    instance.toModuleData(),
    BindingsSpace.MODULE,
    true,
  );
  module.context.modules.push(instance);
}

function commandLabel(node: CommandExpressionNode): string {
  return node.module ? `${node.module}:${node.name}` : node.name;
}

export const IPFS_FROM_RE = /^ipfs:\/\/([a-zA-Z0-9]+)(?:#([A-Za-z0-9_-]+))?$/;

/** Whether a command node is a `def module <name> ( ... )` definition. */
export function isModuleDefNode(node: CommandExpressionNode): boolean {
  return (
    node.name === "def" &&
    (!node.module || node.module === "std") &&
    node.args[0]?.type === NodeType.Bareword &&
    node.args[0].value === "module"
  );
}

/**
 * Load an external EVML module file: fetch the CID's plain text, parse it,
 * require exactly one `def module <name> ( ... )` command whose name matches
 * `canonical` (the name written in the load line), and build the module
 * under `alias` (the `>` rename, or the canonical name itself).
 */
export async function loadExternalEvmlModule(
  module: Module,
  canonical: string,
  alias: string,
  from: string,
  interpreters: NodesInterpreters,
): Promise<EvmlModule> {
  checkEvmlModuleName(module, alias);

  const m = from.match(IPFS_FROM_RE);
  if (!m) {
    throw new ErrorException(
      `--from only supports ipfs://<cid> or ipfs://<cid>#<key> sources, got ${from.split("#", 1)[0]}`,
    );
  }

  const origin = `ipfs://${m[1]}`;
  const raw = await module.ipfsResolver.evml(m[1]);
  const source = await resolveModuleSource(raw, { decryptionKey: m[2] });

  let ast: AST;
  let errors: string[];
  try {
    ({ ast, errors } = module.context.parseEvml(source));
  } catch (err) {
    throw new ErrorException(
      `couldn't parse module file ${origin}: ${(err as Error).message}`,
    );
  }
  if (errors.length) {
    throw new ErrorException(
      `module file ${origin} has parse errors:\n${errors.join("\n")}`,
    );
  }

  try {
    await module.context.checkRules?.(ast.body);
  } catch (err) {
    throw new ErrorException(
      `module file ${origin}: ${(err as Error).message}`,
    );
  }

  const { declaredName, blockNode } = moduleDeclaration(ast, origin);
  checkModuleDeclaration(declaredName, canonical, origin);

  return buildEvmlModule(
    module,
    blockNode,
    alias,
    declaredName,
    interpreters,
    origin,
  );
}

/** The editor and execution accept the same module file, including its
 * declared name when a script imports it under an alias. */
export function moduleDeclaration(ast: AST, from: string) {
  const commands = ast.body.filter(
    (n): n is CommandExpressionNode => n?.type === NodeType.CommandExpression,
  );
  if (commands.length !== 1 || !isModuleDefNode(commands[0])) {
    throw new ErrorException(
      `module file ${from} must contain exactly one def module command`,
    );
  }

  const moduleNode = commands[0];
  const nameArg = moduleNode.args[1];
  const declaredName =
    nameArg?.type === NodeType.Bareword ? String(nameArg.value) : undefined;
  if (!declaredName) {
    throw new ErrorException(
      `module file ${from}: the def module command needs a name`,
    );
  }
  const blockNode = moduleNode.args[2] as BlockExpressionNode | undefined;
  if (blockNode?.type !== NodeType.BlockExpression) {
    throw new ErrorException(
      `module file ${from}: the def module command needs a block body`,
    );
  }
  if (moduleNode.args.length !== 3 || moduleNode.opts.length)
    throw new ErrorException(
      `module file ${from}: unexpected arguments to def module`,
    );

  checkModuleBody(blockNode, declaredName);
  return { declaredName, blockNode };
}

export function checkModuleDeclaration(
  declaredName: string,
  canonical: string,
  from: string,
): void {
  if (declaredName !== canonical) {
    throw new ErrorException(
      `module file ${from} declares module "${declaredName}", not "${canonical}" — load it as \`load ${declaredName} --from ...\` (optionally with a >rename)`,
    );
  }
}
