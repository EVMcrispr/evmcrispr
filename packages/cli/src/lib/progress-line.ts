import { type Entry, progressAmount } from "@evmcrispr/sdk/host";

/** The part of a terminal stream the line needs. */
export interface LineStream {
  isTTY?: boolean;
  columns?: number;
  write(text: string): unknown;
}

const CLEAR = "\r\u001b[2K";

/** "Fetching the circuit artifacts… 3.2 / 12.0 MB", on one line of
 *  `width`. What a script names (a URL it imports) is in it: no control
 *  character of that reaches the terminal. */
function oneLine({ title, amount: done }: Entry, width: number): string {
  const amount = done && progressAmount(done);
  const end = amount ? `… ${amount}` : "…";
  const room = Math.max(0, width - 1 - end.length);
  return title.replace(/\p{C}+/gu, " ").slice(0, room) + end;
}

/**
 * What the script is busy with, as a last line that is redrawn in place and
 * gone when the work is. Only for a terminal: piped, nothing is written.
 * Everything else the run prints goes through `print`, so that it lands
 * above the line and not on it.
 */
export function progressLine(stream: LineStream): {
  onEntry(entry: Entry): void;
  print(write: () => void): void;
} {
  let shown: Entry | null = null;
  const draw = () => {
    if (shown) stream.write(oneLine(shown, stream.columns || 80));
  };
  const clear = () => {
    if (shown) stream.write(CLEAR);
  };
  return {
    onEntry(entry) {
      if (!stream.isTTY || entry.permanent) return;
      clear();
      shown = entry.state === "active" ? entry : null;
      draw();
    },
    print(write) {
      clear();
      write();
      draw();
    },
  };
}
