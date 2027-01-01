import { describe, expect, it } from "bun:test";
import type { Step } from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import { renderToStaticMarkup } from "react-dom/server";
import { EntryCard } from "../../src/console/EntryCard";

const html = (state: Entry["state"], steps: Step[]) =>
  renderToStaticMarkup(
    <EntryCard
      entry={{
        id: "b",
        state,
        title: "Assertions",
        detail: "d",
        severity: "info",
        permanent: true,
        listed: true,
        steps,
      }}
      markdown
    />,
  );
const passed = (length: number): Step[] =>
  Array.from({ length }, (_, i) => ({ state: "done", title: `$a == ${i}` }));

describe("a box of labelled steps", () => {
  it("lists them as they were written, code of the script as code", () => {
    const title = "[x](y) **b** >= 1";
    const code = html("done", [{ state: "done", title, code: true }]);
    expect(code).toContain("<code");
    expect(code).toContain("[x](y) **b** &gt;= 1");
    const words = html("done", [{ state: "done", title }]);
    expect(words).not.toContain("<code");
    expect(words).toContain("[x](y) **b** &gt;= 1");
  });

  it("marks the open one the way the box ended", () => {
    const at = (state: Step["state"]): Step[] => [{ state, title: "$a == 1" }];
    const mark = (out: string) => out.split("<ol")[1];
    expect(mark(html("active", at("active")))).toContain("In progress");
    expect(mark(html("failed", at("failed")))).toContain("Failed");
    expect(mark(html("stopped", at("stopped")))).toContain("Cancelled");
    expect(mark(html("done", at("pending")))).toContain("Not started");
  });

  it("does not claim earlier steps when the entire list fits", () => {
    expect(html("done", passed(8))).not.toContain("earlier");
    expect(html("done", passed(9))).toContain("1 earlier");
  });

  it("folds the earliest that went well, never one that did not", () => {
    const out = html("failed", [
      { state: "failed", title: "the failed one" },
      ...passed(20),
    ]);
    expect(out).toContain("12 earlier");
    expect(out).toContain("the failed one");
    expect(out).not.toContain("$a == 11<");
    expect(out).toContain("$a == 12<");
  });

  it("draws a bar unless it is asked for a list", () => {
    const out = renderToStaticMarkup(
      <EntryCard
        entry={{
          id: "b",
          state: "active",
          severity: "info",
          permanent: true,
          title: "T",
          steps: [{ state: "done", title: "approve" }, { state: "active" }],
        }}
        markdown
      />,
    );
    expect(out).not.toContain("<code");
    expect(out).toContain("1 of 2 done");
  });
});

describe("a box that only describes", () => {
  it("does not say how it went", () => {
    const out = renderToStaticMarkup(
      <EntryCard
        entry={{
          id: "b",
          state: "done",
          title: "setFee(uint256)",
          severity: "info",
          permanent: true,
          describes: true,
          fields: [["fee", "300"]],
        }}
        markdown
      />,
    );
    expect(out).not.toContain("Done");
    expect(out).not.toContain("success");
    expect(out).toContain("300");
  });
});
