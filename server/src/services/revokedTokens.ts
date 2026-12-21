import jwt from "jsonwebtoken";
import { query } from "../config/db.js";

/**
 * Sign-ins ended with Sign out. A signed-out token is refused until it would have expired anyway;
 * after that the row is no longer needed and is removed on a later sign-out.
 */
export async function ensureRevokedTokenTable() {
  await query(`CREATE TABLE IF NOT EXISTS revoked_tokens (
    jti VARCHAR(64) NOT NULL,
    user_id INT UNSIGNED NULL,
    expires_at DATETIME NOT NULL,
    revoked_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (jti), KEY idx_revoked_tokens_expires (expires_at)
  ) ENGINE=InnoDB`);
}

/** Revokes an already verified token. Tokens without an id (from before this change) just expire. */
export async function revokeToken(token: string, userId: number | null) {
  const payload = jwt.decode(token) as { jti?: unknown; exp?: unknown } | null;
  if (!payload || typeof payload.jti !== "string" || typeof payload.exp !== "number") return;
  const expiresAt = new Date(payload.exp * 1000).toISOString().slice(0, 19).replace("T", " ");
  await query("INSERT IGNORE INTO revoked_tokens (jti, user_id, expires_at) VALUES ($1, $2, $3)", [payload.jti, userId, expiresAt]);
  await query("DELETE FROM revoked_tokens WHERE expires_at < UTC_TIMESTAMP()");
}
