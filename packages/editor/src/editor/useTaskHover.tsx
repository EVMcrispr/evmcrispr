import type { editor } from "monaco-editor";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { type ShownRun, TaskHover, tasksAt } from "../console/TaskHover";

/** As long as Monaco waits before its own hover. */
const OPEN_AFTER_MS = 300;
/** Time to go from the word to the card. */
const CLOSE_AFTER_MS = 400;

function floating(): HTMLElement {
  const node = document.createElement("div");
  node.style.position = "absolute";
  node.style.zIndex = "50";
  return node;
}

interface Pointed {
  script: string;
  line: number;
  /** 0-based, where the word starts. */
  col: number;
  selected?: string;
}

/**
 * Under a command or a variable, the box of its task in the run that is
 * shown: the same entry as the console's, so it goes on while it is open. It
 * runs, reads and watches nothing. Its documentation is Monaco's own hover,
 * which goes under the line.
 */
export function useTaskHover(
  instance: editor.IStandaloneCodeEditor | null,
  run: ShownRun | undefined,
): ReactNode {
  const [pointed, setPointed] = useState<Pointed | null>(null);
  const runRef = useRef(run);
  runRef.current = run;
  const node = useMemo(
    () => (typeof document === "undefined" ? null : floating()),
    [],
  );

  useEffect(() => {
    if (!instance || !node) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let word = "";
    const close = () => {
      clearTimeout(timer);
      word = "";
      setPointed(null);
    };
    const closeSoon = () => {
      clearTimeout(timer);
      word = "";
      timer = setTimeout(() => {
        // To the editor the pointer also leaves it when it goes on the card.
        if (!node.matches(":hover")) setPointed(null);
      }, CLOSE_AFTER_MS);
    };
    const stay = () => clearTimeout(timer);
    node.addEventListener("mouseenter", stay);
    node.addEventListener("mouseleave", closeSoon);
    const listeners = [
      instance.onMouseMove(({ target, event }) => {
        if (node.contains(event.target as Node | null)) return stay();
        const model = instance.getModel();
        const at = target.position;
        const text = at && model?.getWordAtPosition(at);
        if (!text) {
          if (word) closeSoon();
          return;
        }
        const key = `${at.lineNumber}:${text.startColumn}`;
        if (key === word) return;
        clearTimeout(timer);
        word = key;
        timer = setTimeout(() => {
          if (model?.isDisposed() || instance.getModel() !== model) return;
          const script = model?.getValue() ?? "";
          const position = { line: at.lineNumber, col: at.column - 1 };
          // It stays on the last one there is now while others start.
          const selected = tasksAt(runRef.current, script, position).at(-1)?.id;
          setPointed(selected ? { script, ...position, selected } : null);
        }, OPEN_AFTER_MS);
      }),
      instance.onMouseLeave(closeSoon),
      instance.onDidChangeModelContent(close),
      instance.onDidChangeModel(close),
      instance.onDidScrollChange(close),
    ];
    return () => {
      close();
      for (const listener of listeners) listener.dispose();
      node.removeEventListener("mouseenter", stay);
      node.removeEventListener("mouseleave", closeSoon);
    };
  }, [instance, node]);

  const entries = pointed ? tasksAt(run, pointed.script, pointed) : [];
  const shown = entries.length > 0;
  // Placed here and not by Monaco, which looks for room in the window: the
  // editor clips what leaves it.
  useLayoutEffect(() => {
    if (!instance || !node || !pointed || !shown) return;
    const widget: editor.IOverlayWidget = {
      getId: () => "evmcrispr.taskHover",
      getDomNode: () => node,
      getPosition: () => null,
    };
    instance.addOverlayWidget(widget);
    const place = () => {
      const at = instance.getScrolledVisiblePosition({
        lineNumber: pointed.line,
        column: pointed.col + 1,
      });
      if (!at) return;
      const right = instance.getLayoutInfo().width - node.offsetWidth - 16;
      const above = at.top - node.offsetHeight;
      // Below is where the documentation is: there it goes to the right.
      const top = above >= 0 ? above : at.top + at.height;
      const left = above >= 0 ? Math.min(at.left, right) : right;
      node.style.top = `${top}px`;
      node.style.left = `${Math.max(0, left)}px`;
    };
    place();
    // Another box, or more said in this one, is another size.
    const sized = new ResizeObserver(place);
    sized.observe(node);
    return () => {
      sized.disconnect();
      instance.removeOverlayWidget(widget);
    };
  }, [instance, node, pointed, shown]);

  if (!node || !pointed || !run || !shown) return null;
  return createPortal(
    <TaskHover
      run={run}
      entries={entries}
      selected={pointed.selected}
      onSelect={(selected) => setPointed({ ...pointed, selected })}
    />,
    node,
  );
}
