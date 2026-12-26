'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const db = require('./db');
const {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  hashPassword,
  verifyPassword,
  generateSessionToken,
  parseCookies,
  buildSessionCookie,
  buildClearSessionCookie,
} = require('./auth');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const ALLOWED_GPU_MODELS = new Set([
  'H200',
  'H100',
  'H100 SXM',
  'A100',
  'A100 80GB',
  'A10G',
  'L4',
  'L40S',
  'T4',
]);

const ALLOWED_JOB_STATUSES = new Set(['Running', 'Idle', 'Paused', 'Completed']);
const ALLOWED_INQUIRY_STATUSES = new Set(['New', 'Reviewing', 'Approved', 'Contacted']);
const ALLOWED_CLASSIFICATIONS = new Set([
  'Idle Zombie',
  'Low-Util Stall',
  'Runaway Sweep',
  'Checkpoint Drift',
  'Nominal',
]);
const ALLOWED_SEVERITIES = new Set(['Low', 'Medium', 'High', 'Critical']);
const ALLOWED_CHECKPOINT_STATUSES = new Set(['Pending', 'Approved Terminate', 'Keep Running']);
const ALLOWED_STAGE_TYPES = new Set(['Hackathon', 'Pitch Stage', 'Demo Day', 'Conference', 'Showcase']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(express.json({ limit: '100kb' }));

// Attach authenticated user if a valid session cookie is present.
app.use((req, _res, next) => {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  req.sessionToken = token || null;
  req.user = token ? db.getSessionUser(token) : null;
  next();
});

// Serve static assets only from public/; HTML pages live in views/ so hosted CDNs cannot bypass auth guards.
const publicDir = path.join(__dirname, 'public');
const viewsDir = path.join(__dirname, 'views');
app.use('/css', express.static(path.join(publicDir, 'css')));
app.use('/js', express.static(path.join(publicDir, 'js')));
app.use('/assets', express.static(path.join(publicDir, 'assets')));

function isSecureCookie(req) {
  return IS_PROD && req.secure;
}

function requireAuthApi(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  return next();
}

function requireAdminApi(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Administrator privileges required.' });
  }
  return next();
}

function sanitizeText(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function parsePositiveId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

/* -------------------------------------------------------------------------- */
/* HTML Page Routes                                                           */
/* -------------------------------------------------------------------------- */

app.get('/', (_req, res) => {
  res.sendFile(path.join(viewsDir, 'index.html'));
});

app.get('/login', (req, res) => {
  if (req.user) {
    return res.redirect(req.user.role === 'admin' ? '/admin' : '/dashboard');
  }
  return res.sendFile(path.join(viewsDir, 'login.html'));
});

app.get('/signup', (req, res) => {
  if (req.user) {
    return res.redirect('/dashboard');
  }
  return res.sendFile(path.join(viewsDir, 'signup.html'));
});

app.get('/dashboard', (req, res) => {
  if (!req.user) {
    return res.redirect('/login?next=/dashboard');
  }
  return res.sendFile(path.join(viewsDir, 'dashboard.html'));
});

app.get('/admin', (req, res) => {
  if (!req.user) {
    return res.redirect('/login?next=/admin');
  }
  if (req.user.role !== 'admin') {
    return res
      .status(403)
      .type('html')
      .send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>403 Forbidden · EpochGate</title>
  <link rel="stylesheet" href="/css/styles.css" />
  <script src="/js/theme.js"></script>
</head>
<body class="auth-page">
  <main class="auth-card" style="text-align:center;">
    <div class="status-tag">HTTP 403 · Forbidden</div>
    <h1 style="margin:1rem 0 0.5rem;">Admin access required</h1>
    <p class="muted" style="margin-bottom:1.5rem;">Your account does not have administrator privileges for the EpochGate console.</p>
    <a class="btn btn-primary" href="/dashboard">Return to Dashboard</a>
  </main>
</body>
</html>`);
  }
  return res.sendFile(path.join(viewsDir, 'admin.html'));
});

/* -------------------------------------------------------------------------- */
/* Favicon & Auth API                                                         */
/* -------------------------------------------------------------------------- */

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="4" fill="#090a0c"/><text x="16" y="23" text-anchor="middle" font-family="monospace" font-weight="700" font-size="20" fill="#f4f4f5">6</text><rect x="14.5" y="4" width="3" height="24" fill="#090a0c" opacity="0.65"/></svg>`;

app.get('/favicon.ico', (_req, res) => {
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.status(200).send(FAVICON_SVG);
});

app.get('/api/auth/session', (req, res) => {
  return res.json({ user: req.user || null });
});

app.get('/api/auth/me', (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Not authenticated.' });
  }
  return res.json({ user: req.user });
});

app.post('/api/auth/signup', (req, res) => {
  const name = sanitizeText(req.body?.name, 80);
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (name.length < 2) {
    return res.status(400).json({ error: 'Please enter your full name (at least 2 characters).' });
  }
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
  }

  if (db.findUserByEmail(email)) {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }

  const passwordHash = hashPassword(password);
  const user = db.createUser({ name, email, passwordHash, role: 'user' });

  const token = generateSessionToken();
  db.createSession({ token, userId: user.id, ttlSeconds: SESSION_TTL_SECONDS });
  res.setHeader('Set-Cookie', buildSessionCookie(token, { secure: isSecureCookie(req) }));

  return res.status(201).json({ user });
});

app.post('/api/auth/login', (req, res) => {
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!EMAIL_RE.test(email) || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  const existing = db.findUserByEmail(email);
  if (!existing || !verifyPassword(password, existing.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }

  const token = generateSessionToken();
  db.createSession({ token, userId: existing.id, ttlSeconds: SESSION_TTL_SECONDS });
  res.setHeader('Set-Cookie', buildSessionCookie(token, { secure: isSecureCookie(req) }));

  return res.json({
    user: {
      id: existing.id,
      name: existing.name,
      email: existing.email,
      role: existing.role,
      created_at: existing.created_at,
    },
  });
});

app.post('/api/auth/logout', (req, res) => {
  if (req.sessionToken) {
    db.deleteSession(req.sessionToken);
  }
  res.setHeader('Set-Cookie', buildClearSessionCookie({ secure: isSecureCookie(req) }));
  return res.json({ ok: true });
});

/* -------------------------------------------------------------------------- */
/* Public Waitlist / Inquiry API                                              */
/* -------------------------------------------------------------------------- */

app.get('/api/health', (_req, res) => {
  return res.json({
    ok: true,
    service: 'EpochGate — GPU FinOps Engine',
    company: 'The 6th Draft',
    storage: 'SQLite',
    engineTarget: 'Python 3.14',
    nodeVersion: process.version,
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/presentations', (_req, res) => {
  return res.json({ presentations: db.listPresentations() });
});

app.post('/api/inquiries', (req, res) => {
  const name = sanitizeText(req.body?.name, 100);
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const company = sanitizeText(req.body?.company, 120);
  const message = sanitizeText(req.body?.message, 1500);

  if (name.length < 2) {
    return res.status(400).json({ error: 'Please enter your name.' });
  }
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'Please enter a valid work email.' });
  }

  const inquiry = db.createInquiry({ name, email, company, message });
  return res.status(201).json({ inquiry });
});

/* -------------------------------------------------------------------------- */
/* Protected User Workspace API (/api/jobs)                                   */
/* -------------------------------------------------------------------------- */

app.get('/api/jobs', requireAuthApi, (req, res) => {
  const statusFilter = sanitizeText(req.query?.status, 30);
  const gpuModelFilter = sanitizeText(req.query?.gpu_model, 30);

  const safeStatus = ALLOWED_JOB_STATUSES.has(statusFilter) ? statusFilter : '';
  const safeModel = ALLOWED_GPU_MODELS.has(gpuModelFilter) ? gpuModelFilter : '';

  const jobs = db.listJobsByUser(req.user.id, {
    status: safeStatus,
    gpuModel: safeModel,
  });
  const summary = db.getUserJobSummary(req.user.id);

  return res.json({ jobs, summary });
});

app.post('/api/jobs', requireAuthApi, (req, res) => {
  const jobName = sanitizeText(req.body?.job_name, 120);
  const gpuModel = sanitizeText(req.body?.gpu_model, 30);
  const status = sanitizeText(req.body?.status, 30) || 'Running';
  const gpuCount = Number(req.body?.gpu_count);
  const hoursUsed = Number(req.body?.hours_used);
  const hourlyRate = Number(req.body?.hourly_rate);

  if (jobName.length < 2) {
    return res.status(400).json({ error: 'Cluster / job name must be at least 2 characters.' });
  }
  if (!ALLOWED_GPU_MODELS.has(gpuModel)) {
    return res.status(400).json({ error: 'Please select a supported GPU model.' });
  }
  if (!ALLOWED_JOB_STATUSES.has(status)) {
    return res.status(400).json({ error: 'Invalid workload status.' });
  }
  if (!Number.isInteger(gpuCount) || gpuCount < 1 || gpuCount > 4096) {
    return res.status(400).json({ error: 'GPU count must be an integer between 1 and 4,096.' });
  }
  if (!Number.isFinite(hoursUsed) || hoursUsed < 0 || hoursUsed > 100000) {
    return res.status(400).json({ error: 'Runtime hours must be a number between 0 and 100,000.' });
  }
  if (!Number.isFinite(hourlyRate) || hourlyRate < 0 || hourlyRate > 1000) {
    return res.status(400).json({ error: 'Hourly rate must be between $0 and $1,000 per GPU.' });
  }

  const job = db.createJob({
    userId: req.user.id,
    jobName,
    gpuModel,
    gpuCount,
    hoursUsed,
    hourlyRate,
    status,
  });
  const summary = db.getUserJobSummary(req.user.id);

  return res.status(201).json({ job, summary });
});

app.patch('/api/jobs/:id', requireAuthApi, (req, res) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid job ID.' });
  }

  const payload = {};
  if (req.body?.status !== undefined) {
    const status = sanitizeText(req.body.status, 30);
    if (!ALLOWED_JOB_STATUSES.has(status)) {
      return res.status(400).json({ error: 'Invalid workload status.' });
    }
    payload.status = status;
  }
  if (req.body?.hours_used !== undefined) {
    const hoursUsed = Number(req.body.hours_used);
    if (!Number.isFinite(hoursUsed) || hoursUsed < 0 || hoursUsed > 100000) {
      return res.status(400).json({ error: 'Runtime hours must be between 0 and 100,000.' });
    }
    payload.hoursUsed = hoursUsed;
  }
  if (req.body?.gpu_count !== undefined) {
    const gpuCount = Number(req.body.gpu_count);
    if (!Number.isInteger(gpuCount) || gpuCount < 1 || gpuCount > 4096) {
      return res.status(400).json({ error: 'GPU count must be an integer between 1 and 4,096.' });
    }
    payload.gpuCount = gpuCount;
  }
  if (req.body?.hourly_rate !== undefined) {
    const hourlyRate = Number(req.body.hourly_rate);
    if (!Number.isFinite(hourlyRate) || hourlyRate < 0 || hourlyRate > 1000) {
      return res.status(400).json({ error: 'Hourly rate must be between $0 and $1,000.' });
    }
    payload.hourlyRate = hourlyRate;
  }

  if (Object.keys(payload).length === 0) {
    return res.status(400).json({ error: 'No valid fields provided for update.' });
  }

  const updated = db.updateJobByUser({ id, userId: req.user.id, ...payload });
  if (!updated) {
    return res.status(404).json({ error: 'Workload not found.' });
  }

  const summary = db.getUserJobSummary(req.user.id);
  return res.json({ job: updated, summary });
});

app.delete('/api/jobs/:id', requireAuthApi, (req, res) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid job ID.' });
  }

  const deleted = db.deleteJobByUser(id, req.user.id);
  if (!deleted) {
    return res.status(404).json({ error: 'Workload not found.' });
  }

  const summary = db.getUserJobSummary(req.user.id);
  return res.json({ ok: true, summary });
});

/* -------------------------------------------------------------------------- */
/* Admin-Only API (/api/admin/*)                                              */
/* -------------------------------------------------------------------------- */

app.get('/api/admin/stats', requireAdminApi, (_req, res) => {
  return res.json({ stats: db.getPlatformStats() });
});

app.get('/api/admin/inquiries', requireAdminApi, (req, res) => {
  const q = sanitizeText(req.query?.q, 120);
  const status = sanitizeText(req.query?.status, 30);
  const safeStatus = ALLOWED_INQUIRY_STATUSES.has(status) ? status : '';
  const inquiries = db.listInquiries(q, safeStatus);
  return res.json({ inquiries });
});

app.patch('/api/admin/inquiries/:id', requireAdminApi, (req, res) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid inquiry ID.' });
  }
  const status = sanitizeText(req.body?.status, 30);
  if (!ALLOWED_INQUIRY_STATUSES.has(status)) {
    return res.status(400).json({ error: 'Invalid inquiry status.' });
  }
  const updated = db.updateInquiryStatus(id, status);
  if (!updated) {
    return res.status(404).json({ error: 'Inquiry not found.' });
  }
  return res.json({ inquiry: updated, stats: db.getPlatformStats() });
});

app.delete('/api/admin/inquiries/:id', requireAdminApi, (req, res) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid inquiry ID.' });
  }

  const deleted = db.deleteInquiry(id);
  if (!deleted) {
    return res.status(404).json({ error: 'Inquiry not found.' });
  }

  return res.json({ ok: true, stats: db.getPlatformStats() });
});

app.get('/api/admin/users', requireAdminApi, (_req, res) => {
  const users = db.listUsersWithStats();
  return res.json({ users });
});

/* Governance Events (Stage 1 -> Stage 2 Human Checkpoint -> Stage 3 Cost) */

app.get('/api/admin/governance', requireAdminApi, (req, res) => {
  const status = sanitizeText(req.query?.status, 30);
  const safeStatus = ALLOWED_CHECKPOINT_STATUSES.has(status) ? status : '';
  return res.json({ events: db.listGovernanceEvents(safeStatus) });
});

app.post('/api/admin/governance', requireAdminApi, (req, res) => {
  const jobName = sanitizeText(req.body?.job_name, 120);
  const gpuModel = sanitizeText(req.body?.gpu_model, 30);
  const gpuCount = Number(req.body?.gpu_count);
  const classification = sanitizeText(req.body?.classification, 40) || 'Idle Zombie';
  const severity = sanitizeText(req.body?.severity, 20) || 'Medium';
  const warningMessage = sanitizeText(req.body?.warning_message, 500);
  const disruptableCost = Number(req.body?.disruptable_cost);
  const avoidableCost = Number(req.body?.avoidable_cost);

  if (jobName.length < 2) {
    return res.status(400).json({ error: 'Job name must be at least 2 characters.' });
  }
  if (!ALLOWED_GPU_MODELS.has(gpuModel)) {
    return res.status(400).json({ error: 'Invalid GPU model.' });
  }
  if (!Number.isInteger(gpuCount) || gpuCount < 1 || gpuCount > 4096) {
    return res.status(400).json({ error: 'GPU count must be an integer between 1 and 4,096.' });
  }
  if (!ALLOWED_CLASSIFICATIONS.has(classification)) {
    return res.status(400).json({ error: 'Invalid event classification.' });
  }
  if (!ALLOWED_SEVERITIES.has(severity)) {
    return res.status(400).json({ error: 'Invalid severity level.' });
  }
  if (warningMessage.length < 5) {
    return res.status(400).json({ error: 'Warning message is required.' });
  }
  if (!Number.isFinite(disruptableCost) || disruptableCost < 0 || !Number.isFinite(avoidableCost) || avoidableCost < 0) {
    return res.status(400).json({ error: 'Disruptable and avoidable costs must be non-negative numbers.' });
  }

  const event = db.createGovernanceEvent({
    jobName,
    gpuModel,
    gpuCount,
    classification,
    severity,
    warningMessage,
    disruptableCost,
    avoidableCost,
  });
  return res.status(201).json({ event, stats: db.getPlatformStats() });
});

app.patch('/api/admin/governance/:id', requireAdminApi, (req, res) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid governance event ID.' });
  }
  const decision = sanitizeText(req.body?.checkpoint_status, 30);
  if (!ALLOWED_CHECKPOINT_STATUSES.has(decision)) {
    return res.status(400).json({ error: 'Invalid human checkpoint decision.' });
  }
  const updated = db.decideGovernanceEvent(id, {
    checkpointStatus: decision,
    decidedBy: req.user.email,
  });
  if (!updated) {
    return res.status(404).json({ error: 'Governance event not found.' });
  }
  return res.json({ event: updated, stats: db.getPlatformStats() });
});

app.delete('/api/admin/governance/:id', requireAdminApi, (req, res) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid governance event ID.' });
  }
  const deleted = db.deleteGovernanceEvent(id);
  if (!deleted) {
    return res.status(404).json({ error: 'Governance event not found.' });
  }
  return res.json({ ok: true, stats: db.getPlatformStats() });
});

/* Presentations / Hackathons / Pitch Stages CRUD */

app.get('/api/admin/presentations', requireAdminApi, (_req, res) => {
  return res.json({ presentations: db.listPresentations() });
});

app.post('/api/admin/presentations', requireAdminApi, (req, res) => {
  const stageType = sanitizeText(req.body?.stage_type, 30) || 'Hackathon';
  const eventName = sanitizeText(req.body?.event_name, 140);
  const dateLabel = sanitizeText(req.body?.date_label, 60);
  const location = sanitizeText(req.body?.location, 120);
  const summary = sanitizeText(req.body?.summary, 600);
  const statusBadge = sanitizeText(req.body?.status_badge, 40) || 'Presented';
  const sortOrder = Number(req.body?.sort_order) || 0;

  if (!ALLOWED_STAGE_TYPES.has(stageType)) {
    return res.status(400).json({ error: 'Invalid stage type.' });
  }
  if (eventName.length < 2) {
    return res.status(400).json({ error: 'Event name must be at least 2 characters.' });
  }

  const presentation = db.createPresentation({
    stageType,
    eventName,
    dateLabel,
    location,
    summary,
    statusBadge,
    sortOrder,
  });
  return res.status(201).json({ presentation, stats: db.getPlatformStats() });
});

app.patch('/api/admin/presentations/:id', requireAdminApi, (req, res) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid presentation ID.' });
  }
  const payload = {};
  if (req.body?.stage_type !== undefined) {
    const stageType = sanitizeText(req.body.stage_type, 30);
    if (!ALLOWED_STAGE_TYPES.has(stageType)) {
      return res.status(400).json({ error: 'Invalid stage type.' });
    }
    payload.stageType = stageType;
  }
  if (req.body?.event_name !== undefined) {
    const eventName = sanitizeText(req.body.event_name, 140);
    if (eventName.length < 2) {
      return res.status(400).json({ error: 'Event name must be at least 2 characters.' });
    }
    payload.eventName = eventName;
  }
  if (req.body?.date_label !== undefined) payload.dateLabel = sanitizeText(req.body.date_label, 60);
  if (req.body?.location !== undefined) payload.location = sanitizeText(req.body.location, 120);
  if (req.body?.summary !== undefined) payload.summary = sanitizeText(req.body.summary, 600);
  if (req.body?.status_badge !== undefined) payload.statusBadge = sanitizeText(req.body.status_badge, 40);
  if (req.body?.sort_order !== undefined) payload.sortOrder = Number(req.body.sort_order) || 0;

  const updated = db.updatePresentation(id, payload);
  if (!updated) {
    return res.status(404).json({ error: 'Presentation entry not found.' });
  }
  return res.json({ presentation: updated, stats: db.getPlatformStats() });
});

app.delete('/api/admin/presentations/:id', requireAdminApi, (req, res) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid presentation ID.' });
  }
  const deleted = db.deletePresentation(id);
  if (!deleted) {
    return res.status(404).json({ error: 'Presentation entry not found.' });
  }
  return res.json({ ok: true, stats: db.getPlatformStats() });
});

/* Admin Code Viewer & Tech Stack (Python 3.14) + System Diagnostics */

function readSafeFile(relPath, fallback) {
  try {
    return fs.readFileSync(path.join(__dirname, relPath), 'utf8');
  } catch {
    return fallback;
  }
}

app.get('/api/admin/code', requireAdminApi, (_req, res) => {
  const pythonEngine = readSafeFile(
    path.join('engine', 'governance_engine.py'),
    '# engine/governance_engine.py not found in bundle.'
  );
  const vercelConfig = readSafeFile('vercel.json', '{}');
  const pkgJson = readSafeFile('package.json', '{}');
  const schemaSnippet = [
    '-- EpochGate SQLite Schema (epochgate.sqlite)',
    'users              (id, name, email UNIQUE, password_hash, role, created_at)',
    'inquiries          (id, name, email, company, message, status, created_at)',
    'gpu_jobs           (id, user_id FK, job_name, gpu_model, gpu_count, hours_used, hourly_rate, status, created_at)',
    'sessions           (id, token_hash UNIQUE, user_id FK, expires_at, created_at)',
    'governance_events  (id, job_name, gpu_model, gpu_count, classification, severity, warning_message, checkpoint_status, disruptable_cost, avoidable_cost, decided_by, decided_at, created_at)',
    'presentations      (id, stage_type, event_name, date_label, location, summary, status_badge, sort_order, created_at)',
  ].join('\n');

  return res.json({
    techStack: [
      { layer: 'Core Governance Engine', tech: 'Python 3.14', detail: 'Event classification, Human Checkpoint rules, Disruptable vs. Avoidable cost engine (engine/governance_engine.py)' },
      { layer: 'Database Storage', tech: 'SQLite', detail: 'Local SQLite via node:sqlite + Python sqlite3 schema parity (parameterized queries, WAL safe fallback)' },
      { layer: 'Deployment Target', tech: 'Vercel Serverless', detail: 'api/index.js + vercel.json zero-error routing, static public/ assets, bundled views/ and engine/' },
      { layer: 'Web Bridge Runtime', tech: `Node.js ${process.version}`, detail: 'Express 5 HTTP server, scrypt password hashing, HTTP-only session cookies' },
      { layer: 'Frontend UI', tech: 'HTML5 / Vanilla CSS / JS', detail: 'Zero-build neon stencil design system with persistent dark/light theme' },
      { layer: 'Source & CI/CD', tech: 'GitHub → Vercel', detail: 'Automatic build & deploy on push to main branch' },
    ],
    files: [
      { id: 'python', label: 'engine/governance_engine.py', language: 'Python 3.14', content: pythonEngine },
      { id: 'vercel', label: 'vercel.json', language: 'JSON', content: vercelConfig },
      { id: 'package', label: 'package.json', language: 'JSON', content: pkgJson },
      { id: 'schema', label: 'epochgate.sqlite schema', language: 'SQL', content: schemaSnippet },
    ],
  });
});

app.get('/api/admin/system', requireAdminApi, (_req, res) => {
  const dbDiag = db.getDatabaseDiagnostics();
  const usingDefaultAdminCreds =
    reqEmailMatchesDefault(reqUserFromContext(_req)) && !process.env.ADMIN_PASSWORD;

  return res.json({
    service: 'EpochGate — GPU FinOps Engine',
    company: 'The 6th Draft',
    founder: 'Aditya Kiran .V (Solo Founder)',
    engineTechStack: 'Python 3.14',
    webRuntime: `Node.js ${process.version}`,
    vercelDetected: Boolean(process.env.VERCEL),
    vercelRegion: process.env.VERCEL_REGION || 'local',
    nodeEnv: process.env.NODE_ENV || 'development',
    uptimeSeconds: Math.floor(process.uptime()),
    database: dbDiag,
    usingDefaultAdminPassword: Boolean(usingDefaultAdminCreds),
    envConfigured: {
      ADMIN_EMAIL: Boolean(process.env.ADMIN_EMAIL),
      ADMIN_PASSWORD: Boolean(process.env.ADMIN_PASSWORD),
      DATABASE_PATH: Boolean(process.env.DATABASE_PATH),
    },
  });
});

function reqUserFromContext(req) {
  return req && req.user ? req.user : null;
}

function reqEmailMatchesDefault(user) {
  return Boolean(user && String(user.email).toLowerCase() === 'admin@the6thdraft.com');
}

/* Admin Self-Service Credential Update (Email + Name + Password) */

app.post('/api/admin/account', requireAdminApi, (req, res) => {
  const currentPassword = typeof req.body?.current_password === 'string' ? req.body.current_password : '';
  const newName = sanitizeText(req.body?.name, 80);
  const newEmail = sanitizeText(req.body?.email, 160).toLowerCase();
  const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';

  const existing = db.findUserWithHashById(req.user.id);
  if (!existing || !verifyPassword(currentPassword, existing.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }
  if (!EMAIL_RE.test(newEmail)) {
    return res.status(400).json({ error: 'Please enter a valid admin email address.' });
  }
  if (newName.length < 2) {
    return res.status(400).json({ error: 'Display name must be at least 2 characters.' });
  }

  const emailOwner = db.findUserByEmail(newEmail);
  if (emailOwner && emailOwner.id !== req.user.id) {
    return res.status(409).json({ error: 'Another account is already using that email address.' });
  }

  let nextHash;
  if (newPassword) {
    if (newPassword.length < 8 || newPassword.length > 128) {
      return res.status(400).json({ error: 'New password must be between 8 and 128 characters.' });
    }
    nextHash = hashPassword(newPassword);
  }

  const updated = db.updateUserCredentials({
    id: req.user.id,
    name: newName,
    email: newEmail,
    passwordHash: nextHash,
  });

  if (nextHash) {
    db.deleteUserSessionsExcept(req.user.id, req.sessionToken);
  }

  return res.json({
    ok: true,
    user: updated,
    message: nextHash
      ? 'Admin email, name, and password updated in SQLite. Other sessions were revoked.'
      : 'Admin email and name updated in SQLite.',
  });
});

/* -------------------------------------------------------------------------- */
/* Error Handling                                                             */
/* -------------------------------------------------------------------------- */

app.use('/api', (_req, res) => {
  return res.status(404).json({ error: 'API endpoint not found.' });
});

app.use((err, _req, res, _next) => {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }
  console.error('[EpochGate] Server error:', err);
  return res.status(500).json({ error: 'Internal server error.' });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`EpochGate (The 6th Draft) running at http://localhost:${PORT}`);
    console.log(`SQLite database: ${db.DB_PATH}`);
  });
}

module.exports = app;
