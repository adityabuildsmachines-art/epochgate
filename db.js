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
  db.exec('PRAGMA journal_mode = WAL;');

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

    CREATE INDEX IF NOT EXISTS idx_gpu_jobs_user_id ON gpu_jobs(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
  `);

  seedAdminUser();
  deleteExpiredSessions();
}

function seedAdminUser() {
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@the6thdraft.com').trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || 'EpochAdmin!2026';
  const adminName = (process.env.ADMIN_NAME || 'The 6th Draft Admin').trim();

  const existing = db
    .prepare('SELECT id FROM users WHERE email = ?')
    .get(adminEmail);

  if (!existing) {
    const passwordHash = hashPassword(adminPassword);
    db.prepare(`
      INSERT INTO users (name, email, password_hash, role)
      VALUES (?, ?, ?, 'admin')
    `).run(adminName, adminEmail, passwordHash);
  }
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

/* -------------------------------------------------------------------------- */
/* Inquiries (Waitlist)                                                       */
/* -------------------------------------------------------------------------- */

function createInquiry({ name, email, company = '', message = '' }) {
  const result = db
    .prepare(`
      INSERT INTO inquiries (name, email, company, message)
      VALUES (?, ?, ?, ?)
    `)
    .run(name, email.toLowerCase(), company, message);

  return db
    .prepare('SELECT id, name, email, company, message, created_at FROM inquiries WHERE id = ?')
    .get(Number(result.lastInsertRowid));
}

function listInquiries(searchQuery = '') {
  const q = String(searchQuery || '').trim();
  if (!q) {
    return db
      .prepare(`
        SELECT id, name, email, company, message, created_at
        FROM inquiries
        ORDER BY created_at DESC, id DESC
      `)
      .all();
  }

  const pattern = `%${q}%`;
  return db
    .prepare(`
      SELECT id, name, email, company, message, created_at
      FROM inquiries
      WHERE name LIKE ? OR email LIKE ? OR company LIKE ? OR message LIKE ?
      ORDER BY created_at DESC, id DESC
    `)
    .all(pattern, pattern, pattern, pattern);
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
/* Admin Metrics                                                              */
/* -------------------------------------------------------------------------- */

function getPlatformStats() {
  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  const inquiryCount = db.prepare('SELECT COUNT(*) AS count FROM inquiries').get().count;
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

  return {
    totalUsers: Number(userCount),
    totalInquiries: Number(inquiryCount),
    totalJobs: Number(jobStats.total_jobs),
    totalGpuHours: round2(jobStats.total_gpu_hours),
    totalTrackedSpend: round2(jobStats.total_tracked_spend),
    idleSpend: round2(jobStats.idle_spend),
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
  listUsersWithStats,
  createSession,
  getSessionUser,
  deleteSession,
  deleteExpiredSessions,
  createInquiry,
  listInquiries,
  deleteInquiry,
  listJobsByUser,
  getUserJobSummary,
  createJob,
  updateJobByUser,
  deleteJobByUser,
  getPlatformStats,
};
