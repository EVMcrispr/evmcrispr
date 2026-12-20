import { memo } from "react";
import { Line, LineText } from "./EntryLine";
import { ExactBlock } from "./ExactBlock";

type JsonValue = null | boolean | number | string | Group;
type Group = { [name: string]: JsonValue } | JsonValue[];

// Keep the exact printed text for copying. Only build a tree if parsing it
// preserves every value (including large integers and duplicate keys).
function parseReport(text: string): Group | null {
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const indent = text.startsWith('{\n  "') ? 2 : undefined;
    return JSON.stringify(data, null, indent) === text ? data : null;
  } catch {
    // A long report may have been clipped by the console's line limit.
    return null;
  }
}

function Fields({ data, depth = 0 }: { data: Group; depth?: number }) {
  const array = Array.isArray(data);
  const fields = Object.entries(data);
  if (depth >= 8 || fields.length > 100)
    return <span className="wrap-anywhere">{JSON.stringify(data)}</span>;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {fields.map(([name, value]) => {
        const label = (
          <span className="font-medium text-fg-muted wrap-anywhere">
            {array ? `[${name}]` : name || '""'}
          </span>
        );
        if (value !== null && typeof value === "object") {
          const count = Object.keys(value).length;
          if (count)
            return (
              <details key={name}>
                <summary className="cursor-pointer rounded-(--radius) hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring">
                  {label}{" "}
                  <span className="text-fg-faint">
                    {Array.isArray(value) ? `[${count}]` : `{${count}}`}
                  </span>
                </summary>
                <div className="mt-1 ml-1 border-l border-edge pl-3">
                  <Fields data={value} depth={depth + 1} />
                </div>
              </details>
            );
        }
        return (
          <div className="flex flex-wrap gap-x-3" key={name}>
            {label}
            <span className="min-w-0 whitespace-pre-wrap wrap-anywhere text-fg">
              {JSON.stringify(value)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Contract values are always literal, including incomplete reports. */
export const PrintedReport = memo(function PrintedReport({
  text,
}: {
  text: string;
}) {
  const data = parseReport(text);
  return (
    <Line>
      {!data || !Object.keys(data).length ? (
        <LineText markdown={false}>{text}</LineText>
      ) : (
        <div className="flex min-w-0 flex-col gap-2 font-mono text-caption">
          <Fields data={data} />
          <details className="border-t border-edge pt-1.5">
            <summary className="cursor-pointer text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-ring">
              Raw JSON
            </summary>
            <ExactBlock text={text} />
          </details>
        </div>
      )}
    </Line>
  );
});
