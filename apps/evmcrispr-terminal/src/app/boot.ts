import type { WorkerEvml } from "@evmcrispr/core/worker-client";
import type { NativeAdapter } from "@evmcrispr/module-accounts";
import type { FrameAdapter } from "@evmcrispr/module-frames";
import type { Author } from "@evmcrispr/space";
import { getConnection, getWalletClient } from "@wagmi/core";
import { createStore, type StoreApi } from "zustand/vanilla";
import { createIdbChatStore, type IdbChatStore } from "../assistant/chat-store";
import { frameFactory } from "../config/frames-operator";
import { config as wagmiConfig } from "../config/wagmi";
import { createRunManager, type RunManager } from "../runs/run-manager";
import { createRunWorker } from "../runs/worker";
import { createSpaces, type Spaces } from "../space/spaces";
import { tabTransport } from "../space/tab-transport";
import { type Changes, createChanges } from "../storage/changes";
import { openBroadcastChannel, openSilentChannel } from "../storage/channel";
import { openStorage, type Storage } from "../storage/index";
import { type Locks, localLocks, webLocks } from "../storage/locks";
import { migrate, migrateChats } from "../storage/migrate";

/** Everything the app shares, built once. React reads it from
 *  `<AppProvider>`; the rest receives what it needs as a parameter. */
export interface App {
  storage: Storage;
  locks: Locks;
  changes: Changes;
  spaces: Spaces;
  runs: RunManager;
  /** The person at this browser, as the author of what they record. */
  me(): Author;
  /** The assistant's chats: this browser's, not a space's. */
  chats: IdbChatStore;
  /** The worker the assistant simulates in. Its simulations are its
   *  working, not runs: they share one worker, spawned when first used. */
  assistantEvml(): WorkerEvml;
  /** A newer version of the app took the database: this tab must reload. */
  outdated: StoreApi<boolean>;
}

function me(): Author {
  const { address } = getConnection(wagmiConfig);
  return address ? { kind: "user", address } : { kind: "user" };
}

function nativeAdapter(
  adapter: FrameAdapter | NativeAdapter,
): adapter is NativeAdapter {
  return "format" in adapter.config && adapter.config.format === "native-local";
}

export async function boot(): Promise<App> {
  const outdated = createStore(() => false);
  const storage = await openStorage(() => outdated.setState(true, true));
  // Without BroadcastChannel or Web Locks the browser has one tab as far
  // as the app can tell: it talks to nobody and holds every lock.
  const open =
    typeof BroadcastChannel === "function"
      ? openBroadcastChannel
      : openSilentChannel;
  const locks = navigator.locks ? webLocks(navigator.locks) : localLocks();
  const changes = createChanges(open);
  const spaces = createSpaces({
    storage,
    transport: tabTransport(open),
    changes,
    locks,
    now: Date.now,
    me,
  });
  await migrate({
    spaces,
    records: storage.records,
    locks,
    local: localStorage,
    persistent: storage.persistent,
  });
  await migrateChats({
    records: storage.records,
    locks,
    local: localStorage,
    persistent: storage.persistent,
  });
  await spaces.ready;
  const chats = createIdbChatStore({ records: storage.records, changes });
  await chats.ready;
  if (storage.persistent && navigator.storage?.persist)
    askToPersist(spaces, () => navigator.storage.persist());
  const factory = frameFactory;
  const runs = createRunManager({
    spaces,
    locks,
    records: storage.records,
    changes,
    now: Date.now,
    me,
    createWorker: createRunWorker,
    frames:
      factory &&
      (async (notify) => {
        try {
          const adapter = await factory();
          if (nativeAdapter(adapter)) {
            const { createNativeHost } = await import(
              "@evmcrispr/module-accounts"
            );
            return createNativeHost(adapter, notify);
          }
          const { createFrameHost } = await import("@evmcrispr/module-frames");
          return createFrameHost(adapter, notify);
        } catch {
          throw Error("Unable to configure local Frames");
        }
      }),
    recoverFrame:
      factory &&
      (async (context) => {
        const adapter = await factory();
        if ("sessionId" in context) {
          if (!nativeAdapter(adapter))
            throw Error("Native session unavailable");
          const { recoverNative } = await import("@evmcrispr/module-accounts");
          return recoverNative(adapter, context);
        }
        if (nativeAdapter(adapter)) throw Error("Wrong session");
        const { recoverFrame } = await import("@evmcrispr/module-frames");
        return recoverFrame(adapter, context);
      }),
    wallet: async () => {
      const { address, connector } = getConnection(wagmiConfig);
      return {
        client: address
          ? await getWalletClient(wagmiConfig).catch(() => undefined)
          : undefined,
        address,
        safe: connector?.id === "safe" ? connector : undefined,
      };
    },
  });
  let assistant: WorkerEvml | undefined;
  const assistantEvml = () => {
    assistant ??= createRunWorker();
    return assistant;
  };
  return {
    storage,
    locks,
    changes,
    spaces,
    runs,
    me,
    chats,
    assistantEvml,
    outdated,
  };
}

/** Asks the browser not to evict storage, once per page, when a space has
 *  been written to after it was made. Not at the first load: Firefox asks
 *  the person, and a question before they have typed anything is noise. */
export function askToPersist(
  spaces: Spaces,
  persist: () => Promise<boolean>,
): void {
  const stop = spaces.index.subscribe((list) => {
    if (!list.some((meta) => meta.updatedAt > meta.createdAt)) return;
    stop();
    void persist().catch(() => false);
  });
}
