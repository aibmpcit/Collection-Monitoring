import { query } from "../config/db.js";

export type ActivityKind = "login" | "visit" | "heartbeat";

export const HEARTBEAT_SECONDS = 60;

// One row per user per day keeps tracking compact. Heartbeats arriving faster than
// the client interval (extra tabs, replays) do not add screen time. Screen time is measured from the
// last heartbeat (last_heartbeat_at), not the last page opened: opening a page used to reset the
// clock, so anyone moving between screens within a minute got no screen time at all.
const updates: Record<ActivityKind, string> = {
  login: "logins = logins + 1, last_seen_at = NOW()",
  visit: "visits = visits + 1, last_seen_at = NOW()",
  heartbeat: `screen_seconds = screen_seconds + IF(last_heartbeat_at IS NULL OR last_heartbeat_at <= NOW() - INTERVAL ${HEARTBEAT_SECONDS - 10} SECOND, ${HEARTBEAT_SECONDS}, 0),
    last_seen_at = NOW(), last_heartbeat_at = NOW()`
};

export async function recordActivity(userId: number, kind: ActivityKind) {
  await query(
    `INSERT INTO user_activity_daily (user_id, day, logins, visits, screen_seconds, last_seen_at, last_heartbeat_at)
     VALUES ($1, CURRENT_DATE, $2, $3, $4, NOW(), IF($4 > 0, NOW(), NULL))
     ON DUPLICATE KEY UPDATE ${updates[kind]}`,
    [userId, kind === "login" ? 1 : 0, kind === "visit" ? 1 : 0, kind === "heartbeat" ? HEARTBEAT_SECONDS : 0]
  );
}
