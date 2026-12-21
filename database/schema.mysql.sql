CREATE DATABASE IF NOT EXISTS collection_monitoring
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE collection_monitoring;

CREATE TABLE IF NOT EXISTS branches (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code VARCHAR(30) NOT NULL,
  name VARCHAR(120) NOT NULL,
  address VARCHAR(255) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id), UNIQUE KEY uq_branches_code (code)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  username VARCHAR(50) NOT NULL,
  full_name VARCHAR(120) NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('super_admin', 'branch_admin', 'staff', 'las') NOT NULL,
  permissions JSON NULL,
  token_version INT UNSIGNED NOT NULL DEFAULT 0,
  branch_id INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id), UNIQUE KEY uq_users_username (username), KEY idx_users_branch (branch_id),
  CONSTRAINT fk_users_branch FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS borrowers (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  cif_key VARCHAR(50) NULL,
  branch_id INT UNSIGNED NULL,
  member_name VARCHAR(120) NULL,
  contact_info VARCHAR(80) NULL,
  address VARCHAR(255) NULL,
  name VARCHAR(120) NOT NULL,
  phone VARCHAR(30) NULL,
  email VARCHAR(120) NULL,
  member_status VARCHAR(16) NULL,
  master_listed_at DATETIME NULL,
  last_activity_date DATE NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id), UNIQUE KEY uq_borrowers_cif (cif_key), KEY idx_borrowers_branch (branch_id),
  CONSTRAINT fk_borrowers_branch FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS loans (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  borrower_id INT UNSIGNED NOT NULL,
  loan_account_no VARCHAR(60) NULL,
  loan_type VARCHAR(80) NULL,
  date_release DATE NULL,
  maturity_date DATE NULL,
  loan_amount DECIMAL(12,2) NULL,
  loan_balance DECIMAL(12,2) NOT NULL DEFAULT 0,
  principal_due DECIMAL(12,2) NULL,
  penalty_due DECIMAL(12,2) NULL,
  other_charges DECIMAL(12,2) NOT NULL DEFAULT 0,
  total DECIMAL(12,2) NOT NULL DEFAULT 0,
  par_age INT NOT NULL DEFAULT 0,
  notes TEXT NULL,
  principal DECIMAL(12,2) NOT NULL,
  interest DECIMAL(12,2) NOT NULL,
  penalty DECIMAL(12,2) NOT NULL DEFAULT 0,
  due_date DATE NOT NULL,
  status ENUM('active', 'closed', 'overdue') NOT NULL DEFAULT 'active',
  action_status VARCHAR(16) NULL,
  action_status_at DATETIME NULL,
  action_status_by INT UNSIGNED NULL,
  closed_reason VARCHAR(16) NULL,
  closed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id), UNIQUE KEY uq_loans_account (loan_account_no), KEY idx_loans_borrower (borrower_id), KEY idx_loans_status (status), KEY idx_loans_action_status (action_status), KEY idx_loans_closed (status, closed_reason, closed_at),
  CONSTRAINT fk_loans_borrower FOREIGN KEY (borrower_id) REFERENCES borrowers(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS schema_migrations (
  id VARCHAR(190) NOT NULL,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS collections (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  loan_id INT UNSIGNED NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  or_no VARCHAR(80) NULL,
  collected_at DATETIME NOT NULL,
  payment_status VARCHAR(16) NULL,
  created_by INT UNSIGNED NULL,
  request_id VARCHAR(64) NULL,
  upload_checked_at DATETIME NULL,
  PRIMARY KEY (id), KEY idx_collections_loan (loan_id), KEY idx_collections_user (created_by), KEY idx_collections_collected_at (collected_at),
  UNIQUE KEY uq_collections_request (request_id),
  CONSTRAINT fk_collections_loan FOREIGN KEY (loan_id) REFERENCES loans(id),
  CONSTRAINT fk_collections_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS loan_remarks (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  loan_id INT UNSIGNED NOT NULL,
  remark_text TEXT NOT NULL,
  remark_category VARCHAR(64) NOT NULL DEFAULT 'follow_up_collection',
  latitude DECIMAL(9,6) NULL,
  longitude DECIMAL(9,6) NULL,
  location_accuracy INT UNSIGNED NULL,
  place_name VARCHAR(160) NULL,
  created_by INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_loan_remarks_loan (loan_id),
  KEY idx_loan_remarks_loan_created (loan_id, created_at, id), KEY idx_loan_remarks_created (created_at),
  CONSTRAINT fk_loan_remarks_loan FOREIGN KEY (loan_id) REFERENCES loans(id) ON DELETE CASCADE,
  CONSTRAINT fk_loan_remarks_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS borrower_remarks (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  borrower_id INT UNSIGNED NOT NULL,
  remark_text TEXT NOT NULL,
  remark_category VARCHAR(64) NOT NULL DEFAULT 'follow_up_collection',
  latitude DECIMAL(9,6) NULL,
  longitude DECIMAL(9,6) NULL,
  location_accuracy INT UNSIGNED NULL,
  place_name VARCHAR(160) NULL,
  created_by INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_borrower_remarks_borrower (borrower_id), KEY idx_borrower_remarks_created (created_at),
  CONSTRAINT fk_borrower_remarks_borrower FOREIGN KEY (borrower_id) REFERENCES borrowers(id) ON DELETE CASCADE,
  CONSTRAINT fk_borrower_remarks_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS remark_attachments (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  remark_kind VARCHAR(16) NOT NULL,
  remark_id INT UNSIGNED NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(120) NOT NULL,
  file_data LONGBLOB NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_remark_attachment (remark_kind, remark_id)
) ENGINE=InnoDB;

-- Sign-ins ended with Sign out, refused until they would have expired.
CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti VARCHAR(64) NOT NULL,
  user_id INT UNSIGNED NULL,
  expires_at DATETIME NOT NULL,
  revoked_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (jti), KEY idx_revoked_tokens_expires (expires_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS user_activity_daily (
  user_id INT UNSIGNED NOT NULL,
  day DATE NOT NULL,
  logins INT UNSIGNED NOT NULL DEFAULT 0,
  visits INT UNSIGNED NOT NULL DEFAULT 0,
  screen_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  last_seen_at DATETIME NULL,
  last_heartbeat_at DATETIME NULL,
  PRIMARY KEY (user_id, day), KEY idx_user_activity_day (day),
  CONSTRAINT fk_user_activity_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS branch_remark_imports (
  branch_id INT UNSIGNED NOT NULL,
  imported_by INT UNSIGNED NULL,
  imported_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  remarks_imported INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (branch_id),
  CONSTRAINT fk_branch_remark_imports_branch FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
  CONSTRAINT fk_branch_remark_imports_user FOREIGN KEY (imported_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS loan_import_runs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  branch_id INT UNSIGNED NOT NULL,
  uploaded_by INT UNSIGNED NULL,
  uploaded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  file_name VARCHAR(255) NULL,
  rows_in_file INT UNSIGNED NOT NULL DEFAULT 0,
  inserted INT UNSIGNED NOT NULL DEFAULT 0,
  updated INT UNSIGNED NOT NULL DEFAULT 0,
  changed INT UNSIGNED NULL,
  reopened INT UNSIGNED NOT NULL DEFAULT 0,
  closed INT UNSIGNED NOT NULL DEFAULT 0,
  skipped INT UNSIGNED NOT NULL DEFAULT 0,
  remarks_imported INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (id), KEY idx_loan_import_runs_branch (branch_id, uploaded_at),
  CONSTRAINT fk_loan_import_runs_branch FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
  CONSTRAINT fk_loan_import_runs_user FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS loan_upload_issues (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  branch_id INT UNSIGNED NOT NULL,
  run_id INT UNSIGNED NULL,
  file_name VARCHAR(255) NULL,
  uploaded_by INT UNSIGNED NULL,
  uploaded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  file_row INT UNSIGNED NOT NULL DEFAULT 0,
  loan_account_no VARCHAR(60) NULL,
  cif_key VARCHAR(50) NULL,
  member_name VARCHAR(120) NULL,
  master_name VARCHAR(120) NULL,
  level VARCHAR(16) NOT NULL,
  codes VARCHAR(255) NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  row_data JSON NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'open',
  note VARCHAR(255) NULL,
  resolved_by INT UNSIGNED NULL,
  resolved_at DATETIME NULL,
  PRIMARY KEY (id), KEY idx_upload_issues_branch_status (branch_id, status, uploaded_at),
  CONSTRAINT fk_upload_issues_branch FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
  CONSTRAINT fk_upload_issues_uploader FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_upload_issues_resolver FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS remark_photos (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  remark_kind VARCHAR(16) NOT NULL,
  remark_id INT UNSIGNED NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(40) NOT NULL,
  file_data LONGBLOB NOT NULL,
  latitude DECIMAL(9,6) NULL,
  longitude DECIMAL(9,6) NULL,
  accuracy_m INT UNSIGNED NULL,
  place_name VARCHAR(160) NULL,
  captured_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_remark_photo (remark_kind, remark_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS payment_proofs (
  payment_id INT UNSIGNED NOT NULL,
  kind VARCHAR(16) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(120) NOT NULL,
  file_data LONGBLOB NOT NULL,
  latitude DECIMAL(9,6) NULL,
  longitude DECIMAL(9,6) NULL,
  accuracy_m INT UNSIGNED NULL,
  place_name VARCHAR(160) NULL,
  captured_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (payment_id)
) ENGINE=InnoDB;

-- Who changed what, when (every successful change through the API, plus sign-in lockouts).
CREATE TABLE IF NOT EXISTS audit_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  occurred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actor_id INT UNSIGNED NULL,
  actor_username VARCHAR(120) NULL,
  actor_role VARCHAR(32) NULL,
  action VARCHAR(160) NOT NULL,
  target_ids VARCHAR(255) NULL,
  details TEXT NULL,
  ip VARCHAR(64) NULL,
  PRIMARY KEY (id),
  KEY idx_audit_log_time (occurred_at),
  KEY idx_audit_log_actor (actor_id, occurred_at)
) ENGINE=InnoDB;

-- Failed sign-in counters, kept across restarts.
CREATE TABLE IF NOT EXISTS login_failures (
  bucket_key VARCHAR(191) NOT NULL,
  failures INT UNSIGNED NOT NULL,
  reset_at BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (bucket_key)
) ENGINE=InnoDB;
