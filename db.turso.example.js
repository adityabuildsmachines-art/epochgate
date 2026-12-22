'use strict';

/**
 * Reference Turso (libSQL) Hosted Database Adapter for Vercel / Serverless.
 *
 * Because Vercel serverless functions have an ephemeral filesystem, local SQLite
 * files (/tmp/epochgate.sqlite) reset across cold starts. To persist data on
 * Vercel using the exact same SQLite schema and SQL syntax:
 *
 *   1. Install the client:  npm install @libsql/client
 *   2. Create a DB on Turso (https://turso.tech) and set env vars in Vercel:
 *        TURSO_DATABASE_URL=libsql://<db>.turso.io
 *        TURSO_AUTH_TOKEN=<token>
 *   3. Replace `db.js` with this adapter (and add `await` to `db.*` calls in `server.js`).
 */

const { createClient } = require('@libsql/client');
const { hashPassword, hashSessionToken } = require('./auth');

const client = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN,
});

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

let initPromise = null;

function ensureInitialized() {
  if (!initPromise) {
    initPromise = (async () => {
      await client.executeMultiple(`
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
      `);

      const adminEmail = (process.env.ADMIN_EMAIL || 'admin@the6thdraft.com').trim().toLowerCase();
      const adminPassword = process.env.ADMIN_PASSWORD || 'EpochAdmin!2026';
      const adminName = (process.env.ADMIN_NAME || 'The 6th Draft Admin').trim();

      const existing = await client.execute({
        sql: 'SELECT id FROM users WHERE email = ?',
        args: [adminEmail],
      });
      if (existing.rows.length === 0) {
        await client.execute({
          sql: "INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'admin')",
          args: [adminName, adminEmail, hashPassword(adminPassword)],
        });
      }
    })();
  }
  return initPromise;
}

async function createUser({ name, email, passwordHash, role = 'user' }) {
  await ensureInitialized();
  const safeRole = role === 'admin' ? 'admin' : 'user';
  const res = await client.execute({
    sql: 'INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)',
    args: [name, email.toLowerCase(), passwordHash, safeRole],
  });
  return findUserById(Number(res.lastInsertRowid));
}

async function findUserByEmail(email) {
  await ensureInitialized();
  const res = await client.execute({
    sql: 'SELECT id, name, email, password_hash, role, created_at FROM users WHERE email = ?',
    args: [String(email).trim().toLowerCase()],
  });
  return res.rows[0] || null;
}

async function findUserById(id) {
  await ensureInitialized();
  const res = await client.execute({
    sql: 'SELECT id, name, email, role, created_at FROM users WHERE id = ?',
    args: [Number(id)],
  });
  return res.rows[0] || null;
}

async function listUsersWithStats() {
  await ensureInitialized();
  const res = await client.execute(`
    SELECT u.id, u.name, u.email, u.role, u.created_at,
           COUNT(g.id) AS job_count,
           COALESCE(SUM(g.gpu_count * g.hours_used * g.hourly_rate), 0) AS total_spend
    FROM users u
    LEFT JOIN gpu_jobs g ON g.user_id = u.id
    GROUP BY u.id
    ORDER BY u.created_at DESC, u.id DESC
  `);
  return res.rows;
}

async function createSession({ token, userId, ttlSeconds }) {
  await ensureInitialized();
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  await client.execute({
    sql: 'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
    args: [hashSessionToken(token), Number(userId), expiresAt],
  });
  return { expiresAt };
}

async function getSessionUser(token) {
  if (!token) return null;
  await ensureInitialized();
  const res = await client.execute({
    sql: `SELECT u.id, u.name, u.email, u.role, u.created_at
          FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND s.expires_at > ?`,
    args: [hashSessionToken(token), new Date().toISOString()],
  });
  return res.rows[0] || null;
}

async function deleteSession(token) {
  if (!token) return false;
  await ensureInitialized();
  const res = await client.execute({
    sql: 'DELETE FROM sessions WHERE token_hash = ?',
    args: [hashSessionToken(token)],
  });
  return Number(res.rowsAffected) > 0;
}

async function createInquiry({ name, email, company = '', message = '' }) {
  await ensureInitialized();
  const res = await client.execute({
    sql: 'INSERT INTO inquiries (name, email, company, message) VALUES (?, ?, ?, ?)',
    args: [name, email.toLowerCase(), company, message],
  });
  const row = await client.execute({
    sql: 'SELECT id, name, email, company, message, created_at FROM inquiries WHERE id = ?',
    args: [Number(res.lastInsertRowid)],
  });
  return row.rows[0];
}

async function listInquiries(searchQuery = '') {
  await ensureInitialized();
  const q = String(searchQuery || '').trim();
  if (!q) {
    const res = await client.execute(
      'SELECT id, name, email, company, message, created_at FROM inquiries ORDER BY created_at DESC, id DESC'
    );
    return res.rows;
  }
  const p = `%${q}%`;
  const res = await client.execute({
    sql: `SELECT id, name, email, company, message, created_at
          FROM inquiries
          WHERE name LIKE ? OR email LIKE ? OR company LIKE ? OR message LIKE ?
          ORDER BY created_at DESC, id DESC`,
    args: [p, p, p, p],
  });
  return res.rows;
}

async function deleteInquiry(id) {
  await ensureInitialized();
  const res = await client.execute({
    sql: 'DELETE FROM inquiries WHERE id = ?',
    args: [Number(id)],
  });
  return Number(res.rowsAffected) > 0;
}

async function listJobsByUser(userId, { status = '', gpuModel = '' } = {}) {
  await ensureInitialized();
  const clauses = ['user_id = ?'];
  const args = [Number(userId)];
  if (status) {
    clauses.push('status = ?');
    args.push(status);
  }
  if (gpuModel) {
    clauses.push('gpu_model = ?');
    args.push(gpuModel);
  }
  const res = await client.execute({
    sql: `SELECT id, user_id, job_name, gpu_model, gpu_count, hours_used, hourly_rate, status, created_at,
                 ROUND(gpu_count * hours_used, 2) AS total_gpu_hours,
                 ROUND(gpu_count * hours_used * hourly_rate, 2) AS estimated_cost
          FROM gpu_jobs
          WHERE ${clauses.join(' AND ')}
          ORDER BY created_at DESC, id DESC`,
    args,
  });
  return res.rows;
}

async function getUserJobSummary(userId) {
  await ensureInitialized();
  const res = await client.execute({
    sql: `SELECT
            COUNT(*) AS total_jobs,
            COALESCE(SUM(hours_used), 0) AS runtime_hours,
            COALESCE(SUM(gpu_count * hours_used), 0) AS total_gpu_hours,
            COALESCE(SUM(gpu_count * hours_used * hourly_rate), 0) AS estimated_monthly_spend,
            COALESCE(SUM(CASE WHEN status = 'Running' THEN 1 ELSE 0 END), 0) AS running_jobs,
            COALESCE(SUM(CASE WHEN status = 'Idle' THEN 1 ELSE 0 END), 0) AS idle_jobs,
            COALESCE(SUM(CASE WHEN status IN ('Running', 'Idle') THEN 1 ELSE 0 END), 0) AS active_jobs,
            COALESCE(SUM(CASE WHEN status IN ('Running', 'Idle') THEN gpu_count * hourly_rate ELSE 0 END), 0) AS active_hourly_burn,
            COALESCE(SUM(CASE WHEN status = 'Idle' THEN gpu_count * hours_used * hourly_rate ELSE 0 END), 0) AS idle_spend_at_risk
          FROM gpu_jobs WHERE user_id = ?`,
    args: [Number(userId)],
  });
  const r = res.rows[0];
  return {
    totalJobs: Number(r.total_jobs),
    runtimeHours: round2(r.runtime_hours),
    totalGpuHours: round2(r.total_gpu_hours),
    estimatedMonthlySpend: round2(r.estimated_monthly_spend),
    runningJobs: Number(r.running_jobs),
    idleJobs: Number(r.idle_jobs),
    activeJobs: Number(r.active_jobs),
    activeHourlyBurn: round2(r.active_hourly_burn),
    idleSpendAtRisk: round2(r.idle_spend_at_risk),
  };
}

async function createJob({ userId, jobName, gpuModel, gpuCount, hoursUsed, hourlyRate, status }) {
  await ensureInitialized();
  const res = await client.execute({
    sql: `INSERT INTO gpu_jobs (user_id, job_name, gpu_model, gpu_count, hours_used, hourly_rate, status)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [Number(userId), jobName, gpuModel, Number(gpuCount), Number(hoursUsed), Number(hourlyRate), status],
  });
  const row = await client.execute({
    sql: `SELECT id, user_id, job_name, gpu_model, gpu_count, hours_used, hourly_rate, status, created_at,
                 ROUND(gpu_count * hours_used, 2) AS total_gpu_hours,
                 ROUND(gpu_count * hours_used * hourly_rate, 2) AS estimated_cost
          FROM gpu_jobs WHERE id = ? AND user_id = ?`,
    args: [Number(res.lastInsertRowid), Number(userId)],
  });
  return row.rows[0];
}

async function updateJobByUser({ id, userId, status, hoursUsed, gpuCount, hourlyRate }) {
  await ensureInitialized();
  const existingRes = await client.execute({
    sql: 'SELECT id, status, hours_used, gpu_count, hourly_rate FROM gpu_jobs WHERE id = ? AND user_id = ?',
    args: [Number(id), Number(userId)],
  });
  const existing = existingRes.rows[0];
  if (!existing) return null;

  await client.execute({
    sql: 'UPDATE gpu_jobs SET status = ?, hours_used = ?, gpu_count = ?, hourly_rate = ? WHERE id = ? AND user_id = ?',
    args: [
      status !== undefined ? status : existing.status,
      hoursUsed !== undefined ? Number(hoursUsed) : existing.hours_used,
      gpuCount !== undefined ? Number(gpuCount) : existing.gpu_count,
      hourlyRate !== undefined ? Number(hourlyRate) : existing.hourly_rate,
      Number(id),
      Number(userId),
    ],
  });
  const updated = await client.execute({
    sql: `SELECT id, user_id, job_name, gpu_model, gpu_count, hours_used, hourly_rate, status, created_at,
                 ROUND(gpu_count * hours_used, 2) AS total_gpu_hours,
                 ROUND(gpu_count * hours_used * hourly_rate, 2) AS estimated_cost
          FROM gpu_jobs WHERE id = ? AND user_id = ?`,
    args: [Number(id), Number(userId)],
  });
  return updated.rows[0] || null;
}

async function deleteJobByUser(id, userId) {
  await ensureInitialized();
  const res = await client.execute({
    sql: 'DELETE FROM gpu_jobs WHERE id = ? AND user_id = ?',
    args: [Number(id), Number(userId)],
  });
  return Number(res.rowsAffected) > 0;
}

async function getPlatformStats() {
  await ensureInitialized();
  const u = await client.execute('SELECT COUNT(*) AS count FROM users');
  const i = await client.execute('SELECT COUNT(*) AS count FROM inquiries');
  const j = await client.execute(`
    SELECT
      COUNT(*) AS total_jobs,
      COALESCE(SUM(gpu_count * hours_used), 0) AS total_gpu_hours,
      COALESCE(SUM(gpu_count * hours_used * hourly_rate), 0) AS total_tracked_spend,
      COALESCE(SUM(CASE WHEN status = 'Idle' THEN gpu_count * hours_used * hourly_rate ELSE 0 END), 0) AS idle_spend
    FROM gpu_jobs
  `);
  const row = j.rows[0];
  return {
    totalUsers: Number(u.rows[0].count),
    totalInquiries: Number(i.rows[0].count),
    totalJobs: Number(row.total_jobs),
    totalGpuHours: round2(row.total_gpu_hours),
    totalTrackedSpend: round2(row.total_tracked_spend),
    idleSpend: round2(row.idle_spend),
  };
}

module.exports = {
  createUser,
  findUserByEmail,
  findUserById,
  listUsersWithStats,
  createSession,
  getSessionUser,
  deleteSession,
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
