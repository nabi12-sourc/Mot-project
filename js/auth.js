/**
 * auth.js — MoT&RD eLicence
 * All auth operations talk to the Flask backend via fetch().
 * Only the session token is kept in localStorage (not user data).
 */

const auth = {

    getToken: () => localStorage.getItem('mot_token'),
    setToken: (t) => localStorage.setItem('mot_token', t),
    clearToken: () => localStorage.removeItem('mot_token'),

    headers: () => ({
        'Content-Type': 'application/json',
        'X-Session-Token': auth.getToken() || ''
    }),

    // ── Register ─────────────────────────────────────────────────
    handleRegister: async (form) => {
        const data = Object.fromEntries(new FormData(form).entries());
        if (!data.name || !data.email || !data.password) { auth.showError('Please fill in all fields.'); return; }
        if (data.password.length < 6) { auth.showError('Password must be at least 6 characters.'); return; }

        auth.setLoading(form, true, 'Creating Account…');
        try {
            const res  = await fetch('/api/auth/register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: data.name, email: data.email, password: data.password })
            });
            const json = await res.json();
            if (!res.ok) { auth.showError(json.error || 'Registration failed.'); return; }
            auth.setToken(json.token);
            window.location.href = auth.afterLoginUrl();
        } catch (err) {
            auth.showError('Cannot reach server. Is server.py running?');
        } finally {
            auth.setLoading(form, false);
        }
    },

    // ── Login ────────────────────────────────────────────────────
    handleLogin: async (form) => {
        const data = Object.fromEntries(new FormData(form).entries());

        auth.setLoading(form, true, 'Logging in…');
        try {
            const res  = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: data.email, password: data.password })
            });
            const json = await res.json();
            if (!res.ok) { auth.showError(json.error || 'Login failed.'); return; }
            auth.setToken(json.token);
            window.location.href = auth.afterLoginUrl();
        } catch (err) {
            auth.showError('Cannot reach server. Is server.py running?');
        } finally {
            auth.setLoading(form, false);
        }
    },

    // ── Quick staff login (index.html) ───────────────────────────
    login: async (role) => {
        // Staff must authenticate like everyone else (no credentials embedded in client code)
        window.location.href = 'login.html';
    },

    // ── Logout ───────────────────────────────────────────────────
    logout: async () => {
        try { await fetch('/api/auth/logout', { method: 'POST', headers: auth.headers() }); } catch (_) {}
        auth.clearToken();
        window.location.href = 'index.html';
    },

    // ── Verify session on dashboard load ─────────────────────────
    checkAuth: async () => {
        if (!auth.getToken()) { auth.toLogin(); return null; }
        try {
            const res  = await fetch('/api/auth/me', { headers: auth.headers() });
            const json = await res.json();
            if (!res.ok) { auth.clearToken(); auth.toLogin(); return null; }
            return json.user;
        } catch (err) {
            console.error('Auth check failed:', err);
            const m = document.querySelector('.content-area');
            if (m) m.innerHTML = '<div class="card" style="background:white;color:#9B1C1C;">Cannot reach the server. Check that server.py is running, then <a href="" style="color:var(--primary-color)">retry</a>.</div>';
            return null;
        }
    },

    // ── Deep-link preservation across login ──────────────────────
    toLogin: () => {
        if (location.hash) sessionStorage.setItem('mot_next', location.hash);
        window.location.href = 'login.html';
    },
    afterLoginUrl: () => {
        const next = sessionStorage.getItem('mot_next') || '';
        sessionStorage.removeItem('mot_next');
        return 'dashboard.html' + next;
    },

    // ── Helpers ──────────────────────────────────────────────────
    showError: (msg) => {
        const el = document.getElementById('auth-error');
        if (el) { el.textContent = msg; el.style.display = 'block'; }
        else alert(msg);
    },

    setLoading: (form, loading, label) => {
        const btn = form && form.querySelector('button[type="submit"]');
        if (!btn) return;
        if (loading) { btn._origText = btn.textContent; btn.disabled = true; btn.textContent = label || 'Please wait…'; }
        else         { btn.disabled = false; btn.textContent = btn._origText || 'Submit'; }
    }
};

// Already signed in? Skip the login/signup pages.
if (/\/(login|signup)\.html$/.test(location.pathname) && auth.getToken()) {
    fetch('/api/auth/me', { headers: auth.headers() })
        .then(r => { if (r.ok) window.location.replace(auth.afterLoginUrl()); })
        .catch(() => {});
}
