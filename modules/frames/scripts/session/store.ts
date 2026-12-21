import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { type Hex, keccak256, stringToHex, toHex } from "viem";
import type {
  NativeContext,
  NativeReceipt,
} from "../../../accounts/src/native-types";
import type { Accounts } from "./transition";

export function hash(value: unknown) {
  return keccak256(
    stringToHex(
      JSON.stringify(value, (_, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, v[k]]),
            )
          : v,
      ),
    ),
  );
}

interface State {
  id: Hex;
  pin: Hex;
  evidence?: import("./qualification").Evidence;
  alloc: Accounts;
  revision: number;
  halted: boolean;
}

// The session has one process owner, including between HTTP requests.
// SQLite holds its exclusive lock until close, even after a transaction.
export function openStore(
  path: string,
  pin: Hex,
  initial: Accounts,
  evidence?: import("./qualification").Evidence,
) {
  const db = new Database(path, { create: true, strict: true });
  try {
    db.exec(`PRAGMA locking_mode=EXCLUSIVE;
 PRAGMA synchronous=FULL;
 BEGIN EXCLUSIVE;
 CREATE TABLE IF NOT EXISTS session (singleton INTEGER PRIMARY KEY CHECK(singleton=1), body TEXT NOT NULL, checksum TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS receipts (revision INTEGER PRIMARY KEY, digest TEXT UNIQUE NOT NULL, body TEXT NOT NULL);
 COMMIT;`);
    const load = db
      .query<{ body: string; checksum: Hex }, []>(
        "SELECT body,checksum FROM session",
      )
      .get();
    const put = db.query("INSERT OR REPLACE INTO session VALUES(1,?,?)");
    const state: State = load
      ? JSON.parse(load.body)
      : {
          id: toHex(randomBytes(32)),
          pin,
          evidence,
          alloc: initial,
          revision: 0,
          halted: false,
        };
    if (load) {
      assert.equal(hash(state), load.checksum, "Corrupt session");
      assert.equal(state.pin, pin, "Session fixture or client changed");
      assert(!state.halted, "Session stopped after client mismatch");
    } else put.run(JSON.stringify(state), hash(state));
    const byDigest = db.query<{ body: string }, [string]>(
      "SELECT body FROM receipts WHERE digest=?",
    );
    const byRevision = db.query<{ body: string }, [number]>(
      "SELECT body FROM receipts WHERE revision=?",
    );
    const insert = db.query("INSERT INTO receipts VALUES(?,?,?)");
    function persist(
      next: State,
      record?: { receipt: NativeReceipt; digest: Hex },
    ) {
      db.transaction(() => {
        if (record)
          insert.run(
            next.revision,
            record.digest,
            JSON.stringify(record.receipt),
          );
        put.run(JSON.stringify(next), hash(next));
      })();
      Object.assign(state, next);
    }
    let closed = false;
    return {
      state,
      save(receipt: NativeReceipt, alloc: Accounts, digest: Hex) {
        assert(
          !state.halted &&
            receipt.context.sessionId === state.id &&
            receipt.context.revision === state.revision &&
            receipt.revision === state.revision + 1,
        );
        persist(
          { ...state, alloc, revision: receipt.revision },
          { receipt, digest },
        );
      },
      lookup(context: NativeContext): NativeReceipt | null {
        const row = byRevision.get(context.revision + 1);
        if (!row) return null;
        const receipt: NativeReceipt = JSON.parse(row.body);
        return isDeepStrictEqual(receipt.context, context) ? receipt : null;
      },
      byDigest(digest: Hex): NativeReceipt | null {
        const row = byDigest.get(digest);
        return row ? JSON.parse(row.body) : null;
      },
      halt() {
        persist({ ...state, halted: true });
      },
      close() {
        if (!closed) db.close();
        closed = true;
      },
    };
  } catch (e) {
    db.close();
    throw e;
  }
}
export type Store = ReturnType<typeof openStore>;
