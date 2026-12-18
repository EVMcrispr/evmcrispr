import type { ChatMeta, StoredChat } from "@evmcrispr/ai";
import { storedConsole } from "@evmcrispr/editor";
import {
  emptyTimeline,
  type Markers,
  mergeTimeline,
  type SpaceMeta,
  type TimelinePatch,
  type TimelineRecords,
  type TimelineState,
  toPatch,
} from "@evmcrispr/space";
import { ofSpace, request, transact } from "./db";

/** One assistant chat as stored: its listing and its content together.
 *  Private to this browser: never synced, never exported. `meta.scopeId`
 *  is a label, the space the chat started in. */
export interface ChatRecord {
  id: string;
  meta: ChatMeta;
  chat: StoredChat;
  permissions?: ChatPermissions;
}

/** What a chat has taken in, and what the user allowed it. Kept with the
 *  chat, where no tool reaches: see `assistant/permit.ts`. */
export interface ChatPermissions {
  /** Spaces whose content the chat has read. */
  read: string[];
  /** It has used a tool that reaches outside the browser. */
  web: boolean;
  /** The user's answer to mixing the two; absent while never asked. */
  webWithSpaces?: boolean;
  /** Spaces, other than the one on screen, the user let it edit. */
  edit: string[];
}

/** A timeline as it is read: a run saved with a console of an older shape
 *  has an empty one. Also what another tab sends, which may still run an
 *  older version of the app. */
export const readable = <T extends TimelinePatch>(timeline: T): T => ({
  ...timeline,
  ...(timeline.runs && {
    runs: timeline.runs.map((run) => ({
      ...run,
      console: storedConsole(run.console),
    })),
  }),
});

/** The records side of storage: everything except the Yjs documents. */
export interface Records {
  listSpaces(): Promise<SpaceMeta[]>;
  getSpace(id: string): Promise<SpaceMeta | undefined>;
  putSpace(meta: SpaceMeta): Promise<void>;
  /** Lists a space only if none has its id: false, and nothing written,
   *  when one does. One step, so two tabs cannot both make it. */
  addSpace(meta: SpaceMeta): Promise<boolean>;
  /** Changes fields of one space's record; no-op when it does not exist. */
  patchSpace(id: string, patch: Partial<SpaceMeta>): Promise<void>;
  /** Removes the space's index record, timeline and markers. */
  deleteSpace(id: string): Promise<void>;
  loadTimeline(spaceId: string): Promise<TimelineRecords>;
  /** Merges with the stored timeline by `mergeTimeline`'s rules, atomically. */
  mergeTimeline(spaceId: string, patch: TimelinePatch): Promise<void>;
  getMarkers(spaceId: string): Promise<Markers>;
  patchMarkers(spaceId: string, patch: Partial<Markers>): Promise<Markers>;
  listChats(): Promise<ChatRecord[]>;
  getChat(id: string): Promise<ChatRecord | undefined>;
  putChat(record: ChatRecord): Promise<void>;
  deleteChat(id: string): Promise<void>;
  getPref<T>(name: string): Promise<T | undefined>;
  setPref(name: string, value: unknown): Promise<void>;
}

/** The timeline's stores. Each is named after its field of a patch. */
const TIMELINE = ["entries", "runs", "removals"] as const;

type Stored<T> = T & { spaceId: string };

const strip = <T>({ spaceId: _, ...record }: Stored<T>) => record as T;

export function idbRecords(db: IDBDatabase): Records {
  const one = <T>(store: string, key: IDBValidKey) =>
    transact(db, [store], "readonly", (tx) =>
      request<T | undefined>(tx.objectStore(store).get(key)),
    );

  return {
    listSpaces: () =>
      transact(db, ["spaces"], "readonly", (tx) =>
        request<SpaceMeta[]>(tx.objectStore("spaces").getAll()),
      ),
    getSpace: (id) => one<SpaceMeta>("spaces", id),
    putSpace: (meta) =>
      transact(db, ["spaces"], "readwrite", (tx) => {
        tx.objectStore("spaces").put(meta);
      }),
    addSpace: (meta) =>
      transact(db, ["spaces"], "readwrite", async (tx) => {
        const store = tx.objectStore("spaces");
        if (await request<SpaceMeta | undefined>(store.get(meta.id)))
          return false;
        store.put(meta);
        return true;
      }),
    patchSpace: (id, patch) =>
      transact(db, ["spaces"], "readwrite", async (tx) => {
        const store = tx.objectStore("spaces");
        const current = await request<SpaceMeta | undefined>(store.get(id));
        if (current) store.put({ ...current, ...patch, id });
      }),
    deleteSpace: (id) =>
      transact(db, ["spaces", "markers", ...TIMELINE], "readwrite", (tx) => {
        tx.objectStore("spaces").delete(id);
        tx.objectStore("markers").delete(id);
        for (const store of TIMELINE) tx.objectStore(store).delete(ofSpace(id));
      }),
    loadTimeline: (spaceId) =>
      transact(db, [...TIMELINE], "readonly", async (tx) => {
        const [entries, runs, removals] = await Promise.all(
          TIMELINE.map(async (store) =>
            (
              await request<Stored<unknown>[]>(
                tx.objectStore(store).getAll(ofSpace(spaceId)),
              )
            ).map(strip),
          ),
        );
        return readable({ entries, runs, removals } as TimelineRecords);
      }),
    mergeTimeline: (spaceId, patch) =>
      transact(db, [...TIMELINE], "readwrite", async (tx) => {
        const ids = new Set([
          ...(patch.entries ?? []).map((e) => e.id),
          ...(patch.runs ?? []).map((r) => r.id),
          ...(patch.removals ?? []).map((r) => r.entryId),
          ...(patch.forget ?? []),
        ]);
        // Only the records the patch touches are read; the rules are the
        // package's, so storage and memory can never disagree.
        const [entries, runs, removals] = await Promise.all(
          TIMELINE.map(async (store) =>
            (
              await Promise.all(
                [...ids].map((id) =>
                  request<Stored<unknown> | undefined>(
                    tx.objectStore(store).get([spaceId, id]),
                  ),
                ),
              )
            )
              .filter((row) => row !== undefined)
              .map(strip),
          ),
        );
        const stored = { entries, runs, removals } as TimelineRecords;
        const { changed } = mergeTimeline(
          mergeTimeline(emptyTimeline, stored).state,
          patch,
        );
        for (const id of changed.forget) {
          tx.objectStore("entries").delete([spaceId, id]);
          tx.objectStore("runs").delete([spaceId, id]);
        }
        for (const removal of changed.removals) {
          tx.objectStore("removals").put({ spaceId, ...removal });
          tx.objectStore("entries").delete([spaceId, removal.entryId]);
          tx.objectStore("runs").delete([spaceId, removal.entryId]);
        }
        for (const entry of changed.entries)
          tx.objectStore("entries").put({ spaceId, ...entry });
        for (const run of changed.runs)
          tx.objectStore("runs").put({ spaceId, ...run });
      }),
    getMarkers: async (spaceId) =>
      strip((await one<Stored<Markers>>("markers", spaceId)) ?? { spaceId }),
    patchMarkers: (spaceId, patch) =>
      transact(db, ["markers"], "readwrite", async (tx) => {
        const store = tx.objectStore("markers");
        const next: Stored<Markers> = {
          ...(await request<Stored<Markers> | undefined>(store.get(spaceId))),
          ...patch,
          spaceId,
        };
        store.put(next);
        return strip(next);
      }),
    listChats: () =>
      transact(db, ["chats"], "readonly", (tx) =>
        request<ChatRecord[]>(tx.objectStore("chats").getAll()),
      ),
    getChat: (id) => one<ChatRecord>("chats", id),
    putChat: (record) =>
      transact(db, ["chats"], "readwrite", (tx) => {
        tx.objectStore("chats").put(record);
      }),
    deleteChat: (id) =>
      transact(db, ["chats"], "readwrite", (tx) => {
        tx.objectStore("chats").delete(id);
      }),
    getPref: async <T>(name: string) =>
      (await one<{ value: T }>("prefs", name))?.value,
    setPref: (name, value) =>
      transact(db, ["prefs"], "readwrite", (tx) => {
        tx.objectStore("prefs").put({ name, value });
      }),
  };
}

/** The same contract with nothing saved: the fallback when the browser
 *  refuses storage, and what unit tests run against. */
export function memoryRecords(): Records {
  const spaces = new Map<string, SpaceMeta>();
  const timelines = new Map<string, TimelineState>();
  const markers = new Map<string, Markers>();
  const prefs = new Map<string, unknown>();
  const chats = new Map<string, ChatRecord>();
  return {
    listChats: async () => structuredClone([...chats.values()]),
    getChat: async (id) => structuredClone(chats.get(id)),
    putChat: async (record) =>
      void chats.set(record.id, structuredClone(record)),
    deleteChat: async (id) => void chats.delete(id),
    listSpaces: async () => [...spaces.values()],
    getSpace: async (id) => spaces.get(id),
    putSpace: async (meta) => void spaces.set(meta.id, meta),
    addSpace: async (meta) => {
      if (spaces.has(meta.id)) return false;
      spaces.set(meta.id, meta);
      return true;
    },
    patchSpace: async (id, patch) => {
      const current = spaces.get(id);
      if (current) spaces.set(id, { ...current, ...patch, id });
    },
    deleteSpace: async (id) => {
      spaces.delete(id);
      timelines.delete(id);
      markers.delete(id);
    },
    loadTimeline: async (spaceId) =>
      readable(
        structuredClone(toPatch(timelines.get(spaceId) ?? emptyTimeline)),
      ),
    mergeTimeline: async (spaceId, patch) => {
      timelines.set(
        spaceId,
        mergeTimeline(
          timelines.get(spaceId) ?? emptyTimeline,
          structuredClone(patch),
        ).state,
      );
    },
    getMarkers: async (spaceId) => ({ ...markers.get(spaceId) }),
    patchMarkers: async (spaceId, patch) => {
      const next = { ...markers.get(spaceId), ...patch };
      markers.set(spaceId, next);
      return { ...next };
    },
    getPref: async <T>(name: string) => prefs.get(name) as T | undefined,
    setPref: async (name, value) => void prefs.set(name, value),
  };
}
