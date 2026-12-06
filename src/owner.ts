/**
 * A separate SQLite rollback-journal database supplies the lifetime owner lock.
 * Its EXCLUSIVE transaction is held until shutdown; the OS releases it on death.
 * PID files and deleting stale lock files both admit takeover races. This lock
 * is acquired before the main WAL store is opened or its submissions recovered.
 * A status client never acquires it or runs recovery.
 */
import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Refusal } from "./model.js";

export function own(file: string): () => void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  chmodSync(file, 0o600);
  try {
    db.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
  } catch {
    db.close();
    throw new Refusal("daemon_already_owned");
  }
  return () => {
    db.exec("ROLLBACK");
    db.close();
  };
}
