"""
Database connection layer.

- If TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are set, use Turso (hosted
  SQLite / libSQL) over its HTTP pipeline API. Data then survives restarts
  and redeploys on hosts with ephemeral disks (e.g. Render free).
- Otherwise fall back to a local SQLite file (development and tests).

The Turso wrapper intentionally mimics the small slice of the sqlite3 API
this app uses: execute(sql, params).fetchone()/fetchall(), cursor.rowcount,
commit(), close(), and rows that support row["col"], row[0] and dict(row).
No extra dependency is needed: the HTTP calls use only the standard library.
"""

import base64
import json
import os
import sqlite3
import urllib.error
import urllib.request


class Row(dict):
    """dict row that also supports positional access, like sqlite3.Row."""

    def __init__(self, columns, values):
        super().__init__(zip(columns, values))
        self._values = list(values)

    def __getitem__(self, key):
        if isinstance(key, int):
            return self._values[key]
        return super().__getitem__(key)


class _Cursor:
    def __init__(self, rows, rowcount):
        self._rows = rows
        self.rowcount = rowcount

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return list(self._rows)

    def __iter__(self):
        return iter(self._rows)


def _encode(value):
    if value is None:
        return {"type": "null"}
    if isinstance(value, bool):
        return {"type": "integer", "value": str(int(value))}
    if isinstance(value, int):
        return {"type": "integer", "value": str(value)}
    if isinstance(value, float):
        return {"type": "float", "value": value}
    if isinstance(value, (bytes, bytearray)):
        return {"type": "blob", "base64": base64.b64encode(bytes(value)).decode()}
    return {"type": "text", "value": str(value)}


def _decode(cell):
    kind = cell.get("type")
    if kind == "null":
        return None
    if kind == "integer":
        return int(cell["value"])
    if kind == "float":
        return float(cell["value"])
    if kind == "blob":
        return base64.b64decode(cell["base64"])
    return cell.get("value")


class TursoConnection:
    """Minimal sqlite3-like connection speaking Turso's /v2/pipeline API."""

    def __init__(self, url, auth_token):
        base = url.strip().rstrip("/")
        if base.startswith("libsql://"):
            base = "https://" + base[len("libsql://"):]
        elif base.startswith("wss://"):
            base = "https://" + base[len("wss://"):]
        self._endpoint = base + "/v2/pipeline"
        self._token = auth_token

    def execute(self, sql, params=()):
        stmt = {"sql": sql}
        params = tuple(params or ())
        if params:
            stmt["args"] = [_encode(p) for p in params]
        payload = json.dumps({
            "requests": [
                {"type": "execute", "stmt": stmt},
                {"type": "close"},
            ]
        }).encode()
        request = urllib.request.Request(
            self._endpoint,
            data=payload,
            headers={
                "Authorization": f"Bearer {self._token}",
                "Content-Type": "application/json",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                data = json.loads(response.read().decode())
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode(errors="replace")[:300]
            raise sqlite3.OperationalError(
                f"Turso request failed ({exc.code}): {detail}"
            ) from exc
        except urllib.error.URLError as exc:
            raise sqlite3.OperationalError(f"Turso unreachable: {exc.reason}") from exc

        first = (data.get("results") or [{}])[0]
        if first.get("type") == "error":
            message = (first.get("error") or {}).get("message", "unknown Turso error")
            if "UNIQUE constraint" in message or "constraint failed" in message.lower():
                raise sqlite3.IntegrityError(message)
            raise sqlite3.OperationalError(message)

        result = first["response"]["result"]
        columns = [col["name"] for col in result.get("cols", [])]
        rows = [
            Row(columns, [_decode(cell) for cell in raw_row])
            for raw_row in result.get("rows", [])
        ]
        return _Cursor(rows, result.get("affected_row_count", 0))

    def commit(self):
        # Each pipeline statement autocommits on Turso; nothing to flush.
        pass

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()
        return False


def connect_db(local_path):
    """Return a Turso connection if configured, else a local SQLite one."""
    url = os.environ.get("TURSO_DATABASE_URL", "").strip()
    token = os.environ.get("TURSO_AUTH_TOKEN", "").strip()
    if url and token:
        return TursoConnection(url, token)
    conn = sqlite3.connect(local_path)
    conn.row_factory = sqlite3.Row
    return conn


def using_turso():
    return bool(
        os.environ.get("TURSO_DATABASE_URL", "").strip()
        and os.environ.get("TURSO_AUTH_TOKEN", "").strip()
    )
