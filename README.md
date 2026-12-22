# EpochGate — The 6th Draft

Full-stack GPU FinOps Engine web application (**Validation Phase · In Progress**) for **The 6th Draft**, backed by SQLite with zero-bloat architecture and ready for Vercel deployment.

## Stack

- **Runtime**: Node.js `>= 22.5` (tested on `v22.23.5`) using built-in `node:sqlite` (`DatabaseSync`) and `node:crypto` (`scrypt`)
- **Backend**: Express 5 (`server.js`) — single npm dependency
- **Database**: Local SQLite (`epochgate.sqlite`), auto-initialized and seeded on startup via isolated `db.js`
- **Frontend**: Vanilla HTML, CSS, and JavaScript with persistent Dark/Light Mode (`localStorage`)

## Quick Start (Local)

```bash
npm install
npm start
```

Open `http://localhost:3000`.

For auto-reload during development:

```bash
npm run dev
```

## Deploy to Vercel (Public Website)

This repository includes [vercel.json](vercel.json), the serverless entrypoint [api/index.js](api/index.js), and [.env.example](.env.example).

1. Go to [vercel.com/new](https://vercel.com/new) and import this GitHub repository.
2. In **Project Settings → General**, set **Node.js Version** to **22.x** (required for built-in `node:sqlite`).
3. In **Project Settings → Environment Variables**, configure:
   - `NODE_ENV` = `production`
   - `ADMIN_EMAIL` = your admin email
   - `ADMIN_PASSWORD` = a strong unique password *(do not use the local dev default publicly)*
   - `ADMIN_NAME` = `The 6th Draft Admin`
4. Click **Deploy**. Vercel routes static assets (`/css/*`, `/js/*`, `/assets/*`) directly from `public/` and routes all HTML pages (`/`, `/login`, `/signup`, `/dashboard`, `/admin`) and `/api/*` endpoints through `api/index.js` so auth guards remain enforced.

### Persistent Hosted Database (Recommended for Production)

> **Important:** Vercel serverless functions have an **ephemeral filesystem**. When `VERCEL=1` is detected, `db.js` writes to `/tmp/epochgate.sqlite` so the app boots cleanly for demos, but data resets across cold starts.

For persistent production storage with minimal changes, swap `db.js` to a hosted database:

- **Option A — Turso (libSQL, identical SQLite SQL)** *(recommended)*:
  1. Create a database at [turso.tech](https://turso.tech) and copy `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
  2. Run `npm install @libsql/client`.
  3. Add `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` to Vercel Environment Variables.
  4. Replace `db.js` with the provided reference adapter [db.turso.example.js](db.turso.example.js) and add `await` to the `db.*` calls in `server.js` (making those handlers `async`).
- **Option B — Neon / Vercel Postgres**:
  Swap the queries inside `db.js` to use `@neondatabase/serverless` or `pg` with the same 4-table schema (`users`, `inquiries`, `gpu_jobs`, `sessions`).
- **Option C — Persistent-Disk Node Host (zero code changes)**:
  Deploy the existing `db.js` unmodified on Render, Railway, or Fly.io with a mounted persistent volume and set `DATABASE_PATH=/data/epochgate.sqlite`.

## Seeded Admin Credentials

On first startup, `db.js` idempotently seeds one administrator account (override via `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `ADMIN_NAME` environment variables before starting):

| Field | Local Default |
| :--- | :--- |
| Email | `admin@the6thdraft.com` |
| Password | `EpochAdmin!2026` |
| Role | `admin` |

## Pages & Routes

| Route | Access | Purpose |
| :--- | :--- | :--- |
| `/` | Public | Showcase, core capabilities, interactive GPU cost estimator, and waitlist form (`inquiries` table) |
| `/login` | Public | Sign in with salted `scrypt` verification and HTTP-only session cookie |
| `/signup` | Public | Create a standard `user` account |
| `/dashboard` | Authenticated | Log GPU workloads, filter, edit status inline, delete jobs, view live KPI cards |
| `/admin` | `admin` only | Platform stats, search/delete waitlist inquiries, inspect registered users |

## SQLite Schema (`epochgate.sqlite`)

All SQL queries are isolated in `db.js` using parameterized `?` placeholders:

- `users`: `id`, `name`, `email` (`UNIQUE`), `password_hash`, `role`, `created_at`
- `inquiries`: `id`, `name`, `email`, `company`, `message`, `created_at`
- `gpu_jobs`: `id`, `user_id` (FK), `job_name`, `gpu_model`, `gpu_count`, `hours_used`, `hourly_rate`, `status`, `created_at`
- `sessions`: `id`, `token_hash` (`UNIQUE`), `user_id` (FK), `expires_at`, `created_at`

## Logo Blending

`public/assets/THE_6TH_DRAFT.jpeg` is used unmodified across the navbar, footer, and auth headers:
- **Light Mode**: `mix-blend-mode: multiply;` removes the white JPEG background seamlessly.
- **Dark Mode**: `filter: invert(1); mix-blend-mode: screen;` renders the black stencil mark in crisp white on dark surfaces.
