"""Backend tests: run `pytest` from the project root. Uses a temporary DB."""
import importlib, os, sys, tempfile
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

@pytest.fixture()
def server(tmp_path, monkeypatch):
    import server as s
    monkeypatch.setattr(s, 'DB_PATH', str(tmp_path / 't.db'))
    s.init_db()
    s.app.config['TESTING'] = True
    return s

@pytest.fixture()
def c(server):
    return server.app.test_client()

FORM = dict(grade='B', fullName='Muuse Cabdi', motherName='Xaawa', dob='1999-01-01',
            pob='Hargeisa', village='Hargeisa', contact='+252', medicalCheck='on', certify='on')

def reg(c, email='a@x.so'):
    r = c.post('/api/auth/register', json=dict(name='A', email=email, password='secret1'))
    return {'X-Session-Token': r.get_json()['token']}

def admin(c):
    r = c.post('/api/auth/login', json=dict(email='admin@mot.gov.sl', password='admin123'))
    return {'X-Session-Token': r.get_json()['token']}

def submit(c, h, **over):
    return c.post('/api/applications', json={**FORM, **over}, headers=h)

# ── security / routing ──
@pytest.mark.parametrize('p', ['/server.py', '/mot_database.db', '/requirements.txt', '/README.md', '/__pycache__/x'])
def test_private_files_not_served(c, p):
    assert c.get(p).status_code == 404

def test_public_assets_served(c):
    for p in ['/', '/login.html', '/dashboard.html', '/js/app.js', '/css/styles.css']:
        assert c.get(p).status_code == 200

def test_404_page_and_api_404(c):
    r = c.get('/nope.html'); assert r.status_code == 404 and b'Page not found' in r.data
    r = c.get('/api/nope'); assert r.status_code == 404 and r.get_json()['error']

def test_malformed_json_is_400_not_500(c):
    r = c.post('/api/auth/login', data='nope', content_type='application/json')
    assert r.status_code == 401
    assert c.post('/api/auth/register', data='x', content_type='text/plain').status_code == 400

def test_auth_required_and_admin_only(c):
    assert c.get('/api/applications/mine').status_code == 401
    assert c.get('/api/admin/stats', headers=reg(c)).status_code == 403
    assert c.get('/api/admin/stats', headers=admin(c)).status_code == 200

# ── validation ──
def test_submit_validation(c):
    h = reg(c)
    assert submit(c, h, grade='Z').status_code == 400
    assert submit(c, h, dob='').status_code == 400
    assert submit(c, h, medicalCheck=None).status_code == 400
    r = submit(c, h); assert r.status_code == 201 and r.get_json()['fee'] == 50

# ── ownership ──
def test_application_ownership(c):
    h1, h2 = reg(c, 'one@x.so'), reg(c, 'two@x.so')
    app_id = submit(c, h1).get_json()['id']
    assert c.get(f'/api/applications/{app_id}', headers=h1).status_code == 200
    assert c.get(f'/api/applications/{app_id}', headers=h2).status_code == 404
    assert c.get(f'/api/applications/{app_id}', headers=admin(c)).status_code == 200
    assert c.post(f'/api/applications/{app_id}/pay', json={}, headers=h2).status_code == 404

# ── workflow rules ──
def test_full_happy_path(c):
    h, a = reg(c), None
    a = submit(c, h).get_json()['id']; ad = admin(c)
    assert c.post(f'/api/admin/applications/{a}/approve', headers=ad).status_code == 409   # unpaid
    r = c.post(f'/api/applications/{a}/pay', json={'method': 'Card'}, headers=h)
    assert r.status_code == 200 and r.get_json()['status'] == 'In Review'
    got = c.get(f'/api/applications/{a}', headers=h).get_json()['application']
    assert got['status'] == 'In Review' and got['receipt'] == r.get_json()['receipt']
    assert c.post(f'/api/applications/{a}/pay', json={}, headers=h).status_code == 409     # no double pay
    assert c.post(f'/api/admin/applications/{a}/approve', headers=ad).status_code == 200
    assert c.get(f'/api/applications/{a}', headers=h).get_json()['application']['status'] == 'Active'
    assert c.post(f'/api/admin/applications/{a}/reject', headers=ad).status_code == 409    # can't reject issued

def test_rejected_cannot_be_paid_or_approved(c):
    h, ad = reg(c), None
    ad = admin(c); a = submit(c, h).get_json()['id']
    assert c.post(f'/api/admin/applications/{a}/reject', headers=ad).status_code == 200
    assert c.post(f'/api/applications/{a}/pay', json={}, headers=h).status_code == 409
    assert c.post(f'/api/admin/applications/{a}/approve', headers=ad).status_code == 409

def test_stats_match_lists(c):
    h, ad = reg(c), admin(c)
    a = submit(c, h).get_json()['id']; submit(c, h)
    c.post(f'/api/applications/{a}/pay', json={}, headers=h)
    s = c.get('/api/admin/stats', headers=ad).get_json()
    assert (s['total'], s['pending'], s['in_review'], s['active']) == (2, 1, 1, 0)


# ── AI features (run in built-in mode: no API key needed) ──
@pytest.fixture(autouse=True)
def _no_key(monkeypatch):
    monkeypatch.delenv('ANTHROPIC_API_KEY', raising=False)

def test_ai_requires_login(c):
    assert c.post('/api/ai/chat', json={'message': 'hi'}).status_code == 401
    assert c.get('/api/ai/status').status_code == 401

def test_ai_chat_fees_and_history(c):
    h = reg(c)
    r = c.post('/api/ai/chat', json={'message': 'How much does grade D cost?'}, headers=h).get_json()
    assert r['mode'] == 'local' and '$70' in r['reply']
    msgs = c.get('/api/ai/history', headers=h).get_json()['messages']
    assert [m['role'] for m in msgs] == ['user', 'assistant']
    c.delete('/api/ai/history', headers=h)
    assert c.get('/api/ai/history', headers=h).get_json()['messages'] == []

def test_ai_chat_status_is_per_user(c):
    h1, h2 = reg(c, 'u1@x.so'), reg(c, 'u2@x.so')
    submit(c, h1)
    assert 'APP-' in c.post('/api/ai/chat', json={'message': 'what is my application status'}, headers=h1).get_json()['reply']
    assert 'no applications' in c.post('/api/ai/chat', json={'message': 'what is my application status'}, headers=h2).get_json()['reply']

def test_ai_chat_validation(c):
    h = reg(c)
    assert c.post('/api/ai/chat', json={'message': ''}, headers=h).status_code == 400
    assert c.post('/api/ai/chat', json={'message': 'x' * 1001}, headers=h).status_code == 400

def test_ai_recommend_grade(c):
    h = reg(c)
    g = lambda t: c.post('/api/ai/recommend-grade', json={'description': t}, headers=h).get_json()
    assert g('I ride a motorcycle')['grade'] == 'A'
    assert g('I drive a school bus')['grade'] == 'D'
    assert g('operate a crane')['grade'] == 'F'
    assert g('asdf')['grade'] is None

def test_ai_review_admin_only_and_flags(c):
    h = reg(c)
    app_id = submit(c, h, dob='2015-01-01', fullName='Solo').get_json()['id']
    assert c.get(f'/api/ai/review/{app_id}', headers=h).status_code == 403
    r = c.get(f'/api/ai/review/{app_id}', headers=admin(c)).get_json()
    texts = ' '.join(f['text'] for f in r['flags'])
    assert 'below the configured minimum age' in texts and 'one word' in texts
    assert any(f['level'] == 'high' for f in r['flags'])

def test_ai_review_detects_duplicates(c):
    h1, h2 = reg(c, 'd1@x.so'), reg(c, 'd2@x.so')
    submit(c, h1); b = submit(c, h2).get_json()['id']
    r = c.get(f'/api/ai/review/{b}', headers=admin(c)).get_json()
    assert any('other application' in f['text'] for f in r['flags'])

def test_ai_insights_admin_only(c):
    assert c.get('/api/ai/admin/insights', headers=reg(c)).status_code == 403
    assert 'summary' in c.get('/api/ai/admin/insights', headers=admin(c)).get_json()

def test_ai_falls_back_when_llm_fails(c, monkeypatch):
    import ai
    monkeypatch.setenv('ANTHROPIC_API_KEY', 'bad')
    monkeypatch.setattr(ai, 'call_llm', lambda *a, **k: None)
    r = c.post('/api/ai/chat', json={'message': 'fees'}, headers=reg(c)).get_json()
    assert r['mode'] == 'local' and 'Fees by grade' in r['reply']
