import type { Entry } from "@evmcrispr/sdk/host";
import { useCallback, useMemo, useState } from "react";
import { consoleItems, emptyConsole, reduceConsole } from "../console/entries";

/** The console of the last run: feed it what the run reports. */
export function useExecutionLogs() {
  const [state, setState] = useState(emptyConsole);
  /** What the run is busy with; null when it says nothing. Not kept. */
  const [busy, setBusy] = useState<Entry | null>(null);

  /** `onEntry` listener. */
  const entryListener = useCallback((entry: Entry) => {
    if (entry.permanent)
      setState((s) => reduceConsole(s, { kind: "entry", entry }));
    else setBusy(entry.state === "active" ? entry : null);
  }, []);

  /** `onOutput` listener. */
  const outputListener = useCallback(
    (text: string) =>
      setState((s) => reduceConsole(s, { kind: "output", text })),
    [],
  );

  const clearLogs = useCallback(() => {
    setState(emptyConsole);
    setBusy(null);
  }, []);

  const items = useMemo(() => consoleItems(state), [state]);

  return { items, busy, entryListener, outputListener, clearLogs };
}
