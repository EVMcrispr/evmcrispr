import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  Console,
  consoleItems,
  emptyConsole,
  parseConsole,
  reduceConsole,
} from "@evmcrispr/editor";
import { render } from "@testing-library/react";

const LINES = [
  "a [link](https://evil.test/a) here",
  "![pixel](https://evil.test/pixel.png?who=you)",
  '<img src="https://evil.test/raw.png" onerror="alert(1)"><b>bold</b>',
  "[click](javascript:alert(1)) and [data](data:text/html,x) and [http](http://plain.test/)",
  "<https://evil.test/auto>",
];
const box = {
  id: "b",
  state: "done" as const,
  title: "Sent",
  detail: "see [tx](https://evil.test/tx) ![i](https://evil.test/i.png)",
  severity: "info" as const,
  permanent: true,
  history: ["![h](https://evil.test/h.png)"],
  links: {
    tx: "https://scan.test/tx/1",
    js: "javascript:alert(1)",
    plain: "http://plain.test/",
  },
  steps: [{ state: "done" as const, href: "javascript:alert(2)" }],
  simulated: false,
};
const made = () => {
  let state = emptyConsole;
  for (const text of LINES)
    state = reduceConsole(state, { kind: "output", text });
  return reduceConsole(state, { kind: "entry", entry: box });
};

// Rendering must not make the page ask anything of anyone.
const realFetch = globalThis.fetch;
let requests = 0;
beforeEach(() => {
  requests = 0;
  globalThis.fetch = (async () => {
    requests++;
    return new Response("");
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const hrefs = (root: HTMLElement) =>
  [...root.querySelectorAll("a")].map((a) => a.getAttribute("href"));

const note = {
  id: "n",
  title: "The bridge will revert",
  state: "done" as const,
  severity: "info" as const,
  permanent: true,
};

test("by default output is the characters it is: no link, no image, no markup", () => {
  const { container } = render(
    <Console
      items={consoleItems(made())}
      errors={["<i>e</i> [x](https://e.test)"]}
    />,
  );
  expect(container.querySelectorAll("a, img, b, i")).toHaveLength(0);
  expect(container.textContent).toContain(
    "![pixel](https://evil.test/pixel.png?who=you)",
  );
  expect(container.textContent).toContain("<b>bold</b>");
  expect(requests).toBe(0);
});

test("a console from an export renders none of it, whatever the caller passes", () => {
  const imported = parseConsole(
    JSON.parse(JSON.stringify(made())),
    "Not followed here",
  );
  const { container } = render(
    <Console items={consoleItems(imported)} errors={[]} markdown />,
  );
  expect(container.querySelectorAll("a, img, b")).toHaveLength(0);
  expect(container.textContent).toContain("[link](https://evil.test/a)");
  expect(requests).toBe(0);
});

test("a run made here, as markdown: never an image or raw HTML, links only to https and with their address in sight", () => {
  const { container } = render(
    <Console items={consoleItems(made())} errors={[]} markdown />,
  );
  expect(container.querySelectorAll("img")).toHaveLength(0);
  expect(container.querySelector("[onerror]")).toBeNull();
  expect(container.querySelectorAll("b")).toHaveLength(0);
  const links = hrefs(container);
  expect(links.sort()).toEqual(
    [
      "https://evil.test/a",
      "https://evil.test/auto",
      "https://evil.test/tx",
      "https://scan.test/tx/1",
    ].sort(),
  );
  for (const a of container.querySelectorAll("a")) {
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
  }
  // Where each goes is on screen, not only behind its text.
  expect(container.textContent).toContain("(https://evil.test/a)");
  expect(container.textContent).toContain("scan.test");
  // What is not a link is still there as text.
  expect(container.textContent).toContain("click");
  expect(container.textContent).toContain("pixel");
  expect(requests).toBe(0);
});

test("what a line is busy with is the last row, as the characters it is", () => {
  const { container, rerender } = render(
    <Console
      items={consoleItems(made())}
      errors={[]}
      markdown
      busy={{
        ...note,
        state: "active",
        permanent: false,
        title: "Fetching [x](https://evil.test/a)",
        amount: { done: 3_200_000, total: 12_000_000, unit: "bytes" },
      }}
    />,
  );
  const row = container.querySelector("[data-progress]")!;
  expect(row.querySelectorAll("a")).toHaveLength(0);
  expect(row.textContent).toBe(
    "Fetching [x](https://evil.test/a)3.2 / 12.0 MB",
  );
  expect(
    row.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"),
  ).toBe("27");
  rerender(<Console items={consoleItems(made())} errors={[]} markdown />);
  expect(container.querySelector("[data-progress]")).toBeNull();
});
const drawn = (over: object) =>
  render(
    <Console
      items={[{ kind: "entry", entry: { ...note, ...over } }]}
      errors={[]}
      markdown
    />,
  ).container;

test("an entry with nothing but its text is a line, in the tone of its severity", () => {
  expect(drawn({}).querySelector('[data-line-status="info"]')).not.toBeNull();
  expect(
    drawn({ severity: "warning" })
      .querySelector('[data-line-status="warning"]')
      ?.querySelector("svg")
      ?.getAttribute("aria-label"),
  ).toBe("Warning");
  expect(
    drawn({ state: "failed", severity: "error" }).querySelector(
      '[data-line-status="error"]',
    ),
  ).not.toBeNull();
});

test("a box that ended well with a warning says both", () => {
  const card = drawn({ detail: "Proposed", severity: "warning" }).querySelector(
    '[data-entry-state="done"]',
  )!;
  expect(card.className).toContain("border-success");
  expect(card.querySelector("svg")?.getAttribute("aria-label")).toBe(
    "Done, with a warning",
  );
});

test("an exact text is the characters it is, whole, and can be copied", () => {
  const exact = `<b>a</b> [x](https://e.test)\n  ${"9".repeat(400)} \`c\``;
  const root = drawn({ exact });
  expect(root.querySelector("pre")?.textContent).toBe(exact);
  expect(root.querySelectorAll("pre a, pre b, pre code")).toHaveLength(0);
  expect(root.querySelector('button[aria-label="Copy"]')).not.toBeNull();
});

test("an address in a note is a chip; in what the script printed it is text", () => {
  const address = "0x59c2b4f0a6d1e83c7f95a0b2d4e6f8091a2b7ba9";
  const copy = 'button[aria-label^="Copy address"]';
  expect(drawn({ title: `At ${address}` }).querySelector(copy)).not.toBeNull();
  const { container } = render(
    <Console
      items={[{ kind: "output", text: address }]}
      errors={[]}
      markdown
    />,
  );
  expect(container.querySelector(copy)).toBeNull();
  expect(container.textContent).toContain(address);
});
