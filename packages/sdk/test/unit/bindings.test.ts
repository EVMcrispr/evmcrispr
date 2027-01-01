import { expect, it } from "bun:test";
import { BindingsManager } from "../../src/BindingsManager";
import { BindingsSpace, NodeType } from "../../src/types";
import { text } from "../../src/utils/value";

const { USER, MODULE, IMPORT } = BindingsSpace;

it("enumerates the nearest binding per name and space, like lookup", () => {
  const b = new BindingsManager();
  b.setBinding("orders", { commands: {}, helpers: {} }, MODULE);
  b.setBinding("$x", text("outer"), USER);
  b.enterScope();
  b.setBinding(
    "orders",
    { kind: "command", module: "other", name: "orders" },
    IMPORT,
  );
  b.setBinding("$x", text("inner"), USER);
  expect(b.getAllBindings({ spaceFilters: [MODULE] })).toEqual([
    b.getBinding("orders", MODULE)!,
  ]);
  expect(b.getAllBindings()).toHaveLength(3);
  expect(b.getAllBindings({ onlyLocal: true })).toHaveLength(2);
  expect(b.getAllBindings({ spaceFilters: [USER] })).toEqual([
    b.getBinding("$x", USER)!,
  ]);
});

it("overwrites the global value when a local value has the same name", () => {
  const b = new BindingsManager();
  b.setBinding("$x", text("outer"), USER);
  b.enterScope();
  b.setBinding("$x", text("inner"), USER);
  b.setBinding("$x", text("updated"), USER, true, undefined, true);
  expect(b.getBindingValue("$x", USER)).toEqual(text("inner"));
  b.exitScope();
  expect(b.getBindingValue("$x", USER)).toEqual(text("updated"));
});

it("restores only the scope where a checkpoint was taken", () => {
  const b = new BindingsManager();
  b.setBinding("$x", text("outer"), USER);
  b.enterScope();
  b.setBinding("$x", text("before"), USER);
  const restore = b.checkpointLocal(USER);
  b.setBinding("$x", text("after"), USER, false, undefined, true);
  b.enterScope();
  b.setBinding("$y", text("nested"), USER);
  restore();
  expect(b.getBindingValue("$y", USER)).toEqual(text("nested"));
  b.exitScope();
  expect(b.getBindingValue("$x", USER)).toEqual(text("before"));
  b.exitScope();
  expect(b.getBindingValue("$x", USER)).toEqual(text("outer"));
});

it("retains unresolved syntax and origins when seeding a new manager", () => {
  const b = new BindingsManager();
  const origin = new Set([{}]);
  b.origin = () => origin;
  b.setUnresolved("$x", { type: NodeType.Bareword, value: "unknown" });
  const copy = new BindingsManager(b.getAllBindings());
  expect(copy.getBinding("$x", USER)).toEqual(b.getBinding("$x", USER));
  copy.setBinding("$x", text("resolved"), USER, false, undefined, true);
  expect(b.getBindingValue("$x", USER)).toBeNull();
});

it("rolls back user assignments in all enclosing scopes of a refused command", () => {
  const b = new BindingsManager();
  b.setBinding("$token", text("original"), USER);
  b.enterScope();
  b.setBinding("$local", text("before"), USER);
  b.enterScope();
  const restore = b.checkpointUserBindings();
  b.setBinding("$token", text("replacement"), USER, true, undefined, true);
  b.assignAt(1, "$local", text("changed"), USER);
  b.setBinding("$new", text("new"), USER, true);
  b.setBinding("orders", { commands: {}, helpers: {} }, MODULE);
  restore();
  expect(b.getBindingValue("$token", USER)).toEqual(text("original"));
  expect(b.getBindingValue("$local", USER)).toEqual(text("before"));
  expect(b.hasBinding("$new", USER)).toBe(false);
  expect(b.hasBinding("orders", MODULE)).toBe(true);
});
