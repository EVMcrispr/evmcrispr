import { SymbolTable } from "jsymbol";

import { ErrorException } from "./errors";
import type { Binding, BindingOrigin, Node, RelativeBinding } from "./types";
import { BindingsSpace } from "./types";

import type { Param } from "./utils/encoders";
import { toValue } from "./utils/value";

// Existing module writers still supply native inputs. Read paths always see Value.
type BindingInput<B extends BindingsSpace> =
  | RelativeBinding<B>["value"]
  | (B extends BindingsSpace.USER ? Param : never);

type AllBindingsOpts = Partial<{
  onlyLocal: boolean;
  spaceFilters: BindingsSpace[];
  ignoreNullValues?: boolean;
}>;

const defaultOpts: AllBindingsOpts = {
  onlyLocal: false,
  spaceFilters: [],
};

export class BindingsManager {
  #bindings: SymbolTable<Binding>;
  #metadata: Map<string, string>;
  /** Asked at each assignment of a variable what its value comes from. */
  origin?: () => BindingOrigin | undefined;
  /** The symbols of the scopes around the current one, outermost first. */
  #outer: Map<string, Binding[]>[] = [];
  /** The depths of the scopes that calls of definitions of a module run in. */
  #calls: number[] = [];

  constructor(initialBindings: Binding[] = []) {
    this.#bindings = new SymbolTable<Binding>((b) => b.identifier);
    this.#metadata = new Map();
    initialBindings.forEach((b) => {
      this.setBinding(b.identifier, b.value, b.type, false);
    });
  }

  /** `module`: a definition of a module is called, and the scope holds the
   *  module's names. The one its body runs in is the next. */
  enterScope(kind?: "module"): void {
    this.#outer.push(this.#bindings.symbols);
    this.#bindings.enterScope();
    if (kind) this.#calls.push(this.depth + 1);
  }

  exitScope(): void {
    if (this.#calls.at(-1) === this.depth + 1) this.#calls.pop();
    this.#outer.pop();
    this.#bindings.exitScope();
  }

  /** How many scopes are around the current one: 0 is the script's own. */
  get depth(): number {
    return this.#outer.length;
  }

  /** The depth of the scope the running definition of a module keeps its
   *  variables in. Undefined in the script's own code. */
  get callDepth(): number | undefined {
    return this.#calls.at(-1);
  }

  /** The depth of the innermost scope that holds a name. */
  depthOf(name: string, space: BindingsSpace): number | undefined {
    const scopes = [...this.#outer, this.#bindings.symbols];
    const at = scopes.findLastIndex((symbols) =>
      symbols.get(name)?.some((b) => b.type === space),
    );
    return at < 0 ? undefined : at;
  }

  /** Assign a name in the scope at a depth, whatever scope is current. */
  assignAt<BSpace extends BindingsSpace>(
    depth: number,
    name: string,
    value: BindingInput<BSpace>,
    space: BSpace,
  ): void {
    this.assignManyAt(depth, [[name, value]], space);
  }

  /** Validate all slots of a destructure before publishing any of them. */
  assignManyAt<BSpace extends BindingsSpace>(
    depth: number,
    assignments: readonly [string, BindingInput<BSpace>][],
    space: BSpace,
  ): void {
    const symbols = this.#outer[depth] ?? this.#bindings.symbols;
    const pending = assignments.map(([identifier, value]) =>
      this.#mark({ identifier, value, type: space } as Binding),
    );
    for (const next of pending) {
      const known = symbols.get(next.identifier) ?? [];
      const same = known.find((b) => b.type === space);
      if (same) this.#replace(same, next);
      else symbols.set(next.identifier, [...known, next]);
    }
  }

  /** Runs `body` with these names as the script has them, whatever the scopes
   *  around the current one say. */
  async asInScript<T>(
    names: Iterable<string>,
    body: () => Promise<T>,
  ): Promise<T> {
    const { USER } = BindingsSpace;
    const script = this.#outer[0] ?? this.#bindings.symbols;
    this.enterScope();
    try {
      for (const name of names) {
        const own = script.get(name)?.find((b) => b.type === USER);
        if (own) this.#bindings.symbols.set(name, [own]);
        else if (this.depthOf(name, USER) !== undefined)
          throw new ErrorException(`${name} is not defined`);
      }
      return await body();
    } finally {
      this.exitScope();
    }
  }

  /** An editor may know the source of a variable before it knows its value. */
  setUnresolved(name: string, syntax: Node): void {
    this.#setBinding(
      { type: BindingsSpace.USER, identifier: name, value: null, syntax },
      false,
      true,
    );
  }

  getBindingValue<BSpace extends BindingsSpace>(
    name: string,
    space: BSpace,
  ): RelativeBinding<BSpace>["value"] | undefined {
    return this.#getBinding(name, space)?.value;
  }

  getBinding<BSpace extends BindingsSpace>(
    identifier: string,
    type: BSpace,
  ): RelativeBinding<BSpace> | undefined {
    return this.#getBinding(identifier, type);
  }

  getAllBindings({
    onlyLocal = false,
    spaceFilters: spaces = [],
    ignoreNullValues = true,
  }: AllBindingsOpts = defaultOpts): Binding[] {
    const allBindingsMapping = new Map<string, Binding[]>();
    let currentBindings: SymbolTable<Binding> | undefined = this.#bindings;

    do {
      currentBindings.symbols.forEach((bindings, identifier) => {
        if (allBindingsMapping.has(identifier)) {
          return;
        }

        let filteredBindings = bindings;
        if (spaces.length) {
          filteredBindings = bindings.filter((b) => spaces.includes(b.type));
        }

        allBindingsMapping.set(identifier, filteredBindings);
      });
      currentBindings = currentBindings.parent;
    } while (!onlyLocal && currentBindings);

    const bindings = [...allBindingsMapping.values()].flat();

    if (ignoreNullValues) {
      return bindings.filter(
        (b) => b.value != null || (b.type === BindingsSpace.USER && b.syntax),
      );
    }
    return bindings;
  }

  getAllBindingIdentifiers(
    opts: AllBindingsOpts = defaultOpts,
  ): Binding["identifier"][] {
    return this.getAllBindings(opts).map((b) => b.identifier);
  }

  getMetadata(key: string): string | undefined {
    return this.#metadata.get(key);
  }

  setMetadata(key: string, value: string): void {
    this.#metadata.set(key, value);
  }

  setBinding<BSpace extends BindingsSpace>(
    name: string,
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
    value: BindingInput<BSpace>,
    memSpace: BSpace,
    isGlobal = false,
    parent?: RelativeBinding<BSpace>,
    overwrite = false,
  ): void {
    this.#setBinding(
      {
        identifier: name,
        value,
        type: memSpace,
        parent,
      } as Binding,
      isGlobal,
      overwrite,
    );
  }

  setBindings(
    bindingOrbindings: Binding | Binding[],
    isGlobal = false,
    overwrite = false,
  ): void {
    if (Array.isArray(bindingOrbindings)) {
      bindingOrbindings.forEach((b) => {
        this.#setBinding(b, isGlobal, overwrite);
      });
    } else {
      this.#setBinding(bindingOrbindings, isGlobal, overwrite);
    }
  }

  trySetBindings(bindings: Binding[]): void {
    bindings.forEach((b) => {
      if (!this.hasBinding(b.identifier, b.type)) {
        this.#bindings.add(this.#mark(b));
      }
    });
  }

  #mark(binding: Binding): Binding {
    if (binding.type === BindingsSpace.USER) {
      if (binding.value != null) binding.value = toValue(binding.value);
      if (this.origin) binding.origin = this.origin();
    }
    return binding;
  }

  #replace(previous: Binding, next: Binding): void {
    previous.value = next.value;
    previous.origin = next.origin;
    if (
      previous.type === BindingsSpace.USER &&
      next.type === BindingsSpace.USER
    )
      previous.syntax = next.syntax;
  }

  #setBinding(binding: Binding, isGlobal: boolean, overwrite: boolean): void {
    this.#mark(binding);
    try {
      if (isGlobal) {
        this.#bindings.addToGlobalScope(binding);
      } else {
        this.#bindings.add(binding);
      }
    } catch (_err) {
      if (overwrite) {
        const b = this.#bindings.lookup(binding.identifier, binding.type);
        if (b?.length) {
          this.#replace(b[0], binding);
          return;
        }
      }

      throw new ErrorException(
        `${isGlobal ? "global" : ""} binding ${
          binding.identifier
        } already exists on current scope of ${binding.type} memory space`,
      );
    }
  }

  #getBinding<BSpace extends BindingsSpace>(
    identifier: string,
    type: BSpace,
  ): RelativeBinding<BSpace> | undefined {
    const binding = this.#bindings.lookup(identifier, type);

    return binding?.length
      ? (binding[0] as RelativeBinding<BSpace>)
      : undefined;
  }

  hasBinding(name: string, memSpace: BindingsSpace): boolean {
    return !!this.#getBinding(name, memSpace);
  }

  /** Roll back local bindings after a command fails while collecting an atomic plan. */
  checkpointLocal(space: BindingsSpace): () => void {
    const scope = this.#bindings;
    const saved = new Map(
      [...scope.symbols].map(([name, bindings]) => [
        name,
        bindings.filter((b) => b.type === space).map((b) => ({ ...b })),
      ]),
    );
    return () => {
      for (const name of new Set([...scope.symbols.keys(), ...saved.keys()])) {
        const bindings = [
          ...(scope.symbols.get(name) ?? []).filter((b) => b.type !== space),
          ...(saved.get(name) ?? []),
        ];
        if (bindings.length) scope.symbols.set(name, bindings);
        else scope.symbols.delete(name);
      }
    };
  }

  /** Remove all bindings belonging to the given space (across all scopes). */
  clearSpace(space: BindingsSpace): void {
    let scope: SymbolTable<Binding> | undefined = this.#bindings;
    while (scope) {
      for (const [identifier, bindings] of scope.symbols) {
        const remaining = bindings.filter((b) => b.type !== space);
        if (remaining.length === 0) {
          scope.symbols.delete(identifier);
        } else if (remaining.length !== bindings.length) {
          scope.symbols.set(identifier, remaining);
        }
      }
      scope = scope.parent;
    }
  }
}
