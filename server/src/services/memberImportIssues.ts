import { query } from "../config/db.js";

/**
 * Rows of a master list upload that could not be saved (a CIF key listed with different names, a
 * blank code, an unknown branch). They wait on the Members page's Import Issues tab until a super
 * admin picks the right row, fixes it, or ignores it.
 */
export async function ensureMemberImportIssueTable() {
  await query(`CREATE TABLE IF NOT EXISTS member_import_issues (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    file_name VARCHAR(255) NULL,
    uploaded_by INT UNSIGNED NULL,
    uploaded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    file_row INT UNSIGNED NOT NULL DEFAULT 0,
    kind VARCHAR(16) NOT NULL,
    cif_key VARCHAR(50) NULL,
    member_name VARCHAR(120) NULL,
    branch_text VARCHAR(120) NULL,
    branch_id INT UNSIGNED NULL,
    member_status VARCHAR(16) NULL,
    last_activity VARCHAR(20) NULL,
    reason TEXT NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'open',
    note VARCHAR(255) NULL,
    resolved_by INT UNSIGNED NULL,
    resolved_at DATETIME NULL,
    PRIMARY KEY (id), KEY idx_member_import_issues_status (status, cif_key),
    CONSTRAINT fk_member_issues_branch FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL,
    CONSTRAINT fk_member_issues_uploader FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT fk_member_issues_resolver FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL
  ) ENGINE=InnoDB`);
}
