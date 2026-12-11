/**
 * ai.js — MoT&RD AI assistant: chat widget, grade helper, admin review + insights.
 * All text from the server is escaped before it is rendered.
 */
var ai = {
    open: false, busy: false,

    // minimal, safe formatting: escape first, then **bold**, "- " lists, line breaks
    fmt: (t) => {
        const lines = esc(t).split('\n'); let out = '', list = false;
        for (const l of lines) {
            const li = /^\s*(?:-|\d+\.)\s+(.*)$/.exec(l);
            if (li) { if (!list) { out += '<ul>'; list = true; } out += '<li>' + li[1] + '</li>'; }
            else { if (list) { out += '</ul>'; list = false; } out += (out && !out.endsWith('</ul>') ? '<br>' : '') + l; }
        }
        return (out + (list ? '</ul>' : '')).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    },

    init: async (user) => {
        if (document.getElementById('ai-fab')) return;
        const chips = user.role === 'admin'
            ? ['Queue summary', 'How many are waiting for review?', 'What do the grades cost?']
            : ['How do I apply?', 'What do the grades cost?', 'Check my application status', 'Which grade do I need for a bus?'];
        document.body.insertAdjacentHTML('beforeend', `
            <button class="ai-fab" id="ai-fab" aria-label="Open AI assistant" aria-expanded="false"><i class="fa-solid fa-wand-magic-sparkles"></i><span>Ask AI</span></button>
            <section class="ai-panel" id="ai-panel" role="dialog" aria-label="AI assistant">
                <div class="ai-head"><i class="fa-solid fa-robot"></i><div><b>eLicence Assistant</b><small id="ai-mode">Checking…</small></div><span class="sp"></span>
                    <button id="ai-clear" title="Clear conversation" aria-label="Clear conversation"><i class="fa-solid fa-trash-can"></i></button>
                    <button id="ai-close" title="Close" aria-label="Close"><i class="fa-solid fa-xmark"></i></button></div>
                <div class="ai-log" id="ai-log" aria-live="polite"></div>
                <div class="ai-chips" id="ai-chips">${chips.map(c => `<button type="button">${esc(c)}</button>`).join('')}</div>
                <form class="ai-form" id="ai-form"><input id="ai-input" maxlength="1000" placeholder="Ask about licences, fees, status…" autocomplete="off" aria-label="Message"><button type="submit" id="ai-send" aria-label="Send"><i class="fa-solid fa-paper-plane"></i></button></form>
            </section>`);
        const $ = (id) => document.getElementById(id);
        $('ai-fab').onclick = () => ai.toggle();
        $('ai-close').onclick = () => ai.toggle(false);
        $('ai-clear').onclick = ai.clear;
        $('ai-form').onsubmit = (e) => { e.preventDefault(); ai.send($('ai-input').value); };
        $('ai-chips').onclick = (e) => { if (e.target.tagName === 'BUTTON') ai.send(e.target.textContent); };
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ai.open) ai.toggle(false); });

        try {
            const [{ json: st }, { json: h }] = await Promise.all([app.api('/api/ai/status'), app.api('/api/ai/history')]);
            $('ai-mode').textContent = st.mode === 'llm' ? 'Powered by Claude' : 'Built-in assistant mode';
            (h.messages || []).forEach(m => ai.add(m.role === 'user' ? 'me' : 'bot', m.content));
        } catch (_) { $('ai-mode').textContent = 'Offline'; }
        if (!$('ai-log').children.length)
            ai.add('bot', `Hello ${user.name.split(' ')[0]}! I can explain licence grades and fees, guide you through an application, and check your application status.`);
    },

    toggle: (force) => {
        ai.open = force === undefined ? !ai.open : force;
        document.getElementById('ai-panel').classList.toggle('open', ai.open);
        document.getElementById('ai-fab').setAttribute('aria-expanded', ai.open);
        if (ai.open) document.getElementById('ai-input').focus();
    },

    add: (who, text) => {
        const log = document.getElementById('ai-log'), d = document.createElement('div');
        d.className = 'ai-msg ' + who;
        if (who === 'me') d.textContent = text; else d.innerHTML = ai.fmt(text);
        log.appendChild(d); log.scrollTop = log.scrollHeight; return d;
    },

    send: async (text) => {
        text = (text || '').trim();
        if (!text || ai.busy) return;
        ai.busy = true;
        const input = document.getElementById('ai-input'), send = document.getElementById('ai-send');
        input.value = ''; send.disabled = true;
        document.getElementById('ai-chips').style.display = 'none';
        ai.add('me', text);
        const typing = ai.add('bot', ''); typing.classList.add('ai-typing'); typing.innerHTML = '<span></span><span></span><span></span>';
        try {
            const { res, json } = await app.api('/api/ai/chat', { method: 'POST', body: JSON.stringify({ message: text }) });
            typing.classList.remove('ai-typing');
            typing.innerHTML = ai.fmt(res.ok ? json.reply : (json.error || 'Something went wrong.'));
        } catch (err) {
            if (err.message !== 'Session expired') { typing.classList.remove('ai-typing'); typing.textContent = 'I could not reach the server. Is it running?'; }
        } finally { ai.busy = false; send.disabled = false; input.focus(); }
    },

    clear: async () => {
        try { await app.api('/api/ai/history', { method: 'DELETE' }); } catch (_) {}
        document.getElementById('ai-log').innerHTML = '';
        document.getElementById('ai-chips').style.display = 'flex';
        ai.add('bot', 'Conversation cleared. How can I help?');
    },

    // ── Citizen: grade helper above the grade picker ──
    gradeHelper: () => {
        const grid = document.querySelector('#license-form .grade-grid');
        if (!grid || document.getElementById('ai-grade-helper')) return;
        grid.insertAdjacentHTML('beforebegin', `
            <div class="ai-helper" id="ai-grade-helper"><i class="fa-solid fa-wand-magic-sparkles"></i> <strong>Not sure which grade?</strong> Describe what you will drive.
                <div class="row"><input class="input-field" id="ai-grade-text" maxlength="200" placeholder="e.g. a minibus for school passengers" aria-label="What will you drive">
                <button type="button" class="btn btn-outline" style="padding:.4rem .9rem" id="ai-grade-btn">Suggest</button></div>
                <div id="ai-grade-out" style="margin-top:.5rem" aria-live="polite"></div></div>`);
        const run = async () => {
            const out = document.getElementById('ai-grade-out'), text = document.getElementById('ai-grade-text').value.trim();
            if (!text) return;
            out.textContent = 'Thinking…';
            try {
                const { json } = await app.api('/api/ai/recommend-grade', { method: 'POST', body: JSON.stringify({ description: text }) });
                if (!json.grade) { out.textContent = json.message; return; }
                out.innerHTML = `${esc(json.message)} (${esc(json.confidence)} confidence) <button type="button" class="btn btn-primary" style="padding:.25rem .7rem;font-size:.8rem;margin-left:.4rem" id="ai-grade-pick">Select Grade ${esc(json.grade)}</button>`;
                document.getElementById('ai-grade-pick').onclick = () => {
                    const r = document.querySelector(`#license-form input[name=grade][value=${json.grade}]`);
                    if (r) { r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); }
                };
            } catch (_) { out.textContent = 'Could not get a suggestion.'; }
        };
        document.getElementById('ai-grade-btn').onclick = run;
        document.getElementById('ai-grade-text').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } };
    },

    // ── Admin: automated review on an application ──
    renderReview: async (card, id) => {
        const box = document.createElement('div'); box.className = 'ai-card';
        box.innerHTML = '<h4><i class="fa-solid fa-wand-magic-sparkles"></i> AI review</h4><p style="color:#6b7280;font-size:.88rem">Checking…</p>';
        card.appendChild(box);
        try {
            const { res, json } = await app.api('/api/ai/review/' + encodeURIComponent(id));
            if (!res.ok) { box.remove(); return; }
            const icon = { high: 'fa-circle-exclamation', medium: 'fa-triangle-exclamation', low: 'fa-circle-info' };
            box.innerHTML = `<h4><i class="fa-solid fa-wand-magic-sparkles"></i> AI review</h4>
                <p style="font-size:.9rem;margin:0 0 .4rem">${ai.fmt(json.summary)}</p>
                ${json.flags.map(f => `<div class="ai-flag ai-${esc(f.level)}"><i class="fa-solid ${icon[f.level] || icon.low}"></i><span>${esc(f.text)}</span></div>`).join('')}
                <p style="font-size:.75rem;color:#6b7280;margin:.6rem 0 0">Automated checks only. The decision is yours.</p>`;
        } catch (_) { box.remove(); }
    },

    // ── Admin: insights card on the home view ──
    renderInsights: async () => {
        let box = document.getElementById('ai-insights');
        if (!box) {
            box = document.createElement('div'); box.id = 'ai-insights'; box.className = 'ai-card';
            document.getElementById('admin-home').appendChild(box);
        }
        box.innerHTML = '<h4><i class="fa-solid fa-wand-magic-sparkles"></i> AI insights</h4><p style="color:#6b7280;font-size:.88rem">Loading…</p>';
        try {
            const { res, json } = await app.api('/api/ai/admin/insights');
            if (!res.ok) { box.remove(); return; }
            const att = json.needs_attention || [];
            box.innerHTML = `<h4><i class="fa-solid fa-wand-magic-sparkles"></i> AI insights</h4>
                <p style="font-size:.9rem;margin:0 0 .5rem">${ai.fmt(json.summary)}</p>
                ${att.length ? '<strong style="font-size:.85rem">Needs attention</strong>' + att.map(a => `<div class="ai-flag ai-high"><i class="fa-solid fa-circle-exclamation"></i><span><a href="#application-detail?id=${encodeURIComponent(a.id)}" style="color:var(--primary-color)">${esc(a.id)}</a> ${esc(a.name)}: ${esc(a.reason)}</span></div>`).join('') : '<span style="font-size:.85rem;color:#6b7280">No in-review applications have serious flags.</span>'}`;
        } catch (_) { box.remove(); }
    }
};
