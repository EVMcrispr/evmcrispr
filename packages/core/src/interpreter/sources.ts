import type { AST, Node } from "@evmcrispr/sdk";
import { sliceNodeText } from "@evmcrispr/sdk/host";
import { commentAbove } from "../comments";

/**
 * Which source each node of a run was parsed from: the script's, or that
 * of a module file it loads. A node's location is over its own source, so
 * read over another it would quote something else.
 */
export class SourceRegistry {
  #unread: { source: string; ast: AST }[] = [];
  #lines = new WeakMap<object, string[]>();

  add(source: string, ast: AST): void {
    this.#unread.push({ source, ast });
  }

  /** The text `node` was written as; undefined for one nobody wrote. */
  textOf(node: Node): string | undefined {
    const lines = this.#linesOf(node);
    return lines && sliceNodeText(lines, node);
  }

  /** The comment above `node`: the description of a definition. */
  commentAbove(node: Node): string | undefined {
    const lines = this.#linesOf(node);
    return lines && commentAbove(lines, node);
  }

  #linesOf(node: Node): string[] | undefined {
    for (const { source, ast } of this.#unread.splice(0))
      this.#index(ast.body, source.split("\n"));
    return this.#lines.get(node);
  }

  #index(value: unknown, lines: string[]): void {
    if (typeof value !== "object" || value === null) return;
    if (this.#lines.has(value)) return;
    this.#lines.set(value, lines);
    for (const child of Object.values(value)) this.#index(child, lines);
  }
}
