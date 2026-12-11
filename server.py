"""
Somaliland MoT&RD — eLicence Backend
Flask + SQLite  |  Run: python server.py
"""

import sqlite3
import hashlib
import secrets
import os
from datetime import datetime
from flask import Flask, request, jsonify, send_from_directory, g, abort
from flask_cors import CORS
from db import connect_db, using_turso

# ── App Setup ────────────────────────────────────────────────────────────────

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH  = os.path.join(BASE_DIR, 'mot_database.db')

app = Flask(__name__, static_folder=None)   # files served only via the allowlist below
CORS(app)

# Single source of truth for fees and workflow states
FEES = {'A': 15, 'B': 50, 'C': 80, 'D': 70, 'E': 100, 'F': 120}
PENDING, REVIEW, ACTIVE, REJECTED = 'Pending Payment', 'In Review', 'Active', 'Rejected'
# Only these files/folders are web-served (never server.py or the .db file)
PUBLIC_PAGES = {'index.html', 'login.html', 'signup.html', 'dashboard.html', '404.html'}
PUBLIC_DIRS  = ('css/', 'js/', 'assets/')

# ── Database ─────────────────────────────────────────────────────────────────

def get_db():
    if 'db' not in g:
        g.db = connect_db(DB_PATH)   # Turso if env vars set, else local SQLite
        if not using_turso():
            g.db.execute("PRAGMA journal_mode=WAL")
    return g.db

@app.teardown_appcontext
def close_db(e=None):
    db = g.pop('db', None)
    if db:
        db.close()

def init_db():
    """Create tables and seed admin user on first run."""
    with connect_db(DB_PATH) as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS users (
                id          TEXT PRIMARY KEY,
                name        TEXT NOT NULL,
                email       TEXT NOT NULL UNIQUE,
                password    TEXT NOT NULL,
                role        TEXT NOT NULL DEFAULT 'citizen',
                created_at  TEXT DEFAULT CURRENT_TIMESTAMP
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS applications (
                id              TEXT PRIMARY KEY,
                user_id         TEXT NOT NULL,
                applicant_name  TEXT NOT NULL,
                full_name       TEXT NOT NULL,
                mother_name     TEXT,
                dob             TEXT,
                pob             TEXT,
                village         TEXT,
                contact         TEXT,
                grade           TEXT NOT NULL,
                status          TEXT NOT NULL DEFAULT 'Pending Payment',
                payment_method  TEXT,
                paid_date       TEXT,
                date_applied    TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id)
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS sessions (
                token      TEXT PRIMARY KEY,
                user_id    TEXT NOT NULL,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
        """)

        db.execute("""
            CREATE TABLE IF NOT EXISTS ai_messages (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id    TEXT NOT NULL,
                role       TEXT NOT NULL,
                content    TEXT NOT NULL,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
        """)

        # Seed admin if not exists
        admin_exists = db.execute(
            "SELECT 1 FROM users WHERE email = ?", ('admin@mot.gov.sl',)
        ).fetchone()

        if not admin_exists:
            db.execute(
                "INSERT INTO users (id, name, email, password, role) VALUES (?,?,?,?,?)",
                ('ADMIN_001', 'System Administrator', 'admin@mot.gov.sl',
                 hash_password(os.environ.get('MOT_ADMIN_PASSWORD', 'admin123')), 'admin')
            )
        db.commit()
    print("✅  Database ready: " + ("Turso (remote)" if using_turso() else DB_PATH))

# ── Helpers ───────────────────────────────────────────────────────────────────

def hash_password(pw: str) -> str:
    return hashlib.sha256(pw.encode()).hexdigest()

def generate_id(prefix: str) -> str:
    return f"{prefix}-{secrets.token_hex(3).upper()}"

def row_to_dict(row) -> dict:
    return dict(row) if row else None

def app_to_dict(row) -> dict:
    """Application row + derived fee/receipt (derived, so no schema change)."""
    d = dict(row)
    d['fee'] = FEES.get(d['grade'], 50)
    d['receipt'] = 'RCP-' + d['id'].split('-')[-1] if d.get('paid_date') else None
    return d

def body() -> dict:
    return request.get_json(silent=True) or {}

def get_user_by_token(token: str):
    db = get_db()
    row = db.execute(
        "SELECT u.* FROM users u JOIN sessions s ON u.id = s.user_id WHERE s.token = ?",
        (token,)
    ).fetchone()
    return row_to_dict(row)

def require_auth():
    token = request.headers.get('X-Session-Token')
    if not token:
        return None, jsonify({'error': 'Not authenticated'}), 401
    user = get_user_by_token(token)
    if not user:
        return None, jsonify({'error': 'Session expired'}), 401
    return user, None, None

def require_admin():
    user, err_response, status = require_auth()
    if err_response:
        return None, err_response, status
    if user['role'] != 'admin':
        return None, jsonify({'error': 'Admin access required'}), 403
    return user, None, None

# ── Auth Routes ───────────────────────────────────────────────────────────────

@app.route('/api/auth/register', methods=['POST'])
def register():
    data = body()
    name     = (data.get('name') or '').strip()
    email    = (data.get('email') or '').strip().lower()
    password = (data.get('password') or '').strip()

    if not name or not email or not password:
        return jsonify({'error': 'All fields are required'}), 400
    if len(password) < 6:
        return jsonify({'error': 'Password must be at least 6 characters'}), 400

    db = get_db()
    existing = db.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
    if existing:
        return jsonify({'error': 'Email already registered'}), 409

    user_id = generate_id('USER')
    db.execute(
        "INSERT INTO users (id, name, email, password, role) VALUES (?,?,?,?,?)",
        (user_id, name, email, hash_password(password), 'citizen')
    )
    db.commit()

    # Auto-login: create session
    token = secrets.token_hex(32)
    db.execute("INSERT INTO sessions (token, user_id) VALUES (?,?)", (token, user_id))
    db.commit()

    return jsonify({
        'token': token,
        'user': {'id': user_id, 'name': name, 'email': email, 'role': 'citizen'}
    }), 201


@app.route('/api/auth/login', methods=['POST'])
def login():
    data     = body()
    email    = (data.get('email') or '').strip().lower()
    password = (data.get('password') or '').strip()

    db   = get_db()
    user = db.execute(
        "SELECT * FROM users WHERE email = ? AND password = ?",
        (email, hash_password(password))
    ).fetchone()

    if not user:
        return jsonify({'error': 'Invalid email or password'}), 401

    token = secrets.token_hex(32)
    db.execute("INSERT INTO sessions (token, user_id) VALUES (?,?)", (token, user['id']))
    db.commit()

    u = row_to_dict(user)
    u.pop('password', None)   # never send password to client
    return jsonify({'token': token, 'user': u})


@app.route('/api/auth/logout', methods=['POST'])
def logout():
    token = request.headers.get('X-Session-Token')
    if token:
        get_db().execute("DELETE FROM sessions WHERE token = ?", (token,))
        get_db().commit()
    return jsonify({'ok': True})


@app.route('/api/auth/me', methods=['GET'])
def me():
    user, err, status = require_auth()
    if err:
        return err, status
    user.pop('password', None)
    return jsonify({'user': user})

# ── Application Routes ────────────────────────────────────────────────────────

@app.route('/api/applications', methods=['POST'])
def submit_application():
    user, err, status = require_auth()
    if err:
        return err, status

    data = body()
    required = ['grade', 'fullName', 'motherName', 'dob', 'pob', 'village', 'contact']
    for field in required:
        if not str(data.get(field) or '').strip():
            return jsonify({'error': f'Missing required field: {field}'}), 400
    if not data.get('medicalCheck') or not data.get('certify'):
        return jsonify({'error': 'Medical check and certification must be confirmed'}), 400

    app_id = generate_id('APP')
    grade  = str(data['grade']).strip().upper()
    if grade not in FEES:
        return jsonify({'error': 'Invalid license grade'}), 400

    db = get_db()
    db.execute("""
        INSERT INTO applications
            (id, user_id, applicant_name, full_name, mother_name, dob, pob, village, contact, grade, status)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)
    """, (
        app_id,
        user['id'],
        user['name'],
        data.get('fullName', ''),
        data.get('motherName', ''),
        data.get('dob', ''),
        data.get('pob', ''),
        data.get('village', ''),
        data.get('contact', ''),
        grade,
        PENDING
    ))
    db.commit()

    return jsonify({
        'id':     app_id,
        'grade':  grade,
        'fee':    FEES[grade],
        'status': 'Pending Payment',
        'applicant_name': user['name']
    }), 201


@app.route('/api/applications/mine', methods=['GET'])
def my_applications():
    user, err, status = require_auth()
    if err:
        return err, status

    rows = get_db().execute(
        "SELECT * FROM applications WHERE user_id = ? ORDER BY date_applied DESC",
        (user['id'],)
    ).fetchall()
    return jsonify({'applications': [app_to_dict(r) for r in rows]})


@app.route('/api/applications/<app_id>', methods=['GET'])
def get_application(app_id):
    user, err, status = require_auth()
    if err:
        return err, status
    row = get_db().execute("SELECT * FROM applications WHERE id = ?", (app_id,)).fetchone()
    # Same 404 for "missing" and "not yours" so IDs can't be probed
    if not row or (user['role'] != 'admin' and row['user_id'] != user['id']):
        return jsonify({'error': 'Application not found'}), 404
    return jsonify({'application': app_to_dict(row)})


@app.route('/api/applications/<app_id>/pay', methods=['POST'])
def pay_application(app_id):
    user, err, status = require_auth()
    if err:
        return err, status

    data   = body()
    method = data.get('method', 'Card')

    db  = get_db()
    row = db.execute(
        "SELECT * FROM applications WHERE id = ? AND user_id = ?",
        (app_id, user['id'])
    ).fetchone()

    if not row:
        return jsonify({'error': 'Application not found'}), 404
    if row['status'] != PENDING:
        msg = 'Already paid' if row['paid_date'] else f"Cannot pay an application that is {row['status']}"
        return jsonify({'error': msg}), 409

    # Payment only moves the application to review; an admin must approve it.
    # NOTE: no real gateway exists yet - this records the payment as submitted.
    cur = db.execute("""
        UPDATE applications SET status = ?, payment_method = ?, paid_date = ?
        WHERE id = ? AND status = ?
    """, (REVIEW, method, datetime.now().strftime('%d/%m/%Y'), app_id, PENDING))
    db.commit()
    if cur.rowcount == 0:
        return jsonify({'error': 'Already paid'}), 409
    return jsonify({'ok': True, 'receipt': 'RCP-' + app_id.split('-')[-1], 'appId': app_id, 'status': REVIEW})


# ── Admin Routes ──────────────────────────────────────────────────────────────

@app.route('/api/admin/applications', methods=['GET'])
def admin_applications():
    user, err, status = require_admin()
    if err:
        return err, status

    rows = get_db().execute(
        "SELECT * FROM applications ORDER BY date_applied DESC"
    ).fetchall()
    return jsonify({'applications': [app_to_dict(r) for r in rows]})


@app.route('/api/admin/applications/<app_id>/approve', methods=['POST'])
def admin_approve(app_id):
    user, err, status = require_admin()
    if err:
        return err, status

    db  = get_db()
    row = db.execute("SELECT status FROM applications WHERE id = ?", (app_id,)).fetchone()
    if not row:
        return jsonify({'error': 'Application not found'}), 404
    if row['status'] != REVIEW:
        why = 'payment has not been made' if row['status'] == PENDING else f"it is already {row['status']}"
        return jsonify({'error': f'Cannot approve: {why}'}), 409

    db.execute("UPDATE applications SET status = ? WHERE id = ?", (ACTIVE, app_id))
    db.commit()
    return jsonify({'ok': True, 'appId': app_id})


@app.route('/api/admin/applications/<app_id>/reject', methods=['POST'])
def admin_reject(app_id):
    user, err, status = require_admin()
    if err:
        return err, status

    db  = get_db()
    row = db.execute("SELECT status FROM applications WHERE id = ?", (app_id,)).fetchone()
    if not row:
        return jsonify({'error': 'Application not found'}), 404
    if row['status'] not in (PENDING, REVIEW):
        return jsonify({'error': f"Cannot reject: it is already {row['status']}"}), 409

    db.execute("UPDATE applications SET status = ? WHERE id = ?", (REJECTED, app_id))
    db.commit()
    return jsonify({'ok': True, 'appId': app_id})


@app.route('/api/admin/stats', methods=['GET'])
def admin_stats():
    user, err, status = require_admin()
    if err:
        return err, status

    db = get_db()
    total   = db.execute("SELECT COUNT(*) FROM applications").fetchone()[0]
    active  = db.execute("SELECT COUNT(*) FROM applications WHERE status='Active'").fetchone()[0]
    pending = db.execute("SELECT COUNT(*) FROM applications WHERE status='Pending Payment'").fetchone()[0]
    review  = db.execute("SELECT COUNT(*) FROM applications WHERE status='In Review'").fetchone()[0]
    rejected = db.execute("SELECT COUNT(*) FROM applications WHERE status='Rejected'").fetchone()[0]
    users   = db.execute("SELECT COUNT(*) FROM users WHERE role='citizen'").fetchone()[0]

    return jsonify({'total': total, 'active': active, 'pending': pending,
                    'in_review': review, 'rejected': rejected, 'citizens': users})


# ── AI features (chatbot, grade helper, admin review) ────────────────────────
import ai
ai.register(app, get_db, require_auth, require_admin, FEES)


# ── Serve Frontend ────────────────────────────────────────────────────────────

@app.route('/')
def index():
    return send_from_directory(BASE_DIR, 'index.html')

@app.route('/<path:filename>')
def static_files(filename):
    if filename in PUBLIC_PAGES or filename.startswith(PUBLIC_DIRS):
        return send_from_directory(BASE_DIR, filename)
    abort(404)

@app.errorhandler(404)
def not_found(e):
    if request.path.startswith('/api/'):
        return jsonify({'error': 'Not found'}), 404
    return send_from_directory(BASE_DIR, '404.html'), 404

@app.errorhandler(405)
def bad_method(e):
    return jsonify({'error': 'Method not allowed'}), 405

@app.errorhandler(500)
def server_error(e):
    return jsonify({'error': 'Internal server error'}), 500

init_db()   # idempotent; also runs under gunicorn/flask run

# ── Start ─────────────────────────────────────────────────────────────────────

if __name__ == '__main__':
    print("🚀  Server running at http://localhost:5000")
    print("👤  Admin login: admin@mot.gov.sl / admin123")
    print("🤖  AI mode: " + ("Claude (ANTHROPIC_API_KEY set)" if ai.llm_enabled() else "built-in assistant (set ANTHROPIC_API_KEY for full AI)"))
    app.run(debug=os.environ.get('FLASK_DEBUG') == '1', host='0.0.0.0', port=int(os.environ.get('PORT', 5000)))
