import { displayAddress } from "@evmcrispr/sdk/host";
import type { ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { CopyHex, HexChip } from "../ui/HexChip";
import { shortenHex, splitHex } from "../ui/hex";

/** The address a link may lead to: `https:` and nothing else. */
export function httpsUrl(href: unknown): URL | null {
  if (typeof href !== "string") return null;
  try {
    const url = new URL(href);
    return url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  data?: { hName: string; hProperties: Record<string, string> };
}

/** Turns the addresses and hashes of the text, and of a code span that is
 *  nothing else, into chips. Inside a link they stay: the link shows them. */
function remarkHex() {
  const chip = (value: string): MarkdownNode => ({
    type: "hexChip",
    data: { hName: "hex-chip", hProperties: { value } },
  });
  const walk = (node: MarkdownNode) => {
    if (node.type === "link" || !node.children) return;
    node.children = node.children.flatMap((child) => {
      if (child.type !== "text" && child.type !== "inlineCode") {
        walk(child);
        return [child];
      }
      const parts = splitHex(child.value ?? "");
      if (child.type === "inlineCode")
        return parts.length === 1 && parts[0].hex
          ? [chip(parts[0].text)]
          : [child];
      return parts.map((part) =>
        part.hex ? chip(part.text) : { type: "text", value: part.text },
      );
    });
  };
  return walk;
}

/** The hash or address a link's text is, when it is nothing else. */
function onlyHex(children: ReactNode): string | undefined {
  const [text] = Array.isArray(children) ? children : [children];
  if (typeof text !== "string") return undefined;
  const parts = splitHex(text);
  return parts.length === 1 && parts[0].hex ? text : undefined;
}

/**
 * A line of console output. It is text a script chose to print, so by
 * default it is shown as the characters it is. `markdown` is for the
 * output of a run made by this page, and even then the text is the
 * script's: it never makes the page fetch anything or lead somewhere
 * unseen.
 *  - No image: an image is a request to an address the script chose, made
 *    by merely printing a line. Its alt text is shown instead.
 *  - A link only to an `https:` address, opened in a new tab, with the
 *    address shown beside its text. Any other link is its text.
 *  - No raw HTML (the renderer does not parse it).
 */
export function ConsoleMarkdown({
  children,
  markdown = false,
  chips = false,
}: {
  children: string;
  markdown?: boolean;
  /** Show addresses and hashes as chips (a status box), not as they were
   *  written (what a script prints). Only with `markdown`. */
  chips?: boolean;
}) {
  if (!markdown)
    return (
      <span className="whitespace-pre-wrap wrap-break-word">{children}</span>
    );
  return (
    <ReactMarkdown
      remarkPlugins={chips ? [remarkGfm, remarkHex] : [remarkGfm]}
      skipHtml
      components={
        {
          "hex-chip": HexChip,
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href, children }) => {
            const url = httpsUrl(href);
            if (!url) return <span>{children}</span>;
            const hex = chips ? onlyHex(children) : undefined;
            return (
              <>
                <a
                  href={url.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-evm-green-300 underline"
                >
                  {hex ? (
                    <span title={displayAddress(hex)}>{shortenHex(hex)}</span>
                  ) : (
                    children
                  )}
                </a>
                {hex && <CopyHex value={hex} />}
                <span className="break-all text-sm opacity-70">
                  {" "}
                  ({url.href})
                </span>
              </>
            );
          },
        } as Components
      }
    >
      {children}
    </ReactMarkdown>
  );
}
