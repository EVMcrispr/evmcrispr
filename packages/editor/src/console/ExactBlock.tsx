import { CheckIcon, Square2StackIcon } from "@heroicons/react/24/outline";
import { useEffect, useState } from "react";

/** A text to be read or copied to the letter: the characters it is, whole,
 *  with a button that copies them. */
export function ExactBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const Icon = copied ? CheckIcon : Square2StackIcon;
  const name = copied ? "Copied" : "Copy";
  return (
    <div className="relative w-full min-w-0 border-2 border-edge bg-surface-1">
      <pre className="m-0 max-h-80 overflow-auto bg-transparent py-2 pr-10 pl-2.5 font-mono text-caption whitespace-pre-wrap wrap-anywhere text-fg">
        {text}
      </pre>
      <button
        type="button"
        aria-label={name}
        title={name}
        onClick={() => {
          void navigator.clipboard
            ?.writeText(text)
            .then(() => setCopied(true))
            .catch(() => {});
        }}
        className="absolute top-1 right-1 inline-flex size-7 cursor-pointer items-center justify-center rounded-(--radius) border-0 bg-surface-1 p-0 text-fg-muted outline-hidden hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring touch:size-11"
      >
        <Icon
          aria-hidden="true"
          strokeWidth={2}
          className={`size-4 ${copied ? "text-success" : ""}`}
        />
      </button>
    </div>
  );
}
