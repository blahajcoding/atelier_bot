import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ensureUserPresencesTable, queryUserStatus } from "./user-status.ts";

function setupDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE users (user_id INTEGER PRIMARY KEY, status TEXT NOT NULL, updated_at INTEGER NOT NULL)",
  );
  db.exec(
    "CREATE TABLE user_profiles (user_id INTEGER PRIMARY KEY, display_name TEXT NOT NULL, username TEXT NOT NULL, updated_at INTEGER NOT NULL)",
  );
  ensureUserPresencesTable(db);
  return db;
}

test("reads opted-in member status and activities by user_id and query", () => {
  const db = setupDb();
  const guildId = 42n;
  db.prepare("INSERT INTO users(user_id, status, updated_at) VALUES (?, 'in', 100)").run(101n);
  db.prepare("INSERT INTO user_profiles(user_id, display_name, username, updated_at) VALUES (?, 'Juniper', 'blahaj', 100)").run(101n);
  db.prepare(
    "INSERT INTO user_presences(user_id, guild_id, status, activities_json, updated_at) VALUES (?, ?, ?, ?, 100)",
  ).run(101n, guildId, "online", JSON.stringify(['listening to Spotify: "365" by Charli xcx', 'custom status: "making icons"']));

  const byId = queryUserStatus(db, guildId, { userId: "101" });
  assert.match(byId, /Juniper \(@blahaj, id:101\): online/);
  assert.match(byId, /listening to Spotify: "365" by Charli xcx/);
  assert.match(byId, /custom status: "making icons"/);

  const byHandle = queryUserStatus(db, guildId, { query: "@blahaj" });
  assert.equal(byHandle, byId);

  const byDisplay = queryUserStatus(db, guildId, { query: "juni" });
  assert.equal(byDisplay, byId);
});

test("refuses opted-out users and excludes them from searches and active listings", () => {
  const db = setupDb();
  const guildId = 42n;
  db.prepare("INSERT INTO users(user_id, status, updated_at) VALUES (?, 'out', 100)").run(202n);
  db.prepare("INSERT INTO user_profiles(user_id, display_name, username, updated_at) VALUES (?, 'Secret', 'secretuser', 100)").run(202n);
  db.prepare(
    "INSERT INTO user_presences(user_id, guild_id, status, activities_json, updated_at) VALUES (?, ?, 'online', '[\"playing Blender\"]', 100)",
  ).run(202n, guildId);

  assert.match(queryUserStatus(db, guildId, { userId: "202" }), /opted out/);
  assert.match(queryUserStatus(db, guildId, { query: "secret" }), /no opted-in member status found/);
  assert.match(queryUserStatus(db, guildId, {}), /no opted-in members currently/);
});

test("lists active opted-in members ordered with activities first and rejects non-numeric user_id", () => {
  const db = setupDb();
  const guildId = 42n;
  db.prepare("INSERT INTO users(user_id, status, updated_at) VALUES (1, 'in', 100), (2, 'in', 100), (3, 'in', 100)").run();
  db.prepare(
    "INSERT INTO user_profiles(user_id, display_name, username, updated_at) VALUES (1, 'IdleUser', 'idleu', 100), (2, 'Gamer', 'gamer', 100), (3, 'OfflineUser', 'offu', 100)",
  ).run();
  db.prepare(
    "INSERT INTO user_presences(user_id, guild_id, status, activities_json, updated_at) VALUES (1, ?, 'idle', '[]', 100), (2, ?, 'dnd', '[\"playing Hollow Knight\"]', 100), (3, ?, 'offline', '[]', 100)",
  ).run(guildId, guildId, guildId);

  const listing = queryUserStatus(db, guildId, {});
  const lines = listing.split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /Gamer \(@gamer, id:2\): dnd - playing Hollow Knight/);
  assert.match(lines[1], /IdleUser \(@idleu, id:1\): idle \(no current activity\)/);

  assert.throws(() => queryUserStatus(db, guildId, { userId: "not-a-number" }), /numeric Discord user id/);
});
