/**
 * app.js — MoT&RD eLicence
 * Hash-routed views (#view?key=val): refresh, deep links, back button and
 * list filters all survive navigation. Backend is the source of truth.
 */
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const app = {
    currentView: null,
    currentUser: null,
    adminApps: [],

    LABELS: { 'dashboard-home':'Dashboard', 'new-application':'New Application', 'my-licenses':'My Licenses',
              'my-vehicles':'My Vehicles', 'payments':'Payments', 'admin-applications':'Applications',
              'application-detail':'Application' },
    // Parent section for breadcrumbs / sidebar highlight
    PARENT: { 'application-detail': (u) => u.role === 'admin' ? 'admin-applications' : 'my-licenses' },
    ALLOWED: { admin:   ['dashboard-home','admin-applications','application-detail'],
               citizen: ['dashboard-home','new-application','my-licenses','my-vehicles','payments','application-detail'] },

    // ── API helper: one place for auth headers, 401 handling, errors ──
    api: async (path, opts = {}) => {
        const res = await fetch(path, { ...opts, headers: auth.headers() });
        if (res.status === 401) { auth.clearToken(); auth.toLogin(); throw new Error('Session expired'); }
        const json = await res.json().catch(() => ({}));
        return { res, json };
    },

    toast: (msg, bad) => {
        const t = document.createElement('div');
        t.textContent = msg;
        t.style.cssText = `position:fixed;bottom:5rem;right:1.25rem;z-index:99;padding:0.75rem 1.1rem;border-radius:0.5rem;color:white;font-size:0.9rem;box-shadow:var(--shadow-lg);background:${bad ? '#9B1C1C' : '#006233'}`;
        document.body.appendChild(t);
        setTimeout(() => t.remove(), 3500);
    },

    // ── Routing ──────────────────────────────────────────────────
    parseHash: () => {
        const [view, q] = location.hash.slice(1).split('?');
        return { view: view || 'dashboard-home', params: Object.fromEntries(new URLSearchParams(q || '')) };
    },
    navigateTo: (view, params = {}) => {
        const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v));
        const q = new URLSearchParams(clean).toString();
        const h = '#' + view + (q ? '?' + q : '');
        if (location.hash === h) app.route(); else location.hash = h;
    },
    route: () => {
        const user = app.currentUser;
        if (!user) return;
        let { view, params } = app.parseHash();
        if (!app.ALLOWED[user.role].includes(view)) { history.replaceState(null, '', '#dashboard-home'); view = 'dashboard-home'; params = {}; }

        document.querySelectorAll('.view-section').forEach(el => el.classList.remove('active-view'));
        document.getElementById(view).classList.add('active-view');
        app.currentView = view;

        const section = app.PARENT[view] ? app.PARENT[view](user) : view;
        document.querySelectorAll('.sidebar-link').forEach(el => el.classList.toggle('active', el.dataset.view === section));
        document.querySelector('.top-bar h2').textContent = app.LABELS[view];
        app.renderBreadcrumb(view, section, params);
        window.scrollTo(0, 0);

        if (view === 'admin-applications') app.renderAdminTable(params);
        if (view === 'my-licenses')        app.renderMyLicenses(params);
        if (view === 'dashboard-home')     app.renderHome();
        if (view === 'new-application' && window.ai) ai.gradeHelper();
        if (view === 'dashboard-home' && user.role === 'admin' && window.ai) ai.renderInsights();
        if (view === 'payments')           app.renderPayment(params);
        if (view === 'application-detail') app.renderDetail(params);
    },
    renderBreadcrumb: (view, section, params) => {
        const link = (v, t) => `<a href="#${v}" style="color:var(--primary-color);text-decoration:none;">${esc(t)}</a>`;
        const parts = [link('dashboard-home', 'Home')];
        if (section !== 'dashboard-home') parts.push(section === view ? esc(app.LABELS[view]) : link(section, app.LABELS[section]));
        if (view === 'application-detail' && params.id) parts.push(esc(params.id));
        if (view === 'dashboard-home') parts.length = 1, parts[0] = 'Home';
        document.getElementById('breadcrumb').innerHTML = parts.join(' › ');
    },

    // ── Dashboard Init ───────────────────────────────────────────
    initDashboard: async () => {
        const user = await auth.checkAuth();
        if (!user) return;
        app.currentUser = user;
        document.getElementById('user-name').textContent = user.name;
        document.getElementById('user-role').textContent = user.role.toUpperCase();

        const sidebar = document.getElementById('sidebar-menu');
        sidebar.innerHTML = '';
        app.getMenuItems(user.role).forEach(item => {
            const li = document.createElement('li');
            li.innerHTML = `<button class="sidebar-link" data-view="${item.view}" onclick="app.navigateTo('${item.view}')">
                <i class="${item.icon}"></i><span>${item.label}</span></button>`;
            sidebar.appendChild(li);
        });
        const dateEl = document.getElementById('current-date');
        if (dateEl) dateEl.textContent = new Date().toLocaleDateString('en-GB');

        window.addEventListener('hashchange', app.route);
        app.route();
        if (window.ai) ai.init(user);
    },

    getMenuItems: (role) => {
        const common = [{ label: 'Dashboard', view: 'dashboard-home', icon: 'fa-solid fa-gauge' }];
        if (role === 'admin') {
            return [...common, { label: 'Applications', view: 'admin-applications', icon: 'fa-solid fa-clipboard-list' }];
        }
        return [...common,
            { label: 'New Application', view: 'new-application', icon: 'fa-solid fa-file-pen' },
            { label: 'My Licenses',     view: 'my-licenses',     icon: 'fa-solid fa-id-card' },
            { label: 'My Vehicles',     view: 'my-vehicles',     icon: 'fa-solid fa-car' },
            { label: 'Payments',        view: 'payments',        icon: 'fa-solid fa-credit-card' },
        ];
    },

    // ── Home: role-specific, figures link to filtered lists ──────
    renderHome: async () => {
        const admin = app.currentUser.role === 'admin';
        document.getElementById('admin-home').style.display   = admin ? 'block' : 'none';
        document.getElementById('citizen-home').style.display = admin ? 'none' : 'block';
        const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
        try {
            if (admin) {
                const { res, json: s } = await app.api('/api/admin/stats');
                if (!res.ok) throw new Error();
                const card = (label, n, status, warn) => `
                    <div class="stat-card" style="cursor:pointer;" onclick="app.navigateTo('admin-applications',{status:'${status}'})">
                        <div><div class="stat-label">${label}</div><div class="stat-num ${warn ? 'warn' : ''}">${n}</div></div></div>`;
                document.getElementById('admin-stats').innerHTML =
                    card('All Applications', s.total, '') + card('Awaiting Review', s.in_review, 'In Review', true) +
                    card('Pending Payment', s.pending, 'Pending Payment', true) + card('Active Licenses', s.active, 'Active') +
                    card('Rejected', s.rejected, 'Rejected');
            } else {
                const { json } = await app.api('/api/applications/mine');
                const mine = json.applications || [];
                set('count-active',  mine.filter(a => a.status === 'Active').length);
                set('count-pending', mine.filter(a => a.status === 'Pending Payment').length);
            }
        } catch (_) { app.toast('Could not load dashboard figures.', true); }
    },

    // ── Application submission ───────────────────────────────────
    submitApplication: async () => {
        const form = document.getElementById('license-form');
        if (!form || !form.checkValidity()) { form && form.reportValidity(); return; }
        const btn = form.querySelector('button[type="submit"]');
        if (btn.disabled) return;                       // duplicate-submit guard
        const label = btn.innerHTML;
        btn.disabled = true; btn.textContent = 'Submitting…';
        try {
            const { res, json } = await app.api('/api/applications', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form).entries())) });
            if (!res.ok) { app.toast(json.error || 'Submission failed.', true); return; }
            app.toast(`Application ${json.id} submitted. Proceed to payment.`);
            form.reset();
            app.navigateTo('payments', { id: json.id });
        } catch (err) { if (err.message !== 'Session expired') app.toast('Network error. Is server.py running?', true); }
        finally { btn.disabled = false; btn.innerHTML = label; }
    },

    // ── Payment (state comes from the server, so refresh/deep link work) ──
    renderPayment: async ({ id }) => {
        const set = (i, v) => { const e = document.getElementById(i); if (e) e.textContent = v; };
        const body = document.getElementById('pay-body'), msg = document.getElementById('pay-msg');
        const empty = (html) => { body.style.display = 'none'; msg.style.display = 'block'; msg.innerHTML = html; set('pay-ref', '—'); };
        try {
            if (!id) {
                const { json } = await app.api('/api/applications/mine');
                const due = (json.applications || []).filter(a => a.status === 'Pending Payment');
                if (due.length === 1) { history.replaceState(null, '', '#payments?id=' + encodeURIComponent(due[0].id)); return app.renderPayment({ id: due[0].id }); }
                return empty(due.length ? `You have ${due.length} applications awaiting payment. <a href="#my-licenses?status=Pending%20Payment" style="color:var(--primary-color)">Choose one →</a>`
                                        : 'Nothing to pay. <a href="#new-application" style="color:var(--primary-color)">Start an application →</a>');
            }
            const { res, json } = await app.api('/api/applications/' + encodeURIComponent(id));
            if (!res.ok) return empty(`Application “${esc(id)}” was not found. <a href="#my-licenses" style="color:var(--primary-color)">Back to My Licenses</a>`);
            const a = json.application;
            if (a.status !== 'Pending Payment') return empty(`Application ${esc(a.id)} is <strong>${esc(a.status)}</strong>; no payment is due. <a href="#application-detail?id=${encodeURIComponent(a.id)}" style="color:var(--primary-color)">View details →</a>`);
            body.style.display = 'block'; msg.style.display = 'none';
            set('pay-ref', a.id); set('pay-amount', `$${a.fee}.00`);
            set('pay-desc', `License Grade ${a.grade} Issuance Fee`); set('pay-name', a.full_name || a.applicant_name || '—');
        } catch (err) { if (err.message !== 'Session expired') empty('Failed to load payment details. Please try again.'); }
    },

    processPayment: async (method) => {
        const ref = document.getElementById('pay-ref').textContent;
        if (!ref || ref === '—') { app.toast('No pending payment selected.', true); return; }
        const btns = [...document.querySelectorAll('#pay-body button')];
        if (btns.some(b => b.disabled)) return;         // duplicate-submit guard
        const saved = btns.map(b => b.innerHTML);
        btns.forEach(b => { b.disabled = true; b.textContent = 'Processing…'; });
        try {
            const { res, json } = await app.api(`/api/applications/${encodeURIComponent(ref)}/pay`, { method: 'POST', body: JSON.stringify({ method }) });
            if (!res.ok) { app.toast(json.error || 'Payment failed.', true); app.renderPayment({ id: ref }); return; }
            app.toast(`Payment via ${method} recorded. Receipt ${json.receipt}. Your application is now in review.`);
            app.navigateTo('application-detail', { id: ref });
        } catch (err) { if (err.message !== 'Session expired') app.toast('Network error.', true); }
        finally { btns.forEach((b, i) => { b.disabled = false; b.innerHTML = saved[i]; }); }
    },

    // ── Citizen list ─────────────────────────────────────────────
    renderMyLicenses: async ({ status }) => {
        const tbody = document.getElementById('my-licenses-body'), note = document.getElementById('ml-filter');
        const row = (t, c) => `<tr><td colspan="5" style="padding:2rem;text-align:center;color:${c || '#6b7280'};">${t}</td></tr>`;
        note.style.display = status ? 'block' : 'none';
        note.innerHTML = status ? `Showing: ${app.statusBadge(status)} <a href="#my-licenses" style="color:var(--primary-color);margin-left:.5rem;">Clear filter</a>` : '';
        tbody.innerHTML = row('Loading…');
        try {
            const { json } = await app.api('/api/applications/mine');
            const apps = (json.applications || []).filter(a => !status || a.status === status);
            if (!apps.length) { tbody.innerHTML = row(`No applications${status ? ' with this status' : ' yet'}. <a href="#new-application" style="color:var(--primary-color)">Apply now →</a>`); return; }
            tbody.innerHTML = apps.map(a => `
                <tr style="border-bottom:1px solid #f3f4f6;">
                    <td style="padding:0.9rem 1rem;font-weight:600;"><a href="#application-detail?id=${encodeURIComponent(a.id)}" style="color:var(--primary-color);text-decoration:none;">${esc(a.id)}</a></td>
                    <td style="padding:0.9rem 1rem;">Grade ${esc(a.grade)}</td>
                    <td style="padding:0.9rem 1rem;">${esc((a.date_applied || '—').split(' ')[0])}</td>
                    <td style="padding:0.9rem 1rem;">${app.statusBadge(a.status)}</td>
                    <td style="padding:0.9rem 1rem;">${a.status === 'Pending Payment'
                        ? `<a class="btn btn-outline" style="padding:0.25rem 0.75rem;font-size:0.8rem;" href="#payments?id=${encodeURIComponent(a.id)}">Pay Now</a>`
                        : `<a href="#application-detail?id=${encodeURIComponent(a.id)}" style="font-size:0.85rem;color:var(--primary-color);">View</a>`}</td>
                </tr>`).join('');
        } catch (err) { if (err.message !== 'Session expired') tbody.innerHTML = row('Failed to load. Is server.py running?', '#c0392b'); }
    },

    // ── Admin list (filters live in the URL, so Back restores them) ──
    renderAdminTable: async (params) => {
        const tbody = document.getElementById('admin-table-body');
        document.getElementById('f-status').value = params.status || '';
        if (document.activeElement !== document.getElementById('f-search')) document.getElementById('f-search').value = params.q || '';
        tbody.innerHTML = `<tr><td colspan="6" style="padding:2rem;text-align:center;color:#6b7280;">Loading…</td></tr>`;
        try {
            const { res, json } = await app.api('/api/admin/applications');
            if (!res.ok) throw new Error(json.error);
            app.adminApps = json.applications || [];
            app.paintAdminTable(params);
        } catch (err) { if (err.message !== 'Session expired') tbody.innerHTML = `<tr><td colspan="6" style="padding:2rem;text-align:center;color:#c0392b;">Failed to load.</td></tr>`; }
    },
    applyAdminFilter: (typing) => {
        const params = { status: document.getElementById('f-status').value, q: document.getElementById('f-search').value.trim() };
        if (typing) { history.replaceState(null, '', '#admin-applications' + (new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, v]) => v))).toString() ? '?' + new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, v]) => v))) : '')); app.paintAdminTable(params); }
        else app.navigateTo('admin-applications', params);
    },
    paintAdminTable: ({ status, q }) => {
        const tbody = document.getElementById('admin-table-body'), needle = (q || '').toLowerCase();
        const apps = app.adminApps.filter(a => (!status || a.status === status) &&
            (!needle || `${a.id} ${a.full_name} ${a.applicant_name}`.toLowerCase().includes(needle)));
        if (!apps.length) { tbody.innerHTML = `<tr><td colspan="6" style="padding:2rem;text-align:center;color:#6b7280;">No applications match.</td></tr>`; return; }
        tbody.innerHTML = apps.map(a => `
            <tr style="border-bottom:1px solid #f3f4f6;">
                <td style="padding:0.9rem 1rem;font-weight:600;"><a href="#application-detail?id=${encodeURIComponent(a.id)}" style="color:var(--primary-color);text-decoration:none;">${esc(a.id)}</a></td>
                <td style="padding:0.9rem 1rem;">${esc(a.full_name || a.applicant_name || '—')}</td>
                <td style="padding:0.9rem 1rem;">Grade ${esc(a.grade)}</td>
                <td style="padding:0.9rem 1rem;">${esc((a.date_applied || '—').split(' ')[0])}</td>
                <td style="padding:0.9rem 1rem;">${app.statusBadge(a.status)}</td>
                <td style="padding:0.9rem 1rem;">${app.adminActions(a)}</td>
            </tr>`).join('');
    },
    adminActions: (a) => {
        if (a.status === 'In Review') return `<div style="display:flex;gap:0.4rem;">
            <button class="btn btn-outline" style="padding:0.25rem 0.75rem;font-size:0.8rem;" onclick="app.adminDecide('${esc(a.id)}','approve')">Approve</button>
            <button class="btn btn-outline" style="padding:0.25rem 0.75rem;font-size:0.8rem;border-color:#e74c3c;color:#e74c3c;" onclick="app.adminDecide('${esc(a.id)}','reject')">Reject</button></div>`;
        if (a.status === 'Pending Payment') return `<span style="font-size:0.85rem;color:#6b7280;">Awaiting payment</span>`;
        return `<span style="font-size:0.85rem;color:#6b7280;">${a.status === 'Active' ? '✓ Approved' : '✗ Rejected'}</span>`;
    },
    adminDecide: async (id, action) => {
        if (!confirm(`${action === 'approve' ? 'Approve' : 'Reject'} application ${id}?`)) return;
        try {
            const { res, json } = await app.api(`/api/admin/applications/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
            app.toast(res.ok ? `${id} ${action === 'approve' ? 'approved' : 'rejected'}.` : (json.error || 'Action failed.'), !res.ok);
            app.route();                                // refresh from server either way
        } catch (err) { if (err.message !== 'Session expired') app.toast('Network error.', true); }
    },

    // ── Detail page ──────────────────────────────────────────────
    renderDetail: async ({ id }) => {
        const card = document.getElementById('detail-card');
        card.innerHTML = '<p style="color:#6b7280;">Loading…</p>';
        const missing = `<h3>Application not found</h3><p style="color:#6b7280;margin:.5rem 0 1rem;">It may not exist, or it may belong to another user.</p>`;
        if (!id) { card.innerHTML = missing; return; }
        try {
            const { res, json } = await app.api('/api/applications/' + encodeURIComponent(id));
            if (!res.ok) { card.innerHTML = missing + `<button class="btn btn-outline" onclick="history.length > 1 ? history.back() : app.navigateTo('dashboard-home')">← Back</button>`; return; }
            const a = json.application, admin = app.currentUser.role === 'admin';
            const row = (k, v) => `<div class="pay-row"><span style="color:var(--text-light);">${k}</span><span style="font-weight:500;">${esc(v || '—')}</span></div>`;
            card.innerHTML = `
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem;">
                    <h3>${esc(a.id)}</h3>${app.statusBadge(a.status)}</div>
                ${row('Applicant', a.full_name)}${row("Mother's name", a.mother_name)}${row('Date of birth', a.dob)}
                ${row('Place of birth', a.pob)}${row('Residence', a.village)}${row('Contact', a.contact)}
                ${row('License grade', 'Grade ' + a.grade)}${row('Fee', '$' + a.fee + '.00')}
                ${row('Applied', (a.date_applied || '').split(' ')[0])}
                ${row('Payment', a.paid_date ? `${a.payment_method} on ${a.paid_date} (${a.receipt})` : 'Not paid')}
                <div style="display:flex;gap:0.6rem;margin-top:1.25rem;flex-wrap:wrap;">
                    <button class="btn btn-outline" onclick="history.length > 1 ? history.back() : app.navigateTo('dashboard-home')">← Back</button>
                    ${!admin && a.status === 'Pending Payment' ? `<a class="btn btn-primary" href="#payments?id=${encodeURIComponent(a.id)}">Pay Now</a>` : ''}
                    ${admin && a.status === 'In Review' ? `<button class="btn btn-primary" onclick="app.adminDecide('${esc(a.id)}','approve')">Approve</button>
                        <button class="btn btn-outline" style="border-color:#e74c3c;color:#e74c3c;" onclick="app.adminDecide('${esc(a.id)}','reject')">Reject</button>` : ''}
                </div>`;
            if (admin && window.ai) ai.renderReview(card, a.id);
        } catch (err) { if (err.message !== 'Session expired') card.innerHTML = '<p style="color:#c0392b;">Failed to load this application.</p>'; }
    },

    statusBadge: (status) => {
        const map = { 'Active': 'badge badge-green', 'Pending Payment': 'badge badge-yellow', 'In Review': 'badge badge-blue', 'Rejected': 'badge badge-red' };
        return `<span class="${map[status] || 'badge badge-yellow'}">${esc(status)}</span>`;
    }
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { if (location.pathname.includes('dashboard')) app.initDashboard(); });
} else if (location.pathname.includes('dashboard')) app.initDashboard();
