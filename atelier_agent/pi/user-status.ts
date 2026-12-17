import type { DatabaseSync } from "node:sqlite";

export interface PresenceRow {
  user_id: string;
  display_name: string | null;
  username: string | null;
  status: string;
  activities_json: string;
  updated_at: number;
}

export interface UserStatusQuery {
  userId?: string;
  query?: string;
}

function escapeLike(raw: string): string {
  return `%${raw.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
}

function formatSpeaker(name: string | null, id: string, username: string | null): string {
  const display = name || username || `id:${id}`;
  if (username && username !== display) return `${display} (@${username}, id:${id})`;
  return `${display} (id:${id})`;
}

function parseActivities(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch {
    return [];
  }
}

function formatPresenceRow(row: PresenceRow): string {
  const who = formatSpeaker(row.display_name, row.user_id, row.username);
  const activities = parseActivities(row.activities_json);
  if (activities.length === 0) {
    return `${who}: ${row.status} (no current activity)`;
  }
  return `${who}: ${row.status} - ${activities.join("; ")}`;
}

export function ensureUserPresencesTable(db: DatabaseSync): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS user_presences (user_id INTEGER PRIMARY KEY, guild_id INTEGER NOT NULL, status TEXT NOT NULL, activities_json TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL)",
  );
}

export function queryUserStatus(db: DatabaseSync, guildId: bigint, params: UserStatusQuery): string {
  const rawUserId = params.userId?.trim() ?? "";
  const rawQuery = params.query?.trim().replace(/^@/, "") ?? "";
  const cols =
    "CAST(pr.user_id AS TEXT) AS user_id, p.display_name, p.username, pr.status, pr.activities_json, pr.updated_at";
  const joins =
    "JOIN users u ON u.user_id = pr.user_id AND u.status = 'in' LEFT JOIN user_profiles p ON p.user_id = pr.user_id";

  if (rawUserId) {
    if (!/^\d+$/.test(rawUserId)) {
      throw new Error("user_id must be a numeric Discord user id");
    }
    const uid = BigInt(rawUserId);
    const row = db
      .prepare(`SELECT ${cols} FROM user_presences pr ${joins} WHERE pr.guild_id = ? AND pr.user_id = ?`)
      .get(guildId, uid) as PresenceRow | undefined;
    if (row) {
      return formatPresenceRow(row);
    }
    const optRow = db.prepare("SELECT status FROM users WHERE user_id = ?").get(uid) as { status: string } | undefined;
    if (optRow?.status === "out") {
      return "that user has opted out, so their status is unavailable";
    }
    return `no current status or activity recorded for id:${rawUserId} (they may not have opted in yet or presence data is not cached)`;
  }

  if (rawQuery) {
    const pattern = escapeLike(rawQuery);
    const rows = db
      .prepare(
        `SELECT ${cols} FROM user_presences pr ${joins}
         WHERE pr.guild_id = ? AND (p.display_name LIKE ? ESCAPE '\\' OR p.username LIKE ? ESCAPE '\\')
         ORDER BY CASE pr.status WHEN 'online' THEN 0 WHEN 'idle' THEN 1 WHEN 'dnd' THEN 2 ELSE 3 END, pr.updated_at DESC
         LIMIT 10`,
      )
      .all(guildId, pattern, pattern) as PresenceRow[];
    if (rows.length === 0) {
      return `no opted-in member status found matching: ${rawQuery}`;
    }
    return rows.map(formatPresenceRow).join("\n");
  }

  const rows = db
    .prepare(
      `SELECT ${cols} FROM user_presences pr ${joins}
       WHERE pr.guild_id = ? AND (pr.status != 'offline' OR pr.activities_json != '[]')
       ORDER BY CASE WHEN pr.activities_json != '[]' THEN 0 ELSE 1 END,
                CASE pr.status WHEN 'online' THEN 0 WHEN 'idle' THEN 1 WHEN 'dnd' THEN 2 ELSE 3 END,
                pr.updated_at DESC
       LIMIT 25`,
    )
    .all(guildId) as PresenceRow[];
  if (rows.length === 0) {
    return "no opted-in members currently have an active status or activity recorded";
  }
  return rows.map(formatPresenceRow).join("\n");
}
