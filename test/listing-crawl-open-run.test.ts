// openRun のクールダウン判定: cooldown_until は stateKey 自身の行だけで見る（他の種類が止められても止めない）。
// last_fetch_at（取得間隔の起点）は sharedKeys 全体の最新を見る。素の SQLite に D1 の薄い皮を被せて実行する。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ALL_LOCAL_STATE_KEYS, openRun } from "../src/listing-crawl.ts";
import { localStateKey } from "../src/listing-crawl-core.ts";
import type { PagedSource } from "../src/listing-types.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(MIGRATIONS).sort()) db.exec(readFileSync(`${MIGRATIONS}/${f}`, "utf8"));
  return db;
}

/** openRun が使う範囲（prepare/bind/first/run・batch）だけの D1 もどき */
function d1(db: DatabaseSync): D1Database {
  const stmt = (sql: string, params: unknown[] = []) => ({
    bind: (...p: unknown[]) => stmt(sql, p),
    first: async () => (db.prepare(sql).get(...(params as never[])) as unknown) ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(params as never[])).changes) } }),
    exec: () => db.prepare(sql).run(...(params as never[])),
  });
  return {
    prepare: (sql: string) => stmt(sql),
    batch: async (list: Array<{ exec: () => unknown }>) => list.map((s) => s.exec()),
  } as unknown as D1Database;
}

const source = { id: "suumo:test", targets: () => [{ areaCode: "40130", key: "fukuoka" }] } as unknown as PagedSource<unknown>;
const NOW = Date.parse("2026-12-06T00:00:00Z");
const FUTURE = "2026-12-09T00:00:00.000Z";
const chintai = localStateKey("chintai");
const chuko = localStateKey("chuko");

function setState(db: DatabaseSync, key: string, cooldownUntil: string | null, lastFetchAt: string | null) {
  db.prepare("INSERT OR IGNORE INTO listing_crawl_state (source) VALUES (?)").run(key);
  db.prepare("UPDATE listing_crawl_state SET cooldown_until = ?, last_fetch_at = ? WHERE source = ?").run(cooldownUntil, lastFetchAt, key);
}

const open = (db: DatabaseSync, stateKey: string) =>
  openRun(d1(db), source, stateKey, "2026-12-06", () => NOW, 60_000, ALL_LOCAL_STATE_KEYS);

test("別の種類（chintai）が cooldown 中でも、自分（chuko）の回は開ける。間隔の起点は全種類の最新", async () => {
  const db = freshDb();
  setState(db, chintai, FUTURE, "2026-12-05T20:00:00.000Z");
  const o = await open(db, chuko);
  assert.equal(o.status, "running");
  assert.equal(o.lastFetchAt, "2026-12-05T20:00:00.000Z");
});

test("自分（chuko）が cooldown 中なら cooldown を返す", async () => {
  const db = freshDb();
  setState(db, chuko, FUTURE, null);
  const o = await open(db, chuko);
  assert.equal(o.status, "cooldown");
  assert.equal(o.detail, FUTURE);
});
