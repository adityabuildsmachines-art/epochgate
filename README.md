# EpochGate — The 6th Draft

**EpochGate (GPU FinOps Engine)** is built by **The 6th Draft** (**Solo Founder: Aditya Kiran .V**).

It implements a deterministic **3-stage Governance Architecture** backed by **SQLite**, with a **Python 3.14** core engine reference module (`engine/governance_engine.py`), a founder **Admin Console** (`/admin`), **Early Access** request queue, editable **Hackathon & Pitch Stage** presentations, and zero-error **Vercel** deployment configuration.

## Architecture & Highlights

- **Company & Solo Founder**: **The 6th Draft** — Solo Founder: **Aditya Kiran .V**
- **Product**: **EpochGate** (*GPU FinOps Engine*)
- **3-Stage Governance Architecture**:
  1. **Warning & Event Classification** — Flags anomalies (`Idle Zombie`, `Low-Util Stall`, `Runaway Sweep`, `Checkpoint Drift`)
  2. **Human Checkpoint** — Operator explicitly chooses **Approve Terminate** or **Keep Running**
  3. **Disruptable vs. Avoidable Cost** — Separates checkpoint-sensitive disruptable spend from reclaimable avoidable waste
- **Commercial Model**: Divided hybrid pricing — **Monthly Base Fee + Savings Share %**
- **Design**: Neon electric emerald (`#00f5a0`) & cyan (`#00d9f5`) **The 6th Draft** logo background over obsidian dark mode (with persistent Dark/Light toggle)
- **Database Storage**: **SQLite** (`epochgate.sqlite` locally / `/tmp/epochgate.sqlite` on Vercel serverless)

## Stack

- **Core Governance Engine (Reference Module)**: **Python 3.14** (`engine/governance_engine.py`, zero third-party deps, `sqlite3` schema parity)
- **Web Server / Vercel Serverless Bridge**: Node.js `>= 22.5` (`node:sqlite` + `node:crypto` `scrypt`) + Express 5 (`server.js`, `api/index.js`)
- **Frontend**: Vanilla HTML5, CSS3, JavaScript (zero build step)
- **Hosting**: Vercel (`vercel.json` bundles `views/**` and `engine/**` and serves static assets from `public/`)

## Quick Start (Local)

```bash
npm install
npm start
```

Open `http://localhost:3000`.

## Founder Admin Console (`/admin`)

Six integrated tabs:
1. **Early Access Queue** — Search, filter by status (`New`, `Reviewing`, `Approved`, `Contacted`), update status inline, or delete
2. **Governance Checkpoints** — Review Stage 1 warnings, execute Stage 2 human checkpoints (`Terminate` / `Keep Running`), inspect Stage 3 Disruptable vs. Avoidable cost, or queue new events
3. **Presentations (About)** — Add, edit, or remove **Hackathon & Pitch Stage** entries shown live on the public homepage (`/`)
4. **Registered Users** — View all registered accounts and spend totals (password hashes excluded)
5. **Code & Tech Stack (Python 3.14)** — Live stack matrix, runtime/SQLite diagnostics, source inspector (`engine/governance_engine.py`, `vercel.json`, `package.json`, SQLite schema) with copy button, and Vercel checklist
6. **Admin Credentials** — Update your own founder **display name, email, and password** directly in SQLite (salted `scrypt` + session revocation)

## Default Admin Credentials & Vercel Environment Variables

On first startup, `db.js` idempotently seeds one admin account (override in Vercel Environment Variables before going live):

| Variable | Local Default |
| :--- | :--- |
| `ADMIN_NAME` | `Aditya Kiran .V` |
| `ADMIN_EMAIL` | `admin@the6thdraft.com` |
| `ADMIN_PASSWORD` | `EpochAdmin!2026` *(change immediately in production)* |

## Deploy to Vercel (Zero-Error Setup)

1. Import this GitHub repository at [vercel.com/new](https://vercel.com/new).
2. In **Project Settings → General**, set **Node.js Version** to **22.x** (required for built-in `node:sqlite`).
3. In **Project Settings → Environment Variables**, add:
   - `NODE_ENV` = `production`
   - `ADMIN_NAME` = `Aditya Kiran .V`
   - `ADMIN_EMAIL` = your chosen email
   - `ADMIN_PASSWORD` = your chosen strong password
4. Click **Deploy** and verify `GET /api/health` returns `{"ok": true, ...}`.

> **Note on SQLite persistence on Vercel:** Serverless functions have an ephemeral filesystem, so `/tmp/epochgate.sqlite` resets across cold starts unless paired with a hosted libSQL/SQLite service such as Turso (see `db.turso.example.js`). For always-on local disk SQLite, deploy unmodified on Render, Railway, or Fly.io with `DATABASE_PATH=/data/epochgate.sqlite`.

## SQLite Tables (`epochgate.sqlite`)

- `users` — accounts & roles (`user`, `admin`)
- `inquiries` — Early Access waitlist submissions with status workflow
- `gpu_jobs` — authenticated workspace GPU workloads
- `sessions` — SHA-256 hashed HTTP-only session tokens
- `governance_events` — Stage 1 warning/classification, Stage 2 human checkpoint, Stage 3 disruptable vs. avoidable cost
- `presentations` — editable Hackathon & Pitch Stage cards displayed in the About section
