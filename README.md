# Somaliland MoT&RD — eLicence Portal

Ministry of Transport & Roads Development — digital license application system.

## Stack
- **Frontend**: HTML, CSS, vanilla JavaScript
- **Backend**: Python + Flask
- **Database**: Turso (hosted SQLite) when `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` are set; local SQLite file otherwise

## Project Structure

```
mot-project/
├── server.py           ← Flask backend (run this)
├── ai.py               ← AI layer: chat, grade helper, admin review
├── requirements.txt    ← Python dependencies
├── mot_database.db     ← SQLite DB (auto-created on first run)
│
├── index.html          ← Landing page
├── login.html          ← Citizen/staff login
├── signup.html         ← New citizen registration
├── dashboard.html      ← Main app (citizen + admin)
│
├── css/
│   ├── styles.css
│   └── ai.css
└── js/
    ├── ai.js           ← Chat widget, grade helper, admin AI cards
    ├── auth.js         ← Auth calls → /api/auth/*
    └── app.js          ← App calls  → /api/applications/* and /api/admin/*
```

## AI features

| Feature | Who | What it does |
|---|---|---|
| **Chat assistant** (green "Ask AI" button) | Citizens, admins | Answers questions about grades, fees, how to apply, payment and the user's own application status. Conversation is saved per user and can be cleared. |
| **Grade helper** (New Application form) | Citizens | Describe the vehicle ("school minibus") and get a suggested grade and fee, then select it with one click. |
| **AI review** (application detail) | Admins | Automated checks: age vs grade, duplicate name + date of birth, name vs account name, contact length, odd names. Flags are shown; the admin still decides. |
| **AI insights** (admin home) | Admins | Queue summary and in-review applications with serious flags. |

**Two modes, automatic:**
- **Built-in mode** (default): no key needed. Rules and the portal's own data answer questions (English).
- **Claude mode**: set `ANTHROPIC_API_KEY` before starting the server. Chat and review summaries are then written by Claude, grounded in the fee table, the process and the user's own applications, and it can reply in Somali. Optional: `MOT_AI_MODEL` (default `claude-sonnet-5-5`). If the API fails, the portal falls back to built-in mode.

```bash
export ANTHROPIC_API_KEY=sk-ant-...   # optional
python server.py
```

Notes: the key stays on the server and is never sent to the browser. The AI cannot submit, pay, approve or reject anything. Minimum ages in `ai.py` (`MIN_AGE`) are placeholders; set them to the ministry's actual rules. Run `pytest` for the tests (AI tests included).

## Database (Turso, for deployment)
Locally the app uses a SQLite file automatically. On a host with an ephemeral
disk (e.g. Render free), set these environment variables so data persists:

- `TURSO_DATABASE_URL` — e.g. `libsql://mot-elicence-yourorg.turso.io`
- `TURSO_AUTH_TOKEN` — database auth token from Turso (secret, server-side only)
- `MOT_ADMIN_PASSWORD` — admin password seeded on first run (never use the default in public)

Tables and the admin user are created automatically on first start.

## Setup & Run

### 1. Install Python dependencies
```bash
pip install -r requirements.txt
```

### 2. Start the server
```bash
python server.py
```

### 3. Open the app
Visit: **http://localhost:5000**

The server also serves the frontend — no separate static server needed.

---

## Default Accounts

| Role  | Email               | Password  |
|-------|---------------------|-----------|
| Admin | admin@mot.gov.sl    | admin123  |

Citizens register via the Sign Up page.

---

## API Endpoints

### Auth
| Method | Endpoint              | Description        |
|--------|-----------------------|--------------------|
| POST   | /api/auth/register    | Register citizen   |
| POST   | /api/auth/login       | Login              |
| POST   | /api/auth/logout      | Logout             |
| GET    | /api/auth/me          | Get current user   |

### Applications (citizen)
| Method | Endpoint                        | Description             |
|--------|---------------------------------|-------------------------|
| POST   | /api/applications               | Submit new application  |
| GET    | /api/applications/mine          | My applications         |
| POST   | /api/applications/:id/pay       | Process payment         |

### Admin
| Method | Endpoint                              | Description           |
|--------|---------------------------------------|-----------------------|
| GET    | /api/admin/applications               | All applications      |
| POST   | /api/admin/applications/:id/approve   | Approve application   |
| POST   | /api/admin/applications/:id/reject    | Reject application    |
| GET    | /api/admin/stats                      | Dashboard stats       |

### Workflow (enforced on the server)
`Pending Payment` → (citizen pays) → `In Review` → (admin approves) → `Active`. Reject is allowed from Pending Payment or In Review.
Payment never issues a license, and approval requires payment. `GET /api/applications/:id` returns one record (owner or admin).

### Tests
`pip install pytest && pytest` (backend). `tests/ui_smoke.py` is a Playwright browser check.
Run with `FLASK_DEBUG=1 python server.py` only on your own machine.

### Authentication
All `/api/` routes (except login/register) require the header:
```
X-Session-Token: <token>
```
The token is returned on login/register and stored in browser `localStorage`.


### AI (all require login; review and insights require admin)
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /api/ai/status | `llm` or `local` mode |
| POST | /api/ai/chat | `{message}` → `{reply, mode}` |
| GET / DELETE | /api/ai/history | Read or clear own chat history |
| POST | /api/ai/recommend-grade | `{description}` → suggested grade |
| GET | /api/ai/review/<id> | Admin: flags and summary for an application |
| GET | /api/ai/admin/insights | Admin: queue summary and applications needing attention |
