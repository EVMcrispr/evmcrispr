import { displayAddress } from "@evmcrispr/sdk/host";
import { CheckIcon, Square2StackIcon } from "@heroicons/react/24/outline";
import makeBlockie from "ethereum-blockies-base64";
import { useEffect, useState } from "react";
import { isAddressHex, shortenHex, splitHex } from "./hex";

/** Copies `value`, and says so for a moment. */
export function CopyHex({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const name = copied
    ? "Copied"
    : `Copy ${isAddressHex(value) ? "address" : "hash"} ${shortenHex(value)}`;
  const Icon = copied ? CheckIcon : Square2StackIcon;
  return (
    <button
      type="button"
      aria-label={name}
      title={name}
      onClick={() => {
        void navigator.clipboard
          ?.writeText(displayAddress(value))
          .then(() => setCopied(true))
          .catch(() => {});
      }}
      // On touch the area to press is larger than what is drawn.
      className="relative inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-(--radius) border-0 bg-transparent p-0 text-fg-muted outline-hidden hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring touch:after:absolute touch:after:-inset-3 touch:after:content-['']"
    >
      <Icon
        aria-hidden="true"
        strokeWidth={2}
        className={`size-3.5 ${copied ? "text-success" : ""}`}
      />
    </button>
  );
}

/** An address or a hash: its short form, the whole of it in the tooltip,
 *  and a button that copies the whole. An address has its identicon. */
export function HexChip({ value }: { value: string }) {
  return (
    <span
      title={displayAddress(value)}
      className="not-prose inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-(--radius) bg-surface-active px-1 align-top font-mono text-caption font-medium text-fg"
    >
      {isAddressHex(value) && (
        <img
          src={makeBlockie(value.toLowerCase())}
          alt=""
          className="m-0 size-3.5 shrink-0"
        />
      )}
      {shortenHex(value)}
      <CopyHex value={value} />
    </span>
  );
}

/** Plain text whose addresses and hashes are chips. */
export function HexText({ children }: { children: string }) {
  return splitHex(children).map((part, i) =>
    part.hex ? <HexChip key={i} value={part.text} /> : part.text,
  );
}
