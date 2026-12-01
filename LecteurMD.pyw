# -*- coding: utf-8 -*-
import base64
import ctypes
import json
import mimetypes
import os
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
import webbrowser
import winreg
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
UI_DIR = os.path.join(BASE_DIR, "ui")
DATA_DIR = os.path.join(BASE_DIR, "data")
HISTORY_PATH = os.path.join(DATA_DIR, "history.json")
SETTINGS_PATH = os.path.join(DATA_DIR, "settings.json")
PORT_FILE_PATH = os.path.join(DATA_DIR, "server.port")

STATE_LOCK = threading.Lock()
DIALOG_LOCK = threading.Lock()

ACTIVE_CLIENTS = {}
TARGET_TOKENS = {}
PENDING_HEARTBEAT_FILE = None
STARTUP_GRACE_UNTIL = 0.0
SERVER_PORT = 0
HTTP_SERVER = None


def get_pythonw_exe():
    exe_dir = os.path.dirname(sys.executable)
    candidate = os.path.join(exe_dir, "pythonw.exe")
    if os.path.isfile(candidate):
        return candidate
    return sys.executable


def default_settings():
    return {
        "zoom": 100,
        "theme": "light",
        "tocOpen": True,
        "historyOpen": True,
        "maxWidth": 0,
        "lastFile": "",
    }


def read_text_smart(path):
    with open(path, "rb") as f:
        raw = f.read()
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw[3:].decode("utf-8", errors="replace")
    if raw.startswith(b"\xff\xfe") or raw.startswith(b"\xfe\xff"):
        return raw.decode("utf-16", errors="replace")
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("cp1252", errors="replace")


def write_text_utf8(path, content):
    parent = os.path.dirname(path)
    if parent and not os.path.isdir(parent):
        os.makedirs(parent, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(content)


def load_json_file(path, fallback):
    try:
        if os.path.isfile(path):
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data
    except Exception:
        pass
    return fallback


def save_json_file(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def load_history_internal():
    data = load_json_file(HISTORY_PATH, [])
    return data if isinstance(data, list) else []


def sort_history_internal(history):
    history.sort(key=lambda item: (
        0 if item.get("pinned") else 1,
        -(datetime.fromisoformat(item["lastOpenedUtc"]).timestamp() if item.get("lastOpenedUtc") else 0.0)
    ))


def add_to_history_internal(history, full_path, pin_override=None):
    full_path = os.path.normpath(os.path.abspath(full_path))
    was_pinned = False
    kept = []
    for item in history:
        if os.path.normcase(item.get("path", "")) == os.path.normcase(full_path):
            was_pinned = bool(item.get("pinned"))
        else:
            kept.append(item)
    history[:] = kept

    new_item = {
        "path": full_path,
        "name": os.path.basename(full_path),
        "folder": os.path.dirname(full_path),
        "pinned": bool(pin_override) if pin_override is not None else was_pinned,
        "lastOpenedUtc": datetime.now(timezone.utc).isoformat(),
    }
    history.insert(0, new_item)
    sort_history_internal(history)


def save_history_internal(history):
    if len(history) > 60:
        i = len(history) - 1
        while i >= 0 and len(history) > 60:
            if not history[i].get("pinned"):
                history.pop(i)
            i -= 1
    save_json_file(HISTORY_PATH, history)


def load_settings_internal():
    s = default_settings()
    loaded = load_json_file(SETTINGS_PATH, {})
    if isinstance(loaded, dict):
        s.update(loaded)
    return s


def save_settings_internal(settings):
    save_json_file(SETTINGS_PATH, settings)


def find_profil_pro_dir():
    cur = BASE_DIR
    docs_fallback = ""
    for _ in range(7):
        base_lower = os.path.basename(cur).lower()
        if base_lower == "profilpro":
            return cur
        sibling_pp = os.path.join(cur, "ProfilPro")
        if os.path.isdir(sibling_pp):
            return sibling_pp
        if base_lower in ("документы", "documents"):
            docs_fallback = cur
            break
        parent = os.path.dirname(cur)
        if not parent or parent == cur:
            break
        cur = parent
    return docs_fallback


def collect_markdown_files_safe(root, max_depth=3, max_count=12):
    results = []
    root_depth = root.rstrip("\\/").count(os.sep)
    try:
        for dirpath, dirnames, filenames in os.walk(root):
            depth = dirpath.rstrip("\\/").count(os.sep) - root_depth
            dirnames[:] = sorted(
                d for d in dirnames
                if not d.startswith(".") and d.lower() not in ("lecteurmd", "node_modules", "__pycache__")
            )
            if depth > max_depth:
                dirnames[:] = []
                continue
            for fn in sorted(filenames, key=str.lower):
                if fn.lower().endswith(".md") and fn.lower() != "bienvenue_lecteurmd.md":
                    results.append(os.path.normpath(os.path.join(dirpath, fn)))
                    if len(results) >= max_count:
                        return results
    except Exception:
        pass
    return results


def ensure_initial_state(arg_file=None):
    os.makedirs(DATA_DIR, exist_ok=True)
    with STATE_LOCK:
        history = load_history_internal()
        settings = load_settings_internal()
        welcome_file = os.path.normpath(os.path.join(BASE_DIR, "Bienvenue_LecteurMD.md"))

        if not os.path.isfile(HISTORY_PATH) or len(history) == 0:
            if os.path.isfile(welcome_file):
                add_to_history_internal(history, welcome_file, pin_override=True)
                if not settings.get("lastFile"):
                    settings["lastFile"] = welcome_file

            profil_pro = find_profil_pro_dir()
            if profil_pro and os.path.isdir(profil_pro):
                for md in collect_markdown_files_safe(profil_pro, max_depth=3, max_count=12):
                    if os.path.normcase(md) != os.path.normcase(welcome_file):
                        add_to_history_internal(history, md, pin_override=False)

            if os.path.isfile(welcome_file):
                add_to_history_internal(history, welcome_file, pin_override=True)
            save_history_internal(history)
            save_settings_internal(settings)

        if arg_file and os.path.isfile(arg_file):
            full_arg = os.path.normpath(os.path.abspath(arg_file))
            add_to_history_internal(history, full_arg, pin_override=None)
            settings["lastFile"] = full_arg
            save_history_internal(history)
            save_settings_internal(settings)
        elif not settings.get("lastFile") or not os.path.isfile(settings["lastFile"]):
            if os.path.isfile(welcome_file):
                settings["lastFile"] = welcome_file
            elif history and os.path.isfile(history[0].get("path", "")):
                settings["lastFile"] = history[0]["path"]
            save_settings_internal(settings)


def associate_windows(open_dialog=False):
    try:
        exe_candidate = os.path.join(BASE_DIR, "LecteurMD.exe")
        if os.path.isfile(exe_candidate):
            cmd = f'"{exe_candidate}" "%1"'
        else:
            pythonw = get_pythonw_exe()
            script_path = os.path.abspath(__file__)
            cmd = f'"{pythonw}" "{script_path}" "%1"'
        prog_id = "LecteurMD.Document"
        icon_candidate = os.path.join(BASE_DIR, "LecteurMD.ico")
        icon_val = f"{icon_candidate},0" if os.path.isfile(icon_candidate) else ""

        # 1. ProgID LecteurMD.Document
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\{prog_id}") as k:
            winreg.SetValueEx(k, "", 0, winreg.REG_SZ, "Document Markdown (LecteurMD)")
            winreg.SetValueEx(k, "FriendlyAppName", 0, winreg.REG_SZ, "LecteurMD")
            if icon_val:
                with winreg.CreateKey(k, "DefaultIcon") as ik:
                    winreg.SetValueEx(ik, "", 0, winreg.REG_SZ, icon_val)
            with winreg.CreateKey(k, r"shell\open") as sk:
                winreg.SetValueEx(sk, "FriendlyAppName", 0, winreg.REG_SZ, "LecteurMD")
            with winreg.CreateKey(k, r"shell\open\command") as ck:
                winreg.SetValueEx(ck, "", 0, winreg.REG_SZ, cmd)

        # 2. Applications\LecteurMD.exe
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\Classes\Applications\LecteurMD.exe") as ak:
            winreg.SetValueEx(ak, "FriendlyAppName", 0, winreg.REG_SZ, "LecteurMD")
            if icon_val:
                with winreg.CreateKey(ak, "DefaultIcon") as ik:
                    winreg.SetValueEx(ik, "", 0, winreg.REG_SZ, icon_val)
            with winreg.CreateKey(ak, "SupportedTypes") as stk:
                winreg.SetValueEx(stk, ".md", 0, winreg.REG_SZ, "")
                winreg.SetValueEx(stk, ".markdown", 0, winreg.REG_SZ, "")
            with winreg.CreateKey(ak, r"shell\open\command") as ck:
                winreg.SetValueEx(ck, "", 0, winreg.REG_SZ, cmd)

        # 3. RegisteredApplications & Capabilities (Windows 10/11 Default Apps)
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\LecteurMD\Capabilities") as cap:
            winreg.SetValueEx(cap, "ApplicationName", 0, winreg.REG_SZ, "LecteurMD")
            winreg.SetValueEx(cap, "ApplicationDescription", 0, winreg.REG_SZ, "Lecteur et Éditeur Markdown Pur")
            with winreg.CreateKey(cap, "FileAssociations") as fa:
                winreg.SetValueEx(fa, ".md", 0, winreg.REG_SZ, prog_id)
                winreg.SetValueEx(fa, ".markdown", 0, winreg.REG_SZ, prog_id)

        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\RegisteredApplications") as ra:
            winreg.SetValueEx(ra, "LecteurMD", 0, winreg.REG_SZ, r"Software\LecteurMD\Capabilities")

        # 4. Extensions .md et .markdown + Explorer FileExts
        for ext in (".md", ".markdown"):
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\{ext}") as ek:
                winreg.SetValueEx(ek, "", 0, winreg.REG_SZ, prog_id)
                with winreg.CreateKey(ek, "OpenWithProgids") as ow:
                    winreg.SetValueEx(ow, prog_id, 0, winreg.REG_NONE, b"")
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{ext}\OpenWithProgids") as fow:
                winreg.SetValueEx(fow, prog_id, 0, winreg.REG_NONE, b"")

        try:
            ctypes.windll.shell32.SHChangeNotify(0x08000000, 0x0000, None, None)
        except Exception:
            pass

        if open_dialog:
            sample_md = os.path.join(BASE_DIR, "Bienvenue_LecteurMD.md")
            if os.path.isfile(sample_md):
                try:
                    subprocess.Popen(["rundll32.exe", "shell32.dll,OpenAs_RunDLL", sample_md])
                except Exception:
                    pass

        return True, "LecteurMD est enregistré dans Windows ! Sélectionnez « LecteurMD » puis « Toujours » dans la fenêtre Windows qui s'affiche."
    except Exception as ex:
        return False, f"Erreur lors de l'association Windows : {ex}"


def find_edge_path():
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        os.path.join(os.environ.get("LOCALAPPDATA", ""), r"Microsoft\Edge\Application\msedge.exe"),
    ]
    for c in candidates:
        if c and os.path.isfile(c):
            return c
    return None


def launch_browser_window(port, target_token=None):
    url = f"http://127.0.0.1:{port}/"
    if target_token:
        url += "?target=" + urllib.parse.quote(target_token)

    edge = find_edge_path()
    if edge:
        try:
            subprocess.Popen(
                [edge, f"--app={url}", "--new-window"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            return
        except Exception:
            pass

    try:
        webbrowser.open(url)
    except Exception:
        pass


def read_existing_port():
    try:
        if os.path.isfile(PORT_FILE_PATH):
            with open(PORT_FILE_PATH, "r", encoding="utf-8") as f:
                p = int(f.read().strip())
                if 0 < p < 65536:
                    return p
    except Exception:
        pass
    return 0


def ping_server(port):
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{port}/api/ping", method="GET")
        with urllib.request.urlopen(req, timeout=0.7) as resp:
            return resp.status == 200
    except Exception:
        return False


def send_open_target(port, file_path):
    try:
        payload = json.dumps({"path": file_path, "notifyActive": False}).encode("utf-8")
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/open-target",
            data=payload,
            headers={"Content-Type": "application/json; charset=utf-8"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=1.5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data.get("token")
    except Exception:
        return None


def run_tk_open_dialog(initial_dir):
    import tkinter as tk
    from tkinter import filedialog

    with DIALOG_LOCK:
        root = tk.Tk()
        try:
            root.withdraw()
            root.attributes("-topmost", True)
            root.lift()
            root.focus_force()
            root.update()
            kwargs = {
                "parent": root,
                "title": "Ouvrir un fichier Markdown",
                "filetypes": [
                    ("Fichiers Markdown", "*.md *.markdown *.txt"),
                    ("Tous les fichiers", "*.*"),
                ],
            }
            if initial_dir and os.path.isdir(initial_dir):
                kwargs["initialdir"] = initial_dir
            else:
                pp = find_profil_pro_dir()
                if pp and os.path.isdir(pp):
                    kwargs["initialdir"] = pp
            selected = filedialog.askopenfilename(**kwargs)
            return os.path.normpath(selected) if selected else ""
        finally:
            try:
                root.destroy()
            except Exception:
                pass


def run_tk_save_dialog(initial_dir, suggested_name):
    import tkinter as tk
    from tkinter import filedialog

    with DIALOG_LOCK:
        root = tk.Tk()
        try:
            root.withdraw()
            root.attributes("-topmost", True)
            root.lift()
            root.focus_force()
            root.update()
            kwargs = {
                "parent": root,
                "title": "Créer / Enregistrer un fichier Markdown",
                "defaultextension": ".md",
                "initialfile": suggested_name or "Nouveau_document.md",
                "filetypes": [
                    ("Fichier Markdown", "*.md"),
                    ("Tous les fichiers", "*.*"),
                ],
            }
            if initial_dir and os.path.isdir(initial_dir):
                kwargs["initialdir"] = initial_dir
            else:
                pp = find_profil_pro_dir()
                if pp and os.path.isdir(pp):
                    kwargs["initialdir"] = pp
            selected = filedialog.asksaveasfilename(**kwargs)
            return os.path.normpath(selected) if selected else ""
        finally:
            try:
                root.destroy()
            except Exception:
                pass


def search_matching_file(root, target_name, target_content, target_size, visited, max_depth=4, max_dirs=250):
    root_norm = os.path.normcase(os.path.abspath(root))
    if root_norm in visited or len(visited) >= max_dirs:
        return None

    root_depth = root.rstrip("\\/").count(os.sep)
    target_norm_content = (target_content or "").replace("\r\n", "\n").replace("\r", "\n")

    try:
        for dirpath, dirnames, filenames in os.walk(root):
            key = os.path.normcase(os.path.abspath(dirpath))
            if key in visited:
                dirnames[:] = []
                continue
            visited.add(key)
            if len(visited) >= max_dirs:
                dirnames[:] = []

            depth = dirpath.rstrip("\\/").count(os.sep) - root_depth
            if depth >= max_depth:
                dirnames[:] = []
            else:
                dirnames[:] = [
                    d for d in dirnames
                    if not d.startswith(".") and d.lower() not in ("node_modules", "__pycache__")
                ]

            for fn in filenames:
                if fn.lower() == target_name.lower():
                    candidate = os.path.normpath(os.path.join(dirpath, fn))
                    try:
                        if target_size is not None and int(target_size) >= 0:
                            if abs(os.path.getsize(candidate) - int(target_size)) <= 6:
                                return candidate
                        disk_content = read_text_smart(candidate).replace("\r\n", "\n").replace("\r", "\n")
                        if disk_content == target_norm_content:
                            return candidate
                    except Exception:
                        pass
    except Exception:
        pass
    return None


class LecteurHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        return

    def _send_bytes(self, status, data, content_type, no_store=False):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        if no_store:
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.end_headers()
        self.wfile.write(data)

    def _send_json(self, status, payload):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._send_bytes(status, raw, "application/json; charset=utf-8", no_store=True)

    def _serve_ui_file(self, filename, content_type):
        p = os.path.join(UI_DIR, filename)
        if not os.path.isfile(p):
            self._send_json(404, {"ok": False, "error": "Fichier UI introuvable"})
            return
        with open(p, "rb") as f:
            self._send_bytes(200, f.read(), content_type, no_store=True)

    def _read_json_body(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        if not raw:
            return {}
        data = json.loads(raw.decode("utf-8"))
        return data if isinstance(data, dict) else {}

    def do_GET(self):
        try:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)

            if path in ("/", "/index.html"):
                self._serve_ui_file("index.html", "text/html; charset=utf-8")
                return
            if path == "/app.css":
                self._serve_ui_file("app.css", "text/css; charset=utf-8")
                return
            if path == "/app.js":
                self._serve_ui_file("app.js", "application/javascript; charset=utf-8")
                return
            if path == "/favicon.ico":
                self._serve_ui_file("favicon.ico", "image/x-icon")
                return
            if path == "/icon.svg":
                self._serve_ui_file("icon.svg", "image/svg+xml; charset=utf-8")
                return
            if path == "/api/ping":
                self._send_json(200, {"ok": True, "port": SERVER_PORT})
                return
            if path == "/api/state":
                target_tok = (qs.get("target") or [""])[0]
                with STATE_LOCK:
                    history = load_history_internal()
                    settings = load_settings_internal()
                    last_file = settings.get("lastFile", "")
                    if target_tok and target_tok in TARGET_TOKENS:
                        last_file = TARGET_TOKENS.pop(target_tok)
                    self._send_json(200, {
                        "ok": True,
                        "lastFile": last_file,
                        "history": history,
                        "settings": settings,
                        "appDir": BASE_DIR,
                    })
                return
            if path == "/api/asset":
                self._handle_asset(qs)
                return

            self._send_json(404, {"ok": False, "error": "Endpoint introuvable"})
        except Exception as ex:
            self._send_json(500, {"ok": False, "error": str(ex)})

    def _handle_asset(self, qs):
        base_b64 = (qs.get("base") or [""])[0]
        rel = (qs.get("rel") or [""])[0]
        if not base_b64 or not rel:
            self._send_bytes(400, b"", "text/plain")
            return
        try:
            padded = base_b64.replace("-", "+").replace("_", "/")
            padded += "=" * ((4 - len(padded) % 4) % 4)
            base_path = base64.b64decode(padded).decode("utf-8")
            base_dir = os.path.dirname(base_path) or BASE_DIR
            rel_decoded = urllib.parse.unquote(rel).replace("/", os.sep)
            full_path = os.path.normpath(os.path.abspath(os.path.join(base_dir, rel_decoded)))
            if not os.path.isfile(full_path):
                self._send_bytes(404, b"", "text/plain")
                return
            mime, _ = mimetypes.guess_type(full_path)
            with open(full_path, "rb") as f:
                self._send_bytes(200, f.read(), mime or "application/octet-stream")
        except Exception:
            self._send_bytes(404, b"", "text/plain")

    def do_POST(self):
        global PENDING_HEARTBEAT_FILE, STARTUP_GRACE_UNTIL
        try:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            body = self._read_json_body()

            if path == "/api/heartbeat":
                cid = str(body.get("clientId") or "default")
                pending = None
                with STATE_LOCK:
                    ACTIVE_CLIENTS[cid] = time.time()
                    if PENDING_HEARTBEAT_FILE:
                        pending = PENDING_HEARTBEAT_FILE
                        PENDING_HEARTBEAT_FILE = None
                self._send_json(200, {"ok": True, "pendingFile": pending})
                return

            if path == "/api/bye":
                cid = str(body.get("clientId") or "")
                with STATE_LOCK:
                    if cid and cid in ACTIVE_CLIENTS:
                        ACTIVE_CLIENTS.pop(cid, None)
                    STARTUP_GRACE_UNTIL = min(STARTUP_GRACE_UNTIL, time.time() + 4.0)
                self._send_json(200, {"ok": True})
                return

            if path == "/api/open-target":
                fpath = str(body.get("path") or "")
                notify = bool(body.get("notifyActive"))
                token = None
                if fpath and os.path.isfile(fpath):
                    full_path = os.path.normpath(os.path.abspath(fpath))
                    with STATE_LOCK:
                        history = load_history_internal()
                        add_to_history_internal(history, full_path)
                        save_history_internal(history)
                        settings = load_settings_internal()
                        settings["lastFile"] = full_path
                        save_settings_internal(settings)
                        token = uuid.uuid4().hex
                        TARGET_TOKENS[token] = full_path
                        if notify:
                            PENDING_HEARTBEAT_FILE = full_path
                self._send_json(200, {"ok": True, "token": token})
                return

            if path == "/api/settings":
                with STATE_LOCK:
                    s = load_settings_internal()
                    if "zoom" in body:
                        s["zoom"] = max(50, min(250, int(body["zoom"])))
                    if "theme" in body:
                        s["theme"] = str(body["theme"])
                    if "tocOpen" in body:
                        s["tocOpen"] = bool(body["tocOpen"])
                    if "historyOpen" in body:
                        s["historyOpen"] = bool(body["historyOpen"])
                    if "maxWidth" in body:
                        mw_val = int(body["maxWidth"])
                        s["maxWidth"] = 0 if mw_val <= 0 else max(560, min(2400, mw_val))
                    if "lastFile" in body:
                        s["lastFile"] = str(body["lastFile"])
                    save_settings_internal(s)
                    self._send_json(200, {"ok": True, "settings": s})
                return

            if path == "/api/file/read":
                raw_path = str(body.get("path") or "")
                if not raw_path:
                    self._send_json(400, {"ok": False, "error": "Chemin vide"})
                    return
                full_path = os.path.normpath(os.path.abspath(raw_path))
                if not os.path.isfile(full_path):
                    self._send_json(404, {"ok": False, "error": f"Fichier introuvable : {full_path}"})
                    return
                content = read_text_smart(full_path)
                mtime = str(os.stat(full_path).st_mtime_ns)
                with STATE_LOCK:
                    history = load_history_internal()
                    add_to_history_internal(history, full_path)
                    save_history_internal(history)
                    settings = load_settings_internal()
                    settings["lastFile"] = full_path
                    save_settings_internal(settings)
                self._send_json(200, {
                    "ok": True,
                    "path": full_path,
                    "name": os.path.basename(full_path),
                    "folder": os.path.dirname(full_path),
                    "content": content,
                    "mtime": mtime,
                    "history": history,
                })
                return

            if path == "/api/file/save":
                raw_path = str(body.get("path") or "")
                content = str(body.get("content") if body.get("content") is not None else "")
                if not raw_path:
                    self._send_json(400, {"ok": False, "error": "Chemin vide"})
                    return
                full_path = os.path.normpath(os.path.abspath(raw_path))
                write_text_utf8(full_path, content)
                mtime = str(os.stat(full_path).st_mtime_ns)
                with STATE_LOCK:
                    history = load_history_internal()
                    add_to_history_internal(history, full_path)
                    save_history_internal(history)
                self._send_json(200, {
                    "ok": True,
                    "path": full_path,
                    "mtime": mtime,
                    "history": history,
                })
                return

            if path == "/api/file/check":
                raw_path = str(body.get("path") or "")
                client_mtime = str(body.get("mtime") or "")
                if not raw_path or not os.path.isfile(raw_path):
                    self._send_json(200, {"ok": True, "changed": False, "missing": True})
                    return
                cur_mtime = str(os.stat(raw_path).st_mtime_ns)
                if cur_mtime != client_mtime:
                    content = read_text_smart(raw_path)
                    self._send_json(200, {
                        "ok": True,
                        "changed": True,
                        "mtime": cur_mtime,
                        "content": content,
                    })
                else:
                    self._send_json(200, {"ok": True, "changed": False})
                return

            if path == "/api/dialog/open":
                selected = run_tk_open_dialog(str(body.get("initialDir") or ""))
                if not selected:
                    self._send_json(200, {"ok": False, "cancelled": True})
                else:
                    self._send_json(200, {"ok": True, "path": selected})
                return

            if path == "/api/dialog/new":
                initial_dir = str(body.get("initialDir") or "")
                suggested_name = str(body.get("suggestedName") or "Nouveau_document.md")
                suggested_content = body.get("content")
                selected = run_tk_save_dialog(initial_dir, suggested_name)
                if not selected:
                    self._send_json(200, {"ok": False, "cancelled": True})
                    return
                if not os.path.isfile(selected) or (suggested_content is not None and suggested_content != ""):
                    initial_text = str(suggested_content) if suggested_content else "# Nouveau document\n\n"
                    write_text_utf8(selected, initial_text)
                with STATE_LOCK:
                    history = load_history_internal()
                    add_to_history_internal(history, selected)
                    save_history_internal(history)
                self._send_json(200, {"ok": True, "path": selected})
                return

            if path == "/api/file/resolve-drop":
                name = str(body.get("name") or "")
                content = str(body.get("content") or "")
                size = body.get("size")
                if not name:
                    self._send_json(200, {"ok": True, "found": False})
                    return
                roots = []
                with STATE_LOCK:
                    s = load_settings_internal()
                    if s.get("lastFile"):
                        roots.append(os.path.dirname(s["lastFile"]))
                    for h in load_history_internal():
                        if h.get("folder") and h["folder"] not in roots:
                            roots.append(h["folder"])
                pp = find_profil_pro_dir()
                if pp:
                    roots.append(pp)
                roots.append(BASE_DIR)
                roots.append(os.path.join(os.path.expanduser("~"), "Desktop"))
                roots.append(os.path.join(os.path.expanduser("~"), "Documents"))

                visited = set()
                matched = None
                for r in roots:
                    if r and os.path.isdir(r):
                        matched = search_matching_file(r, name, content, size, visited)
                        if matched:
                            break
                if matched:
                    self._send_json(200, {"ok": True, "found": True, "path": matched})
                else:
                    self._send_json(200, {"ok": True, "found": False})
                return

            if path == "/api/file/resolve-link":
                base_path = str(body.get("basePath") or "")
                href = str(body.get("href") or "")
                if not base_path or not href:
                    self._send_json(200, {"ok": True, "exists": False})
                    return
                href = href.split("#", 1)[0]
                if not href:
                    self._send_json(200, {"ok": True, "exists": False})
                    return
                try:
                    decoded = urllib.parse.unquote(href).replace("/", os.sep)
                    base_dir = os.path.dirname(base_path) or BASE_DIR
                    candidate = os.path.normpath(os.path.abspath(os.path.join(base_dir, decoded)))
                    if os.path.isfile(candidate):
                        self._send_json(200, {"ok": True, "exists": True, "path": candidate})
                        return
                except Exception:
                    pass
                self._send_json(200, {"ok": True, "exists": False})
                return

            if path == "/api/history/pin":
                target = str(body.get("path") or "")
                with STATE_LOCK:
                    history = load_history_internal()
                    for item in history:
                        if os.path.normcase(item.get("path", "")) == os.path.normcase(target):
                            item["pinned"] = not bool(item.get("pinned"))
                            break
                    sort_history_internal(history)
                    save_history_internal(history)
                    self._send_json(200, {"ok": True, "history": history})
                return

            if path == "/api/history/remove":
                target = str(body.get("path") or "")
                with STATE_LOCK:
                    history = load_history_internal()
                    history = [
                        h for h in history
                        if os.path.normcase(h.get("path", "")) != os.path.normcase(target)
                    ]
                    save_history_internal(history)
                    self._send_json(200, {"ok": True, "history": history})
                return

            if path == "/api/windows/associate":
                ok, msg = associate_windows(open_dialog=True)
                self._send_json(200 if ok else 500, {"ok": ok, "message": msg})
                return

            self._send_json(404, {"ok": False, "error": "Endpoint introuvable"})
        except Exception as ex:
            self._send_json(500, {"ok": False, "error": str(ex)})


class QuietThreadingServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def cleanup_port_file():
    try:
        if os.path.isfile(PORT_FILE_PATH):
            with open(PORT_FILE_PATH, "r", encoding="utf-8") as f:
                val = f.read().strip()
            if val == str(SERVER_PORT):
                os.remove(PORT_FILE_PATH)
    except Exception:
        pass


def watch_idle_shutdown():
    while True:
        time.sleep(2.0)
        now = time.time()
        should_stop = False
        with STATE_LOCK:
            expired = [cid for cid, ts in ACTIVE_CLIENTS.items() if now - ts > 16.0]
            for cid in expired:
                ACTIVE_CLIENTS.pop(cid, None)
            if now > STARTUP_GRACE_UNTIL and len(ACTIVE_CLIENTS) == 0:
                should_stop = True

        if should_stop:
            try:
                if HTTP_SERVER is not None:
                    HTTP_SERVER.shutdown()
                    HTTP_SERVER.server_close()
            except Exception:
                pass
            cleanup_port_file()
            break


def main():
    global SERVER_PORT, HTTP_SERVER, STARTUP_GRACE_UNTIL

    args = sys.argv[1:]
    server_only = False
    associate_only = False
    arg_file = None

    for a in args:
        if not a:
            continue
        if a.lower() == "--server-only":
            server_only = True
        elif a.lower() == "--associate":
            associate_only = True
        elif arg_file is None:
            full = os.path.normpath(os.path.abspath(a))
            if os.path.isfile(full):
                arg_file = full

    if associate_only:
        ok, msg = associate_windows(open_dialog=True)
        try:
            print(msg)
        except Exception:
            pass
        sys.exit(0 if ok else 1)

    ensure_initial_state(arg_file)

    existing_port = read_existing_port()
    if existing_port > 0 and ping_server(existing_port):
        token = send_open_target(existing_port, arg_file) if arg_file else None
        if not server_only:
            launch_browser_window(existing_port, token)
        return

    initial_token = None
    if arg_file:
        initial_token = uuid.uuid4().hex
        with STATE_LOCK:
            TARGET_TOKENS[initial_token] = arg_file

    HTTP_SERVER = QuietThreadingServer(("127.0.0.1", 0), LecteurHandler)
    SERVER_PORT = HTTP_SERVER.server_port
    write_text_utf8(PORT_FILE_PATH, str(SERVER_PORT))
    STARTUP_GRACE_UNTIL = time.time() + 40.0

    if not server_only:
        launch_browser_window(SERVER_PORT, initial_token)

    watcher = threading.Thread(target=watch_idle_shutdown, daemon=True)
    watcher.start()

    try:
        HTTP_SERVER.serve_forever()
    finally:
        cleanup_port_file()


if __name__ == "__main__":
    main()
