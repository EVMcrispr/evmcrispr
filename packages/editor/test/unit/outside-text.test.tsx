import { describe, expect, it } from "bun:test";
import { outsideText } from "@evmcrispr/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { ConsoleMarkdown } from "../../src/console/ConsoleMarkdown";

const html = (text: string) =>
  renderToStaticMarkup(
    <ConsoleMarkdown markdown chips>
      {`1 of 2, approve 100 ${text}: waiting for wallet…`}
    </ConsoleMarkdown>,
  );

// What `outsideText` lets through is judged by what the console makes of it.
describe("text from outside in a box", () => {
  it("would be a link if it were not cleaned", () => {
    expect(html("https://evil.example")).toContain("<a ");
  });

  for (const text of [
    "https://evil.example",
    "https:://evil.example",
    "https:///evil.example",
    "https:\u200b//evil.example",
    "https:/`/evil.example",
    "https&#58;//evil.example",
    "https&&#58;//evil.example",
    "https:&#47;&#47;evil.example",
    "https:&&sol;&&sol;evil.example",
    "&amp;#58;//evil.example",
    "[x](https://evil.example)",
    "[[x]](https:://evil.example)",
    "<https://evil.example>",
    "www.evil.example",
    "me@evil.example",
    "![x](https://evil.example/a.png)",
    "a\n\n[x]: https://evil.example",
  ])
    it(`makes no link, image or paragraph of ${JSON.stringify(text)}`, () => {
      const out = html(outsideText(text));
      expect(out).not.toMatch(/<a |<img|href=/);
      expect(out.match(/<p>/g)).toHaveLength(1);
    });
});
