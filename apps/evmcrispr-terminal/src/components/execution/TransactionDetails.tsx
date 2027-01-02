import {
  type Action,
  actionDetails,
  type CallDetails,
  clearSigningCopy,
  namesFrom,
} from "@evmcrispr/core";
import { EntryCard } from "@evmcrispr/editor";
import { useEffect, useState } from "react";
import { useUi } from "../../app/ui-store";
import { chains, transports } from "../../config/rpc";

const names = namesFrom(
  (id) => chains.find((chain) => chain.id === id),
  (id) => transports[id],
);

/** What each call of an action does, as a run says it, when that is
 *  switched on. It stands below what is sent, and in place of none of it. */
export function TransactionDetails({ action }: { action: Action }) {
  const on = useUi((state) => state.details);
  const [details, setDetails] = useState<CallDetails[]>([]);
  useEffect(() => {
    let current = true;
    setDetails([]);
    if (on)
      void actionDetails(action, clearSigningCopy, names).then(
        (read) => current && setDetails(read),
        () => {},
      );
    return () => {
      current = false;
    };
  }, [action, on]);
  return details.map((each, index) => (
    <EntryCard
      key={index}
      markdown
      entry={{
        id: String(index),
        ...each,
        state: "done",
        severity: "info",
        permanent: true,
        describes: true,
      }}
    />
  ));
}
