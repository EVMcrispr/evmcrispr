import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "bun:test";
import { DB_NAME, openDb, request } from "../../src/storage/db";

/** The database as version 1 of the app left it, held open by a tab that
 *  still runs it. */
function oldTab(): Promise<{ db: IDBDatabase; told: () => boolean }> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    let told = false;
    open.onupgradeneeded = () => {
      const keys: Record<string, string | string[]> = {
        spaces: "id",
        entries: ["spaceId", "id"],
        runs: ["spaceId", "id"],
        removals: ["spaceId", "entryId"],
        chats: "id",
        markers: "spaceId",
        prefs: "name",
      };
      for (const [name, keyPath] of Object.entries(keys))
        open.result.createObjectStore(name, { keyPath });
    };
    open.onsuccess = () => {
      const db = open.result;
      db.onversionchange = () => {
        db.close();
        told = true;
      };
      resolve({ db, told: () => told });
    };
    open.onerror = () => reject(open.error);
  });
}

describe("openDb", () => {
  beforeEach(async () => {
    await request(indexedDB.deleteDatabase(DB_NAME));
  });

  it("tells a tab of the version before to reload: runs it cannot read are saved from now on", async () => {
    const tab = await oldTab();
    const db = await openDb(() => {});
    expect(tab.told()).toBe(true);
    db.close();
  });

  it("keeps what the version before saved", async () => {
    const tab = await oldTab();
    await request(
      tab.db
        .transaction("spaces", "readwrite")
        .objectStore("spaces")
        .put({ id: "mine" }),
    );
    const db = await openDb(() => {});
    expect(
      await request(
        db.transaction("spaces").objectStore("spaces").getAllKeys(),
      ),
    ).toEqual(["mine"]);
    db.close();
  });
});
