'use strict';

/**
 * Isolated SQLite data layer for EpochGate (The 6th Draft).
 *
 * Uses Node.js built-in `node:sqlite` (`DatabaseSync`) with parameterized queries
 * everywhere so no SQL string interpolation exists. To migrate to Postgres,
 * Turso, or Neon later, swap only this file while keeping the exported interface.
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword, hashSessionToken } = require('./auth');

const IS_VERCEL = Boolean(process.env.VERCEL);
const DEFAULT_DB_PATH = IS_VERCEL
  ? '/tmp/epochgate.sqlite'
  : path.join(__dirname, 'epochgate.sqlite');
const DB_PATH = process.env.DATABASE_PATH || DEFAULT_DB_PATH;

if (IS_VERCEL && !process.env.DATABASE_PATH) {
  console.warn(
    '[EpochGate] Running on Vercel with ephemeral SQLite at /tmp/epochgate.sqlite. ' +
      'Data resets on cold starts. See README.md and db.turso.example.js for persistent hosted DB setup.'
  );
}

const dbDir = path.dirname(DB_PATH);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new DatabaseSync(DB_PATH);

function initDb() {
  db.exec('PRAGMA foreign_keys = ON;');
  try {
    db.exec('PRAGMA journal_mode = WAL;');
  } catch (err) {
    console.warn('[EpochGate] WAL mode unavailable, falling back to default journal mode:', err.message);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS inquiries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      company TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'New' CHECK (status IN ('New', 'Reviewing', 'Approved', 'Contacted')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS gpu_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      job_name TEXT NOT NULL,
      gpu_model TEXT NOT NULL,
      gpu_count INTEGER NOT NULL CHECK (gpu_count > 0),
      hours_used REAL NOT NULL CHECK (hours_used >= 0),
      hourly_rate REAL NOT NULL CHECK (hourly_rate >= 0),
      status TEXT NOT NULL DEFAULT 'Running' CHECK (status IN ('Running', 'Idle', 'Paused', 'Completed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS governance_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_name TEXT NOT NULL,
      gpu_model TEXT NOT NULL,
      gpu_count INTEGER NOT NULL CHECK (gpu_count > 0),
      classification TEXT NOT NULL CHECK (classification IN ('Idle Zombie', 'Low-Util Stall', 'Runaway Sweep', 'Checkpoint Drift', 'Nominal')),
      severity TEXT NOT NULL DEFAULT 'Medium' CHECK (severity IN ('Low', 'Medium', 'High', 'Critical')),
      warning_message TEXT NOT NULL,
      checkpoint_status TEXT NOT NULL DEFAULT 'Pending' CHECK (checkpoint_status IN ('Pending', 'Approved Terminate', 'Keep Running')),
      disruptable_cost REAL NOT NULL DEFAULT 0 CHECK (disruptable_cost >= 0),
      avoidable_cost REAL NOT NULL DEFAULT 0 CHECK (avoidable_cost >= 0),
      decided_by TEXT NOT NULL DEFAULT '',
      decided_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS presentations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stage_type TEXT NOT NULL DEFAULT 'Hackathon' CHECK (stage_type IN ('Hackathon', 'Pitch Stage', 'Demo Day', 'Conference', 'Showcase')),
      event_name TEXT NOT NULL,
      date_label TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      status_badge TEXT NOT NULL DEFAULT 'Presented',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_gpu_jobs_user_id ON gpu_jobs(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_governance_status ON governance_events(checkpoint_status);
  `);

  migrateSchema();
  seedAdminUser();
  seedGovernanceEvents();
  seedPresentations();
  deleteExpiredSessions();
}

function migrateSchema() {
  const inquiryCols = db.prepare('PRAGMA table_info(inquiries)').all();
  const hasStatus = inquiryCols.some((c) => c.name === 'status');
  if (!hasStatus) {
    db.exec("ALTER TABLE inquiries ADD COLUMN status TEXT NOT NULL DEFAULT 'New';");
  }
}

function seedAdminUser() {
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@the6thdraft.com').trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || 'EpochAdmin!2026';
  const adminName = (process.env.ADMIN_NAME || 'Aditya Kiran .V').trim();

  const existing = db
    .prepare('SELECT id FROM users WHERE role = ?')
    .get('admin');

  if (!existing) {
    const byEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(adminEmail);
    if (!byEmail) {
      const passwordHash = hashPassword(adminPassword);
      db.prepare(`
        INSERT INTO users (name, email, password_hash, role)
        VALUES (?, ?, ?, 'admin')
      `).run(adminName, adminEmail, passwordHash);
    }
  }
}

function seedGovernanceEvents() {
  const count = db.prepare('SELECT COUNT(*) AS count FROM governance_events').get().count;
  if (count > 0) return;

  const insert = db.prepare(`
    INSERT INTO governance_events (
      job_name, gpu_model, gpu_count, classification, severity,
      warning_message, checkpoint_status, disruptable_cost, avoidable_cost
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insert.run(
    'eval-sandbox-night',
    'A100 80GB',
    8,
    'Idle Zombie',
    'High',
    'WARNING: GPU utilization held at 2.4% for 6h 42m after evaluation finished. Checkpoint verified.',
    'Pending',
    54.43,
    308.45
  );
  insert.run(
    'sweep-lr-grid-v3',
    'H100 SXM',
    16,
    'Runaway Sweep',
    'Critical',
    'WARNING: Distributed hyperparameter sweep exceeded baseline runtime by 4.2h with plateaued loss.',
    'Pending',
    416.64,
    773.76
  );
  insert.run(
    'train-llm-v4-east',
    'H100 SXM',
    8,
    'Checkpoint Drift',
    'Medium',
    'WARNING: Last saved checkpoint is 95 minutes old; terminating now risks losing active epoch progress.',
    'Keep Running',
    476.16,
    119.04
  );
}

function seedPresentations() {
  const count = db.prepare('SELECT COUNT(*) AS count FROM presentations').get().count;
  if (count > 0) return;

  const insert = db.prepare(`
    INSERT INTO presentations (stage_type, event_name, date_label, location, summary, status_badge, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  insert.run(
    'Hackathon',
    'Hackathon Demo Showcase',
    'Editable in Admin',
    'Update location in Admin Console',
    'Presented the working EpochGate GPU FinOps Engine prototype demonstrating warning classification, human checkpoints, and SQLite-backed governance.',
    'Milestone Slot',
    1
  );
  insert.run(
    'Pitch Stage',
    'Founder Pitch Stage',
    'Editable in Admin',
    'Update location in Admin Console',
    'Pitched The 6th Draft vision, disruptable vs. avoidable GPU cost breakdown, and hybrid monthly fee + savings share business model.',
    'Milestone Slot',
    2
  );
}

/* -------------------------------------------------------------------------- */
/* Users                                                                      */
/* -------------------------------------------------------------------------- */

function createUser({ name, email, passwordHash, role = 'user' }) {
  const safeRole = role === 'admin' ? 'admin' : 'user';
  const stmt = db.prepare(`
    INSERT INTO users (name, email, password_hash, role)
    VALUES (?, ?, ?, ?)
  `);
  const result = stmt.run(name, email.toLowerCase(), passwordHash, safeRole);
  return findUserById(Number(result.lastInsertRowid));
}

function findUserByEmail(email) {
  return db
    .prepare(`
      SELECT id, name, email, password_hash, role, created_at
      FROM users
      WHERE email = ?
    `)
    .get(String(email).trim().toLowerCase()) || null;
}

function findUserById(id) {
  return db
    .prepare(`
      SELECT id, name, email, role, created_at
      FROM users
      WHERE id = ?
    `)
    .get(Number(id)) || null;
}

function findUserWithHashById(id) {
  return db
    .prepare(`
      SELECT id, name, email, password_hash, role, created_at
      FROM users
      WHERE id = ?
    `)
    .get(Number(id)) || null;
}

function updateUserCredentials({ id, name, email, passwordHash }) {
  const existing = findUserWithHashById(id);
  if (!existing) return null;

  const nextName = name !== undefined ? name : existing.name;
  const nextEmail = email !== undefined ? email.toLowerCase() : existing.email;
  const nextHash = passwordHash !== undefined ? passwordHash : existing.password_hash;

  db.prepare(`
    UPDATE users
    SET name = ?, email = ?, password_hash = ?
    WHERE id = ?
  `).run(nextName, nextEmail, nextHash, Number(id));

  return findUserById(id);
}

function listUsersWithStats() {
  return db
    .prepare(`
      SELECT
        u.id,
        u.name,
        u.email,
        u.role,
        u.created_at,
        COUNT(g.id) AS job_count,
        COALESCE(SUM(g.gpu_count * g.hours_used * g.hourly_rate), 0) AS total_spend
      FROM users u
      LEFT JOIN gpu_jobs g ON g.user_id = u.id
      GROUP BY u.id
      ORDER BY u.created_at DESC, u.id DESC
    `)
    .all();
}

/* -------------------------------------------------------------------------- */
/* Sessions                                                                   */
/* -------------------------------------------------------------------------- */

function createSession({ token, userId, ttlSeconds }) {
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES (?, ?, ?)
  `).run(tokenHash, Number(userId), expiresAt);
  return { expiresAt };
}

function getSessionUser(token) {
  if (!token) return null;
  const tokenHash = hashSessionToken(token);
  const nowIso = new Date().toISOString();

  const row = db
    .prepare(`
      SELECT u.id, u.name, u.email, u.role, u.created_at, s.expires_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?
    `)
    .get(tokenHash, nowIso);

  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    created_at: row.created_at,
  };
}

function deleteSession(token) {
  if (!token) return false;
  const tokenHash = hashSessionToken(token);
  const result = db
    .prepare('DELETE FROM sessions WHERE token_hash = ?')
    .run(tokenHash);
  return Number(result.changes) > 0;
}

function deleteExpiredSessions() {
  const nowIso = new Date().toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
}

function deleteUserSessionsExcept(userId, keepToken) {
  const keepHash = keepToken ? hashSessionToken(keepToken) : '';
  if (keepHash) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(Number(userId), keepHash);
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(Number(userId));
  }
}

/* -------------------------------------------------------------------------- */
/* Inquiries (Waitlist / Early Access)                                        */
/* -------------------------------------------------------------------------- */

function createInquiry({ name, email, company = '', message = '' }) {
  const result = db
    .prepare(`
      INSERT INTO inquiries (name, email, company, message, status)
      VALUES (?, ?, ?, ?, 'New')
    `)
    .run(name, email.toLowerCase(), company, message);

  return db
    .prepare('SELECT id, name, email, company, message, status, created_at FROM inquiries WHERE id = ?')
    .get(Number(result.lastInsertRowid));
}

function listInquiries(searchQuery = '', statusFilter = '') {
  const clauses = [];
  const params = [];
  const q = String(searchQuery || '').trim();
  const st = String(statusFilter || '').trim();

  if (q) {
    const pattern = `%${q}%`;
    clauses.push('(name LIKE ? OR email LIKE ? OR company LIKE ? OR message LIKE ?)');
    params.push(pattern, pattern, pattern, pattern);
  }
  if (st) {
    clauses.push('status = ?');
    params.push(st);
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(`
      SELECT id, name, email, company, message, status, created_at
      FROM inquiries
      ${whereSql}
      ORDER BY created_at DESC, id DESC
    `)
    .all(...params);
}

function updateInquiryStatus(id, status) {
  const result = db
    .prepare('UPDATE inquiries SET status = ? WHERE id = ?')
    .run(status, Number(id));
  if (Number(result.changes) === 0) return null;
  return db
    .prepare('SELECT id, name, email, company, message, status, created_at FROM inquiries WHERE id = ?')
    .get(Number(id));
}

function deleteInquiry(id) {
  const result = db
    .prepare('DELETE FROM inquiries WHERE id = ?')
    .run(Number(id));
  return Number(result.changes) > 0;
}

/* -------------------------------------------------------------------------- */
/* GPU Jobs                                                                   */
/* -------------------------------------------------------------------------- */

function listJobsByUser(userId, { status = '', gpuModel = '' } = {}) {
  const clauses = ['user_id = ?'];
  const params = [Number(userId)];

  if (status) {
    clauses.push('status = ?');
    params.push(status);
  }
  if (gpuModel) {
    clauses.push('gpu_model = ?');
    params.push(gpuModel);
  }

  const sql = `
    SELECT id, user_id, job_name, gpu_model, gpu_count, hours_used, hourly_rate, status, created_at,
           ROUND(gpu_count * hours_used, 2) AS total_gpu_hours,
           ROUND(gpu_count * hours_used * hourly_rate, 2) AS estimated_cost
    FROM gpu_jobs
    WHERE ${clauses.join(' AND ')}
    ORDER BY created_at DESC, id DESC
  `;

  return db.prepare(sql).all(...params);
}

function getUserJobSummary(userId) {
  const row = db
    .prepare(`
      SELECT
        COUNT(*) AS total_jobs,
        COALESCE(SUM(hours_used), 0) AS runtime_hours,
        COALESCE(SUM(gpu_count * hours_used), 0) AS total_gpu_hours,
        COALESCE(SUM(gpu_count * hours_used * hourly_rate), 0) AS estimated_monthly_spend,
        COALESCE(SUM(CASE WHEN status = 'Running' THEN 1 ELSE 0 END), 0) AS running_jobs,
        COALESCE(SUM(CASE WHEN status = 'Idle' THEN 1 ELSE 0 END), 0) AS idle_jobs,
        COALESCE(SUM(CASE WHEN status IN ('Running', 'Idle') THEN 1 ELSE 0 END), 0) AS active_jobs,
        COALESCE(SUM(CASE WHEN status IN ('Running', 'Idle') THEN gpu_count * hourly_rate ELSE 0 END), 0) AS active_hourly_burn,
        COALESCE(SUM(CASE WHEN status = 'Idle' THEN gpu_count * hours_used * hourly_rate ELSE 0 END), 0) AS idle_spend_at_risk
      FROM gpu_jobs
      WHERE user_id = ?
    `)
    .get(Number(userId));

  return {
    totalJobs: Number(row.total_jobs),
    runtimeHours: round2(row.runtime_hours),
    totalGpuHours: round2(row.total_gpu_hours),
    estimatedMonthlySpend: round2(row.estimated_monthly_spend),
    runningJobs: Number(row.running_jobs),
    idleJobs: Number(row.idle_jobs),
    activeJobs: Number(row.active_jobs),
    activeHourlyBurn: round2(row.active_hourly_burn),
    idleSpendAtRisk: round2(row.idle_spend_at_risk),
  };
}

function createJob({ userId, jobName, gpuModel, gpuCount, hoursUsed, hourlyRate, status }) {
  const result = db
    .prepare(`
      INSERT INTO gpu_jobs (user_id, job_name, gpu_model, gpu_count, hours_used, hourly_rate, status)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      Number(userId),
      jobName,
      gpuModel,
      Number(gpuCount),
      Number(hoursUsed),
      Number(hourlyRate),
      status
    );

  return db
    .prepare(`
      SELECT id, user_id, job_name, gpu_model, gpu_count, hours_used, hourly_rate, status, created_at,
             ROUND(gpu_count * hours_used, 2) AS total_gpu_hours,
             ROUND(gpu_count * hours_used * hourly_rate, 2) AS estimated_cost
      FROM gpu_jobs
      WHERE id = ? AND user_id = ?
    `)
    .get(Number(result.lastInsertRowid), Number(userId));
}

function updateJobByUser({ id, userId, status, hoursUsed, gpuCount, hourlyRate }) {
  const existing = db
    .prepare('SELECT id, user_id, status, hours_used, gpu_count, hourly_rate FROM gpu_jobs WHERE id = ? AND user_id = ?')
    .get(Number(id), Number(userId));

  if (!existing) return null;

  const nextStatus = status !== undefined ? status : existing.status;
  const nextHours = hoursUsed !== undefined ? Number(hoursUsed) : existing.hours_used;
  const nextCount = gpuCount !== undefined ? Number(gpuCount) : existing.gpu_count;
  const nextRate = hourlyRate !== undefined ? Number(hourlyRate) : existing.hourly_rate;

  db.prepare(`
    UPDATE gpu_jobs
    SET status = ?, hours_used = ?, gpu_count = ?, hourly_rate = ?
    WHERE id = ? AND user_id = ?
  `).run(nextStatus, nextHours, nextCount, nextRate, Number(id), Number(userId));

  return db
    .prepare(`
      SELECT id, user_id, job_name, gpu_model, gpu_count, hours_used, hourly_rate, status, created_at,
             ROUND(gpu_count * hours_used, 2) AS total_gpu_hours,
             ROUND(gpu_count * hours_used * hourly_rate, 2) AS estimated_cost
      FROM gpu_jobs
      WHERE id = ? AND user_id = ?
    `)
    .get(Number(id), Number(userId));
}

function deleteJobByUser(id, userId) {
  const result = db
    .prepare('DELETE FROM gpu_jobs WHERE id = ? AND user_id = ?')
    .run(Number(id), Number(userId));
  return Number(result.changes) > 0;
}

/* -------------------------------------------------------------------------- */
/* Governance Events (Warning -> Human Checkpoint -> Disruptable/Avoidable)   */
/* -------------------------------------------------------------------------- */

function listGovernanceEvents(checkpointFilter = '') {
  if (checkpointFilter) {
    return db
      .prepare(`
        SELECT id, job_name, gpu_model, gpu_count, classification, severity,
               warning_message, checkpoint_status, disruptable_cost, avoidable_cost,
               decided_by, decided_at, created_at
        FROM governance_events
        WHERE checkpoint_status = ?
        ORDER BY
          CASE checkpoint_status WHEN 'Pending' THEN 0 ELSE 1 END,
          created_at DESC, id DESC
      `)
      .all(checkpointFilter);
  }
  return db
    .prepare(`
      SELECT id, job_name, gpu_model, gpu_count, classification, severity,
             warning_message, checkpoint_status, disruptable_cost, avoidable_cost,
             decided_by, decided_at, created_at
      FROM governance_events
      ORDER BY
        CASE checkpoint_status WHEN 'Pending' THEN 0 ELSE 1 END,
        created_at DESC, id DESC
    `)
    .all();
}

function createGovernanceEvent({
  jobName,
  gpuModel,
  gpuCount,
  classification,
  severity,
  warningMessage,
  disruptableCost,
  avoidableCost,
}) {
  const result = db
    .prepare(`
      INSERT INTO governance_events (
        job_name, gpu_model, gpu_count, classification, severity,
        warning_message, checkpoint_status, disruptable_cost, avoidable_cost
      ) VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?)
    `)
    .run(
      jobName,
      gpuModel,
      Number(gpuCount),
      classification,
      severity,
      warningMessage,
      round2(disruptableCost),
      round2(avoidableCost)
    );
  return db
    .prepare('SELECT * FROM governance_events WHERE id = ?')
    .get(Number(result.lastInsertRowid));
}

function decideGovernanceEvent(id, { checkpointStatus, decidedBy }) {
  const decidedAt = new Date().toISOString();
  const result = db
    .prepare(`
      UPDATE governance_events
      SET checkpoint_status = ?, decided_by = ?, decided_at = ?
      WHERE id = ?
    `)
    .run(checkpointStatus, decidedBy || 'admin', decidedAt, Number(id));
  if (Number(result.changes) === 0) return null;
  return db.prepare('SELECT * FROM governance_events WHERE id = ?').get(Number(id));
}

function deleteGovernanceEvent(id) {
  const result = db
    .prepare('DELETE FROM governance_events WHERE id = ?')
    .run(Number(id));
  return Number(result.changes) > 0;
}

/* -------------------------------------------------------------------------- */
/* Presentations (Hackathons & Pitch Stages)                                  */
/* -------------------------------------------------------------------------- */

function listPresentations() {
  return db
    .prepare(`
      SELECT id, stage_type, event_name, date_label, location, summary, status_badge, sort_order, created_at
      FROM presentations
      ORDER BY sort_order ASC, id ASC
    `)
    .all();
}

function createPresentation({ stageType, eventName, dateLabel = '', location = '', summary = '', statusBadge = 'Presented', sortOrder = 0 }) {
  const result = db
    .prepare(`
      INSERT INTO presentations (stage_type, event_name, date_label, location, summary, status_badge, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    .run(stageType, eventName, dateLabel, location, summary, statusBadge, Number(sortOrder) || 0);
  return db.prepare('SELECT * FROM presentations WHERE id = ?').get(Number(result.lastInsertRowid));
}

function updatePresentation(id, { stageType, eventName, dateLabel, location, summary, statusBadge, sortOrder }) {
  const existing = db.prepare('SELECT * FROM presentations WHERE id = ?').get(Number(id));
  if (!existing) return null;

  db.prepare(`
    UPDATE presentations
    SET stage_type = ?, event_name = ?, date_label = ?, location = ?, summary = ?, status_badge = ?, sort_order = ?
    WHERE id = ?
  `).run(
    stageType !== undefined ? stageType : existing.stage_type,
    eventName !== undefined ? eventName : existing.event_name,
    dateLabel !== undefined ? dateLabel : existing.date_label,
    location !== undefined ? location : existing.location,
    summary !== undefined ? summary : existing.summary,
    statusBadge !== undefined ? statusBadge : existing.status_badge,
    sortOrder !== undefined ? Number(sortOrder) || 0 : existing.sort_order,
    Number(id)
  );
  return db.prepare('SELECT * FROM presentations WHERE id = ?').get(Number(id));
}

function deletePresentation(id) {
  const result = db.prepare('DELETE FROM presentations WHERE id = ?').run(Number(id));
  return Number(result.changes) > 0;
}

/* -------------------------------------------------------------------------- */
/* Admin Metrics & Diagnostics                                                */
/* -------------------------------------------------------------------------- */

function getPlatformStats() {
  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  const inquiryCount = db.prepare('SELECT COUNT(*) AS count FROM inquiries').get().count;
  const newInquiryCount = db.prepare("SELECT COUNT(*) AS count FROM inquiries WHERE status = 'New'").get().count;
  const presentationsCount = db.prepare('SELECT COUNT(*) AS count FROM presentations').get().count;
  const jobStats = db
    .prepare(`
      SELECT
        COUNT(*) AS total_jobs,
        COALESCE(SUM(gpu_count * hours_used), 0) AS total_gpu_hours,
        COALESCE(SUM(gpu_count * hours_used * hourly_rate), 0) AS total_tracked_spend,
        COALESCE(SUM(CASE WHEN status = 'Idle' THEN gpu_count * hours_used * hourly_rate ELSE 0 END), 0) AS idle_spend
      FROM gpu_jobs
    `)
    .get();
  const govStats = db
    .prepare(`
      SELECT
        COUNT(*) AS total_events,
        COALESCE(SUM(CASE WHEN checkpoint_status = 'Pending' THEN 1 ELSE 0 END), 0) AS pending_checkpoints,
        COALESCE(SUM(avoidable_cost), 0) AS total_avoidable_cost,
        COALESCE(SUM(disruptable_cost), 0) AS total_disruptable_cost
      FROM governance_events
    `)
    .get();

  return {
    totalUsers: Number(userCount),
    totalInquiries: Number(inquiryCount),
    newInquiries: Number(newInquiryCount),
    totalJobs: Number(jobStats.total_jobs),
    totalGpuHours: round2(jobStats.total_gpu_hours),
    totalTrackedSpend: round2(jobStats.total_tracked_spend),
    idleSpend: round2(jobStats.idle_spend),
    totalGovernanceEvents: Number(govStats.total_events),
    pendingCheckpoints: Number(govStats.pending_checkpoints),
    totalAvoidableCost: round2(govStats.total_avoidable_cost),
    totalDisruptableCost: round2(govStats.total_disruptable_cost),
    presentationsCount: Number(presentationsCount),
  };
}

function getDatabaseDiagnostics() {
  let fileSizeBytes = 0;
  try {
    fileSizeBytes = fs.statSync(DB_PATH).size;
  } catch {
    fileSizeBytes = 0;
  }
  return {
    path: DB_PATH,
    ephemeral: IS_VERCEL && !process.env.DATABASE_PATH,
    fileSizeBytes,
    tables: {
      users: Number(db.prepare('SELECT COUNT(*) AS count FROM users').get().count),
      inquiries: Number(db.prepare('SELECT COUNT(*) AS count FROM inquiries').get().count),
      gpu_jobs: Number(db.prepare('SELECT COUNT(*) AS count FROM gpu_jobs').get().count),
      sessions: Number(db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count),
      governance_events: Number(db.prepare('SELECT COUNT(*) AS count FROM governance_events').get().count),
      presentations: Number(db.prepare('SELECT COUNT(*) AS count FROM presentations').get().count),
    },
  };
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

initDb();

module.exports = {
  DB_PATH,
  createUser,
  findUserByEmail,
  findUserById,
  findUserWithHashById,
  updateUserCredentials,
  listUsersWithStats,
  createSession,
  getSessionUser,
  deleteSession,
  deleteExpiredSessions,
  deleteUserSessionsExcept,
  createInquiry,
  listInquiries,
  updateInquiryStatus,
  deleteInquiry,
  listJobsByUser,
  getUserJobSummary,
  createJob,
  updateJobByUser,
  deleteJobByUser,
  listGovernanceEvents,
  createGovernanceEvent,
  decideGovernanceEvent,
  deleteGovernanceEvent,
  listPresentations,
  createPresentation,
  updatePresentation,
  deletePresentation,
  getPlatformStats,
  getDatabaseDiagnostics,
};
