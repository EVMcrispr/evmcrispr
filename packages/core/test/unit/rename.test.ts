import "../setup";

import { describe, it } from "bun:test";
import { expect } from "@evmcrispr/test-utils";

import { getRenameEdits, prepareRename } from "../../src";

const SCRIPT = `load aragonos [connect grant @app]
connect mydao (
  grant @app(voting) @app(agent) ROLE
)`;

describe("Rename > imported names", () => {
  it("does not rewrite usages of an ambiguous import", () => {
    const script = "load ens [renew]\nload aragonos [connect>renew]\nrenew x";
    expect(prepareRename(script, { line: 3, col: 2 })).to.equal(null);
    expect(getRenameEdits(script, { line: 1, col: 11 }, "r")).to.have.property(
      "error",
    );
  });

  it("leaves module-local helpers and their implicit plain forms alone", () => {
    for (const name of ["state", "state!"]) {
      const script = `def module n (
  def @${name} [] number 1
  def @a [] number @state()
)
load stub [@state]
print @n:a() @state()`;
      expect(prepareRename(script, { line: 3, col: 21 })).to.equal(null);
      expect(getRenameEdits(script, { line: 6, col: 15 }, "s")).to.deep.equal({
        edits: [
          { line: 5, startCol: 11, endCol: 17, newText: "@state>@s" },
          { line: 6, startCol: 14, endCol: 19, newText: "s" },
        ],
      });
    }
  });

  it("distinguishes a module-local command from an import in its body", () => {
    const script = `load ens [renew register]
def module n (
  def renew [] (
    register a
  )
  def run [] (
    renew
  )
)
renew a`;
    expect(prepareRename(script, { line: 7, col: 5 })).to.equal(null);
    expect(prepareRename(script, { line: 4, col: 5 })?.text).to.equal(
      "register",
    );
    expect(getRenameEdits(script, { line: 1, col: 11 }, "r")).to.deep.equal({
      edits: [
        { line: 1, startCol: 10, endCol: 15, newText: "renew>r" },
        { line: 10, startCol: 0, endCol: 5, newText: "r" },
      ],
    });
  });

  it("prepares a rename on an unqualified command usage", () => {
    const r = prepareRename(SCRIPT, { line: 3, col: 3 });
    expect(r).to.deep.equal({
      line: 3,
      startCol: 2,
      endCol: 7,
      text: "grant",
    });
  });

  it("rejects positions that are not imported names", () => {
    // `mydao` argument
    expect(prepareRename(SCRIPT, { line: 2, col: 9 })).to.equal(null);
    // std command
    expect(prepareRename("set $a 1", { line: 1, col: 1 })).to.equal(null);
  });

  it("renames a command: rewrites the import entry and usages", () => {
    const r = getRenameEdits(SCRIPT, { line: 3, col: 3 }, "g");
    expect(r).to.deep.equal({
      edits: [
        { line: 1, startCol: 23, endCol: 28, newText: "grant>g" },
        { line: 3, startCol: 2, endCol: 7, newText: "g" },
      ],
    });
  });

  it("renames a helper from its import-list entry", () => {
    const r = getRenameEdits(SCRIPT, { line: 1, col: 30 }, "@a");
    expect(r).to.deep.equal({
      edits: [
        { line: 1, startCol: 29, endCol: 33, newText: "@app>@a" },
        { line: 3, startCol: 9, endCol: 12, newText: "a" },
        { line: 3, startCol: 22, endCol: 25, newText: "a" },
      ],
    });
  });

  it("updates an existing rename instead of stacking", () => {
    const script = "load aragonos [grant>g]\ng @me @me ROLE";
    const r = getRenameEdits(script, { line: 2, col: 0 }, "gr");
    expect(r).to.deep.equal({
      edits: [
        { line: 1, startCol: 15, endCol: 22, newText: "grant>gr" },
        { line: 2, startCol: 0, endCol: 1, newText: "gr" },
      ],
    });
  });

  it("drops the rename suffix when renaming back to the source name", () => {
    const script = "load aragonos [grant>g]\ng @me @me ROLE";
    const r = getRenameEdits(script, { line: 2, col: 0 }, "grant");
    expect(r).to.deep.equal({
      edits: [
        { line: 1, startCol: 15, endCol: 22, newText: "grant" },
        { line: 2, startCol: 0, endCol: 1, newText: "grant" },
      ],
    });
  });

  it("rejects collisions with other imports", () => {
    const script = "load aragonos [connect grant]";
    const r = getRenameEdits(script, { line: 1, col: 24 }, "connect");
    expect(r).to.have.property("error");
  });

  it("rejects invalid names", () => {
    const r = getRenameEdits(SCRIPT, { line: 3, col: 3 }, "not a name");
    expect(r).to.have.property("error");
  });

  it("only emits names that are legal in an import list", () => {
    for (const [col, name] of [
      [3, "send!"],
      [10, "lookup."],
      [10, "lookup-!"],
      [10, "lookup!"],
    ] as const)
      expect(getRenameEdits(SCRIPT, { line: 3, col }, name)).to.have.property(
        "error",
      );
  });

  it("preserves the live marker when changing the base name", () => {
    const script = "load math [@sqrt!]\nassert @sqrt!(4) == 2";
    expect(getRenameEdits(script, { line: 2, col: 10 }, "root")).to.deep.equal({
      edits: [
        { line: 1, startCol: 11, endCol: 17, newText: "@sqrt!>@root!" },
        { line: 2, startCol: 8, endCol: 13, newText: "root!" },
      ],
    });
  });

  it("rejects a name that would capture another unqualified call or a definition", () => {
    for (const suffix of ["print @other", "def @other [] number 1"]) {
      expect(
        getRenameEdits(`${SCRIPT}\n${suffix}`, { line: 3, col: 10 }, "other"),
      ).to.have.property("error");
    }
    expect(
      getRenameEdits(`${SCRIPT}\nprint @me`, { line: 3, col: 3 }, "print"),
    ).to.have.property("error");
    expect(
      getRenameEdits(
        `${SCRIPT}\nprint @ens:other`,
        { line: 3, col: 10 },
        "other",
      ),
    ).to.have.property("edits");
  });

  it("does not rewrite a partial script that is missing a use from its tree", () => {
    const incomplete = `${SCRIPT}\nprint @app(`;
    expect(
      getRenameEdits(incomplete, { line: 3, col: 10 }, "lookup"),
    ).to.have.property("error");
  });

  it("leaves qualified usages untouched", () => {
    const script =
      "load aragonos [grant]\ngrant @me @me ROLE\naragonos:grant @me @me ROLE";
    const r = getRenameEdits(script, { line: 2, col: 0 }, "g");
    expect(r).to.deep.equal({
      edits: [
        { line: 1, startCol: 15, endCol: 20, newText: "grant>g" },
        { line: 2, startCol: 0, endCol: 5, newText: "g" },
      ],
    });
  });
});
