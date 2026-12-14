"""Azure Infrastructure Tracker web server. Run with python app.py."""
import argparse
import base64
from contextlib import closing
import getpass
import hashlib
import hmac
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import sqlite3
import threading
import time
import zipfile
from urllib.parse import urlsplit, parse_qs

from tracker.azure import collect, collection_design
from tracker.design import CATALOG, REVIEW_TEAMS
from tracker.domain import Problem, evaluate, instant, now, project, require
from tracker.sample import DEMO_REVIEWERS, PEOPLE, initial
from tracker.icons import PACK as ICON_PACK, ICONS
from tracker.workflow import change

ROOT = Path(__file__).resolve().parent
ASSETS = {"/": ("index.html", "text/html; charset=utf-8"), "/app.js": ("app.js", "text/javascript"),
          "/review.js": ("review.js", "text/javascript"), "/workflow.js": ("workflow.js", "text/javascript"), "/style.css": ("style.css", "text/css"),
          "/mark.svg": ("mark.svg", "image/svg+xml")}
ASSETS["/operations.js"]=("operations.js","text/javascript")
ASSETS["/operations.css"]=("operations.css","text/css")
ASSETS["/design.js"]=("design.js","text/javascript")
ASSETS["/design.css"]=("design.css","text/css")


def db(path):
    return sqlite3.connect(path, timeout=15)


def initialize(path, empty=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(db(path)) as con, con:
        con.executescript("""
            CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY, role TEXT NOT NULL, salt BLOB NOT NULL, hash BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, name TEXT NOT NULL, expires REAL NOT NULL);
        """)
        if not con.execute("SELECT 1 FROM workspace").fetchone():
            state = initial()
            if empty:
                state["versions"] = [dict(id=0, time=now().isoformat(), actor="System", data=dict(name="New landing zone", environment="Unconfigured", resources=[], units=[]))]
                state["snapshots"] = [dict(id=0, data=dict(source="No inventory", observedAt="1970-01-01T00:00:00+00:00", resources=[], coverage={}))]
                state.update(proposals=[], events=[], owners={}, blockers={})
                state["sample"]=False
            con.execute("INSERT INTO workspace VALUES(1,?)", (json.dumps(state),))


def load(con):
    return json.loads(con.execute("SELECT data FROM workspace WHERE id=1").fetchone()[0])


def password_hash(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)


def scheduled_collection(path, minutes, stop):
    while not stop.wait(minutes * 60):
        try:
            with closing(db(path)) as con:
                before = load(con)
                baseline = before["versions"][-1]
                if not baseline["data"]["resources"]:
                    continue
                design = collection_design(before)
                try:
                    snapshot = collect(design)
                    error = None
                except (Problem, OSError) as exc:
                    snapshot, error = None, str(exc)
                con.execute("BEGIN IMMEDIATE")
                state = load(con)
                if (state["versions"][-1]["id"] != baseline["id"] or state["snapshots"][-1]["id"] != before["snapshots"][-1]["id"]
                        or collection_design(state) != design):
                    continue
                if error:
                    state["events"].append(dict(id=len(state["events"])+1, time=now().isoformat(), actor="Azure collector",
                                                action="Scheduled sync failed", detail=error))
                    state["rev"] += 1
                else:
                    change(state, "inventory", {"data":snapshot}, "Azure collector", "Engineer")
                con.execute("UPDATE workspace SET data=? WHERE id=1", (json.dumps(state),))
                con.commit()
        except (Problem, sqlite3.Error) as error:
            print(f"Scheduled sync could not commit: {error}", flush=True)


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, data, mime="application/json", cookie=None, download=False):
        payload = json.dumps(data, allow_nan=False).encode() if mime == "application/json" else data
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        if download:
            self.send_header("Content-Disposition", "attachment")
        self.end_headers()
        self.wfile.write(payload)

    def identity(self, con):
        cookie = SimpleCookie()
        cookie.load(self.headers.get("Cookie", ""))
        session = cookie.get("atlas_session")
        name = None
        if session:
            prefix = "demo-" if self.server.demo else "user-"
            row = con.execute("SELECT name FROM sessions WHERE token=? AND expires>?", (session.value,time.time())).fetchone() if session.value.startswith(prefix) else None
            name = row and row[0]
        if self.server.demo:
            name = name if name in PEOPLE else "Maya Chen"
            return name, PEOPLE[name]
        row = con.execute("SELECT name,role FROM users WHERE name=?", (name,)).fetchone()
        require(row, "Sign in to your workspace.", 401)
        return row

    def session(self, con, path, body):
        name = body.get("name")
        if self.server.demo:
            require(name in PEOPLE, "Choose a workspace persona.")
        else:
            row = con.execute("SELECT salt,hash FROM users WHERE name=?", (name,)).fetchone()
            require(isinstance(body.get("password"), str) and row and hmac.compare_digest(password_hash(body["password"],row[0]),row[1]), "Sign-in failed.", 401)
        token = ("demo-" if self.server.demo else "user-") + secrets.token_urlsafe(32)
        con.execute("DELETE FROM sessions WHERE expires<?", (time.time(),))
        con.execute("INSERT INTO sessions VALUES(?,?,?)", (token,name,time.time()+43200))
        con.commit()
        self.reply(200, {"ok":True}, cookie=f"atlas_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200")

    def route(self, con, post):
        parsed = urlsplit(self.path)
        path = parsed.path
        host = self.headers.get("Host", "")
        if self.server.demo:
            require(host.split(":")[0].lower() in ("127.0.0.1","localhost"), "Local demo requires a loopback hostname.", 403)
        if post:
            origin = self.headers.get("Origin")
            require(not origin or urlsplit(origin).netloc == host, "Request origin differs from workspace.", 403)
            require(self.headers.get_content_type() == "application/json", "Use application/json.", 415)
            size = int(self.headers.get("Content-Length", 0))
            require(0 < size <= 4_000_000, "Request exceeds the import limit.", 413)
            body = json.loads(self.rfile.read(size))
            require(isinstance(body, dict), "Send a JSON object.")
            if path == "/api/session":
                return self.session(con, path, body)
        elif path in ASSETS:
            name, mime = ASSETS[path]
            return self.reply(200, (ROOT/"web"/name).read_bytes(), mime)
        elif path.startswith("/icons/") and path[7:] in ICONS:
            with zipfile.ZipFile(ICON_PACK) as archive:
                return self.reply(200,archive.read(ICONS[path[7:]]),"image/svg+xml")
        actor, role = self.identity(con)
        if post and path == "/api/logout":
            cookie = SimpleCookie(self.headers.get("Cookie",""))
            if "atlas_session" in cookie:
                con.execute("DELETE FROM sessions WHERE token=?", (cookie["atlas_session"].value,))
                con.commit()
            return self.reply(200, {"ok":True}, cookie="atlas_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0")
        if post:
            require(path.startswith("/api/actions/"), "Unknown endpoint.", 404)
            cmd = path.rsplit("/",1)[-1]
            if cmd == "azure":
                require(role in ("Engineer","Validator"), "Collector permission required.", 403)
                current = load(con)
                require(current["rev"] == body.get("rev"), "Workspace changed. Refresh before syncing.", 409)
                body["data"] = collect(collection_design(current))
                cmd = "inventory"
            con.execute("BEGIN IMMEDIATE")
            s = load(con)
            if self.server.demo:
                s.setdefault("reviewers", DEMO_REVIEWERS.copy())
            require(body.get("rev") == s["rev"], "The workspace changed. Close this dialog, refresh and review the latest revision.", 409)
            people = PEOPLE if self.server.demo else dict(con.execute("SELECT name,role FROM users"))
            change(s, cmd, body, actor, role, people)
            con.execute("UPDATE workspace SET data=? WHERE id=1", (json.dumps(s, allow_nan=False),))
            con.commit()
            return self.reply(200, {"revision":s["rev"]})
        s = load(con)
        if path == "/api/state":
            names = PEOPLE if self.server.demo else dict(con.execute("SELECT name,role FROM users"))
            return self.reply(200, dict(rev=s["rev"], actor=actor, role=role, demo=self.server.demo, people=names,
                sample=s.get("sample",False) or any(i["data"]["source"]=="Sample inventory export" for i in s["snapshots"]),
                view=project(s), baseline=s["versions"][-1], inventory=s["snapshots"][-1], draft=s["draft"],
                versions=[{k:v for k,v in item.items() if k!="data"} for item in s["versions"]],
                snapshots=[dict(id=i["id"], source=i["data"]["source"], observedAt=i["data"]["observedAt"]) for i in s["snapshots"]],
                proposals=s["proposals"], events=s["events"], catalog=CATALOG, reviewTeams=REVIEW_TEAMS,
                reviewers=s.get("reviewers", DEMO_REVIEWERS if self.server.demo else {})))
        if path == "/api/history":
            q = parse_qs(parsed.query)
            version, snapshot = (int(q.get(key, ["-1"])[0]) for key in ("version","snapshot"))
            v = next((v for v in s["versions"] if v["id"] == version), None)
            i = next((i for i in s["snapshots"] if i["id"] == snapshot), None)
            require(v and i, "Historical input unavailable.", 404)
            compared_at = i["data"]["observedAt"]
            if "proposal" in q:
                proposal = next((p for p in s["proposals"] if p["id"] == int(q["proposal"][0])), None)
                require(proposal, "Historical proposal unavailable.", 404)
                if q.get("phase") == ["decision"]:
                    require(proposal.get("decisionAt") and proposal.get("decisionSnapshot")==snapshot and proposal["version"]==version,
                            "The requested comparison does not match this decision.", 404)
                    compared_at = proposal["decisionAt"]
                else:
                    require(proposal["snapshot"]==snapshot and proposal["version"]==version, "The requested inputs do not match this proposal.", 404)
                    compared_at = proposal.get("submittedAt", proposal["created"])
            return self.reply(200, dict(version=v, snapshot=i, ruleVersion="1", resources=evaluate(v["data"], i["data"], instant(compared_at))))
        if path.startswith("/api/files/"):
            file = s["files"].get(path.rsplit("/",1)[-1])
            require(file, "Attachment unavailable.", 404)
            return self.reply(200, base64.b64decode(file), "application/octet-stream", download=True)
        raise Problem("Page not found.", 404)

    def handle_request(self, post):
        try:
            with closing(db(self.server.path)) as con:
                self.route(con, post)
        except Problem as e:
            self.reply(e.status, {"error":str(e)})
        except (ValueError, TypeError, UnicodeError, RecursionError):
            self.reply(400, {"error":"Invalid request data. Check the fields and JSON types."})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            import traceback
            traceback.print_exc()
            self.reply(500, {"error":"The server could not complete this request."})

    def do_GET(self):
        self.handle_request(False)

    def do_POST(self):
        self.handle_request(True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=ROOT/"data"/"tracker.sqlite3")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--sync-minutes", type=int, default=0, help="Periodically collect bound Azure resources (0 disables scheduling).")
    parser.add_argument("--empty", action="store_true", help="Initialize a new database without sample data.")
    parser.add_argument("--add-user", metavar="NAME")
    parser.add_argument("--role", choices=sorted(set(PEOPLE.values())), default="Engineer")
    args = parser.parse_args()
    if args.sync_minutes < 0:
        parser.error("Choose a non-negative sync interval.")
    initialize(args.db, args.empty)
    with closing(db(args.db)) as con, con:
        if args.add_user:
            password = getpass.getpass("Workspace password (12+ characters): ")
            if len(password)<12:
                parser.error("Choose a password of at least 12 characters.")
            salt = secrets.token_bytes(16)
            con.execute("INSERT INTO users VALUES(?,?,?,?)", (args.add_user,args.role,salt,password_hash(password,salt)))
            return
        demo = not con.execute("SELECT 1 FROM users LIMIT 1").fetchone()
    if demo and args.host not in ("localhost","127.0.0.1"):
        parser.error("Configure user accounts before binding a shared workspace.")
    server = ThreadingHTTPServer((args.host,args.port),Handler)
    server.demo, server.path = demo, args.db
    stop = threading.Event()
    if args.sync_minutes:
        threading.Thread(target=scheduled_collection, args=(args.db,args.sync_minutes,stop), daemon=True).start()
    print(f"Azure Infrastructure Tracker running at http://{args.host}:{server.server_port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
        server.server_close()


if __name__ == "__main__":
    main()
