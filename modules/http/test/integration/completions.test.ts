import "../setup";
import { beforeAll, describe, it } from "bun:test";

import type { CompletionItem } from "@evmcrispr/sdk";
import type { CompletionItemKind } from "@evmcrispr/sdk/host";
import { expect } from "@evmcrispr/test-utils";
import { type EvmlWorkspace, evml } from "@evmcrispr/test-utils/evml";
import { jsonPathCompletions } from "../../src/utils";

const onlyKind = (
  items: CompletionItem[],
  kind: CompletionItemKind,
): CompletionItem[] => items.filter((i) => i.kind === kind);

const LOAD_PREFIX = "load http\n";

// ---------------------------------------------------------------------------
// Tests – @json json-path completions
// ---------------------------------------------------------------------------

describe("Completions – @json json-path autocomplete", () => {
  let evm: EvmlWorkspace;

  const hasLabel = (items: CompletionItem[], label: string): boolean =>
    items.some((i) => i.label === label);

  const hasInsertText = (items: CompletionItem[], text: string): boolean =>
    items.some((i) => i.insertText === text);

  const TOKENLIST_URL = "https://api.evmcrispr.com/tokenlist/1";

  beforeAll(() => {
    evm = evml.workspace();
  });

  it("completes chained and negative indices, including a root array", () => {
    const data = [[{ first: 1 }, { last: 2 }]];
    const items = jsonPathCompletions(data, "$[0][-1].la");
    expect(items.map((i) => [i.label, i.insertText])).to.deep.equal([
      ["$[0][-1].last", ".last"],
    ]);
    expect(hasLabel(jsonPathCompletions(data, "$["), "$[0]")).to.be.true;
    expect(
      hasLabel(
        jsonPathCompletions({ data }, "$.data[0][0]"),
        "$.data[0][0].first",
      ),
    ).to.be.true;
  });

  it("suggests only wildcard paths available on every selected item", () => {
    const data = { orders: [{ id: 1, extra: true }, { id: 2 }] };
    for (const path of ["$.orders[*].", "$.orders.*."])
      expect(jsonPathCompletions(data, path).map((i) => i.label)).to.deep.equal(
        [`${path}id`],
      );
  });

  it('@json(@fetch(url) "$.<cursor>") should suggest root-level keys without suffix', async () => {
    const before = `${LOAD_PREFIX}print @http:json(@http:fetch("${TOKENLIST_URL}") "$.`;
    const after = '")';
    const script = before + after;
    const position = { line: 2, col: before.length - LOAD_PREFIX.length };
    const items = await evm.getCompletions(script, position);
    const fieldItems = onlyKind(items, "field");
    expect(fieldItems).to.have.lengthOf(7);
    expect(hasLabel(fieldItems, "$.name")).to.be.true;
    expect(hasLabel(fieldItems, "$.tokens")).to.be.true;
    expect(hasLabel(fieldItems, "$.version")).to.be.true;
    expect(hasLabel(fieldItems, "$.tags")).to.be.true;
    expect(hasInsertText(fieldItems, "$.tokens")).to.be.true;
    expect(hasInsertText(fieldItems, "$.name")).to.be.true;
  });

  it("suggests json-path keys for unqualified imported spellings too", async () => {
    const loadLine = "load http [@json @fetch]\n";
    const before = `${loadLine}print @json(@fetch("${TOKENLIST_URL}") "$.`;
    const script = `${before}")`;
    const position = { line: 2, col: before.length - loadLine.length };
    const items = await evm.getCompletions(script, position);
    const fieldItems = onlyKind(items, "field");
    expect(fieldItems).to.have.lengthOf(7);
    expect(hasLabel(fieldItems, "$.tokens")).to.be.true;
  });

  it('@json(@fetch(url) "$.tokens<cursor>") should suggest array indices', async () => {
    const before = `${LOAD_PREFIX}print @http:json(@http:fetch("${TOKENLIST_URL}") "$.tokens`;
    const after = '")';
    const script = before + after;
    const position = { line: 2, col: before.length - LOAD_PREFIX.length };
    const items = await evm.getCompletions(script, position);
    const fieldItems = onlyKind(items, "field");
    expect(fieldItems).to.have.lengthOf(3);
    expect(hasLabel(fieldItems, "$.tokens[0]")).to.be.true;
    expect(hasLabel(fieldItems, "$.tokens[2]")).to.be.true;
    expect(hasLabel(fieldItems, "$.tokens[*]")).to.be.true;
    expect(hasInsertText(fieldItems, "$.tokens[0]")).to.be.true;
    expect(hasInsertText(fieldItems, "$.tokens[*]")).to.be.true;
  });

  it('@json(@fetch(url) "$.tokens[<cursor>") should also suggest array indices', async () => {
    const before = `${LOAD_PREFIX}print @http:json(@http:fetch("${TOKENLIST_URL}") "$.tokens[`;
    const after = '")';
    const script = before + after;
    const position = { line: 2, col: before.length - LOAD_PREFIX.length };
    const items = await evm.getCompletions(script, position);
    const fieldItems = onlyKind(items, "field");
    expect(fieldItems).to.have.lengthOf(3);
    expect(hasLabel(fieldItems, "$.tokens[0]")).to.be.true;
    expect(hasLabel(fieldItems, "$.tokens[*]")).to.be.true;
    expect(hasInsertText(fieldItems, "0]")).to.be.true;
    expect(hasInsertText(fieldItems, "*]")).to.be.true;
  });

  it('@json(@fetch(url) "$.tokens[0]<cursor>") should suggest token keys with dot prefix', async () => {
    const before = `${LOAD_PREFIX}print @http:json(@http:fetch("${TOKENLIST_URL}") "$.tokens[0]`;
    const after = '")';
    const script = before + after;
    const position = { line: 2, col: before.length - LOAD_PREFIX.length };
    const items = await evm.getCompletions(script, position);
    const fieldItems = onlyKind(items, "field");
    expect(fieldItems).to.have.lengthOf(6);
    expect(hasLabel(fieldItems, "$.tokens[0].name")).to.be.true;
    expect(hasLabel(fieldItems, "$.tokens[0].address")).to.be.true;
    expect(hasLabel(fieldItems, "$.tokens[0].symbol")).to.be.true;
    expect(hasInsertText(fieldItems, ".name")).to.be.true;
    expect(hasInsertText(fieldItems, ".address")).to.be.true;
  });

  it('@json(@fetch(url) "$.tokens[*].<cursor>") should suggest token keys', async () => {
    const before = `${LOAD_PREFIX}print @http:json(@http:fetch("${TOKENLIST_URL}") "$.tokens[*].`;
    const after = '")';
    const script = before + after;
    const position = { line: 2, col: before.length - LOAD_PREFIX.length };
    const items = await evm.getCompletions(script, position);
    const fieldItems = onlyKind(items, "field");
    expect(fieldItems).to.have.lengthOf(6);
    expect(hasLabel(fieldItems, "$.tokens[*].name")).to.be.true;
    expect(hasLabel(fieldItems, "$.tokens[*].address")).to.be.true;
    expect(hasInsertText(fieldItems, ".name")).to.be.true;
    expect(hasInsertText(fieldItems, ".address")).to.be.true;
  });

  it('mid-string cursor "$.tokens[0].<cursor>name" should suggest based on path up to cursor', async () => {
    const before = `${LOAD_PREFIX}print @http:json(@http:fetch("${TOKENLIST_URL}") "$.tokens[0].`;
    const after = 'name")';
    const script = before + after;
    const position = { line: 2, col: before.length - LOAD_PREFIX.length };
    const items = await evm.getCompletions(script, position);
    const fieldItems = onlyKind(items, "field");
    expect(fieldItems).to.have.lengthOf(6);
    expect(hasLabel(fieldItems, "$.tokens[0].name")).to.be.true;
    expect(hasLabel(fieldItems, "$.tokens[0].address")).to.be.true;
  });
});
