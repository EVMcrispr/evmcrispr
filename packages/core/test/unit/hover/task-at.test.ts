import { describe, expect, it } from "bun:test";
import { taskCommandAt } from "../../../src/hover/task";

/** The place of the command whose task is shown at the `^` under a line. */
const at = (marked: string) => {
  const lines = marked.split("\n");
  const i = lines.findIndex((line) => /^\s*\^$/.test(line));
  const col = lines[i].indexOf("^");
  lines.splice(i, 1);
  return taskCommandAt(lines.join("\n"), { line: i, col });
};

describe("The command whose task a hover shows", () => {
  it("is the one whose name is pointed at, also inside a block", () => {
    expect(at("load cow\ncow:sell 1 $a for $b\n   ^")).toEqual({
      line: 2,
      col: 0,
    });
    expect(at("batch (\n  cow:sell 1 $a for $b\n      ^\n)")).toEqual({
      line: 2,
      col: 2,
    });
  });

  it("is not that of an argument, or of a word in a comment", () => {
    expect(at("cow:sell 1 $a for $b\n           ^")).toBeUndefined();
    expect(at("# cow:sell now\n   ^\nprint 1")).toBeUndefined();
  });

  it("is the one that gave the variable, through other names of it", () => {
    const script = "cow:sell 1 a for b => [$order]\nset $mine $order\n";
    expect(at(`${script}wait for $mine\n          ^`)).toEqual({
      line: 1,
      col: 0,
    });
    expect(
      at("cow:sell 1 a for b => [$order]\n                         ^"),
    ).toEqual({ line: 1, col: 0 });
  });

  it("is not guessed for a variable that two lines give", () => {
    const twice = (last: string) =>
      `cow:sell 1 a for b => [$order]\n${last}\nwait for $order\n           ^`;
    expect(at(twice("cow:sell 2 a for b => [$order]"))).toBeUndefined();
    expect(at(twice("set $order 1"))).toBeUndefined();
    expect(at(twice('exec a "f()" -!> [$order]'))).toBeUndefined();
  });

  it("is not that of a task made outside the fork it is read in", () => {
    expect(
      at(
        "cow:sell 1 a for b => [$order]\nsim:fork (\n  wait for $order\n            ^\n)",
      ),
    ).toBeUndefined();
  });
});
