import { expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Console } from "../../src/console/Console";

function render(text: string, unverified?: true) {
  return renderToStaticMarkup(
    <Console
      items={[{ kind: "output", text, unverified }]}
      errors={[]}
      markdown
    />,
  );
}

it("makes nested report fields expandable and keeps their contents literal", () => {
  const report = {
    verdict: "pass",
    decodedCalls: [
      { value: "9007199254740993123", data: "[open](https://example.com)" },
    ],
    chain: { ready: false, guard: null },
  };
  for (const indent of [undefined, 2]) {
    const html = render(JSON.stringify(report, null, indent));
    expect(html).toContain("<details");
    expect(html).toContain("decodedCalls");
    expect(html).toContain("9007199254740993123");
    expect(html).toContain("false");
    expect(html).toContain("null");
    expect(html).toContain("Copy");
    expect(html).not.toContain("<a ");
  }
});

it("leaves imported output plain and ordinary Markdown intact", () => {
  expect(render('{"safe":{"threshold":2}}', true)).not.toContain("<details");
  expect(render("**note**")).toContain("<strong>note</strong>");
});

it("never silently rounds values or interprets a truncated report as Markdown", () => {
  const huge = render('{"amount":9007199254740993123}');
  expect(huge).toContain("9007199254740993123");
  expect(huge).not.toContain("9007199254740993000");
  expect(render('{"message":"[click](https://example.com)…')).not.toContain(
    "<a ",
  );
});
