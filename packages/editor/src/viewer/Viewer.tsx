import type { HoverRef } from "@evmcrispr/core";
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";
import type { ShownRun } from "../console/TaskHover";
import { useScriptAnalysis } from "../hooks/useScriptAnalysis";
import { useShiki } from "../hooks/useShiki";
import { evmlBracketColorizationTransformer } from "./bracketColorization";
import { DiagnosticsChip } from "./DiagnosticsChip";
import { HoverPopover } from "./HoverPopover";
import { evmlHeredocTransformer } from "./heredocTransformer";
import { evmlTwoslashTransformer } from "./twoslashTransformer";

const TRANSFORMERS = [
  evmlBracketColorizationTransformer(),
  evmlHeredocTransformer(),
  evmlTwoslashTransformer(),
];

export interface ViewerProps {
  script: string;
  /** Font size (px) of the rendered script. Overrides the stylesheet
   *  default (22px desktop / 18px mobile) when set. */
  fontSize?: number;
  /** 1-based line currently being executed — highlighted + scrolled into view. */
  executingLine?: number | null;
  /** 0-based index of the line shown as the script's title. */
  titleLine?: number | null;
  /** 1-based lines that carry a mark in the margin. */
  changedLines?: readonly number[];
  /** Whether analysing the script (keywords, completions, hovers,
   *  diagnostics, prewarm) may fetch the external modules it names with
   *  `load --from ipfs://…`. A function is asked at each analysis with the
   *  exact text being analysed, and nothing is fetched if it throws.
   *  Default true. */
  remoteModules?: boolean | ((script: string) => boolean);
  /** Called when the user taps/clicks the script body (outside hover
   *  targets and text selections). Hosts typically flip into edit mode. */
  onActivateEdit?: () => void;
  /** Forwarded to the hover popover's "Open in docs" button. Omit to
   *  hide the button. */
  onOpenDocs?: (ref: HoverRef) => void;
  /** The run whose boxes the popovers show. They show none unless it is a
   *  run of this very script. */
  run?: ShownRun;
}

/**
 * Mobile-friendly, Monaco-free read view of a script. Uses Shiki
 * (≈30 KB) for syntax highlighting, mirrors the editor's executing-line
 * indicator, and offers the same hover popovers (addresses, helpers,
 * variables) the editor exposes — without bringing the editor along.
 */
export function Viewer({
  script,
  fontSize,
  executingLine,
  titleLine,
  changedLines,
  remoteModules = true,
  onActivateEdit,
  onOpenDocs,
  run,
}: ViewerProps) {
  const highlighter = useShiki();
  const containerRef = useRef<HTMLDivElement>(null);

  const { diagnostics, getHoverInfo } = useScriptAnalysis(
    script,
    remoteModules,
  );

  // Tapping anywhere on the rendered script (other than a hover token, or
  // while the user is in the middle of a text-selection gesture) notifies
  // the host — the terminal flips into the editor. This makes it cheap to
  // reach for a quick tweak without hunting for a small icon, especially
  // on mobile.
  const handleViewerClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!onActivateEdit) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(".evml-hover-target")) return;

      // Preserve text-selection gestures: if the user just dragged to
      // highlight a slice of the script (to copy / inspect), the
      // resulting click shouldn't yank them into the editor.
      const selection =
        typeof window !== "undefined" ? window.getSelection() : null;
      if (
        selection &&
        !selection.isCollapsed &&
        selection.toString().length > 0
      ) {
        return;
      }

      onActivateEdit();
    },
    [onActivateEdit],
  );

  const html = useMemo(() => {
    if (!highlighter) return null;
    try {
      return highlighter.codeToHtml(script, {
        lang: "evml",
        theme: "evml-dark",
        transformers: TRANSFORMERS,
        // Required by `evmlTwoslashTransformer` to identify hover-target
        // spans by their grammar scope. `scopeName` is significantly
        // lighter than the full explanation payload.
        includeExplanation: "scopeName",
      });
    } catch {
      return null;
    }
  }, [highlighter, script]);

  // Apply / clear the executing-line highlight + autoscroll. Mirrors what
  // the Monaco editor does via `decorationsRef` + `revealLineInCenter`.
  // The `html` dep is intentional — when Shiki re-renders the script, the
  // previous `.line` nodes are gone and we need to re-add the class.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see comment above
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    root
      .querySelectorAll(".executing-line-highlight")
      .forEach((el) => el.classList.remove("executing-line-highlight"));

    if (executingLine == null) return;

    const lineEls = root.querySelectorAll<HTMLElement>("code .line");
    const lineEl = lineEls[executingLine - 1];
    if (!lineEl) return;

    lineEl.classList.add("executing-line-highlight");
    lineEl.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [executingLine, html]);

  // The title line gets the editor's treatment: a heading, its `#` dimmed.
  // Re-applied whenever Shiki re-renders (the old `.line` nodes are gone).
  // biome-ignore lint/correctness/useExhaustiveDependencies: see the executing-line effect
  useEffect(() => {
    const root = containerRef.current;
    if (!root || titleLine == null) return;
    const lineEl = root.querySelectorAll<HTMLElement>("code .line")[titleLine];
    if (!lineEl || lineEl.classList.contains("evml-title-line")) return;
    lineEl.classList.add("evml-title-line");
    const first = document
      .createTreeWalker(lineEl, NodeFilter.SHOW_TEXT)
      .nextNode();
    const hashes = first?.nodeValue
      ? /^\s*#+\s*/.exec(first.nodeValue)?.[0]
      : undefined;
    if (first && hashes) {
      const rest = (first as Text).splitText(hashes.length);
      const dim = document.createElement("span");
      dim.className = "evml-title-hash";
      dim.textContent = hashes;
      rest.parentNode?.replaceChild(dim, first);
    }
  }, [titleLine, html]);

  // The lines the host marks as changed. Re-applied whenever Shiki
  // re-renders (the old `.line` nodes are gone).
  // biome-ignore lint/correctness/useExhaustiveDependencies: see the executing-line effect
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    root
      .querySelectorAll(".evml-changed-line")
      .forEach((el) => el.classList.remove("evml-changed-line"));
    const lineEls = root.querySelectorAll<HTMLElement>("code .line");
    for (const line of changedLines ?? [])
      lineEls[line - 1]?.classList.add("evml-changed-line");
  }, [changedLines, html]);

  return (
    <div className="flex flex-col h-full min-h-0">
      <DiagnosticsChip diagnostics={diagnostics} />

      <div
        ref={containerRef}
        className="flex-1 min-h-0 overflow-auto evml-viewer"
        style={fontSize != null ? { fontSize } : undefined}
        onClick={handleViewerClick}
      >
        {html ? (
          // biome-ignore lint/security/noDangerouslySetInnerHtml: shiki produces trusted HTML from a known grammar / theme
          <div dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <pre className="px-4 py-2 m-0 whitespace-pre-wrap wrap-break-word text-foreground/80">
            {script}
          </pre>
        )}
      </div>

      <HoverPopover
        containerRef={containerRef}
        getHoverInfo={getHoverInfo}
        onOpenDocs={onOpenDocs}
        script={script}
        run={run}
      />
    </div>
  );
}
