#!/usr/bin/env python3
"""codemode_verify.py - prove, in a real terminal session, whether Claude Code starts in Code Mode
on this machine.  Linux port of the Windows handbook tool.

    python3 codemode_verify.py control    the UNPATCHED binary must be refused, with the gateway reason
    python3 codemode_verify.py positive   the binary must start in Code Mode
    python3 codemode_verify.py negative   with the switch off everywhere, no Code Mode output at all
    python3 codemode_verify.py task       like positive, then a small tool task must run through the REPL tool
    python3 codemode_verify.py desktop    a Claude Desktop style session must be offered the REPL tool

Optional: --file <path to the Claude Code binary>  (default: the one the `claude` command starts;
                   in desktop mode: the newest copy under ~/.claude/remote/ccd-cli, because a Desktop
                   session never runs the npm build)
          --mock   send the API traffic to a local stand-in that only records it, instead of to the
                   API route in your settings.  control / positive / negative then run without any
                   real request; task cannot run with it.  desktop always uses the stand-in.

Testing aids, not needed in the normal procedure:
  --via-shell        provide the switch through the shell environment instead of settings.json
  --fresh-consent    behave like a machine that has never answered the consent dialog
  --assume-consent   behave like a machine that has answered the consent dialog (desktop mode)
  --assume-switch    behave as if the switch were in settings.json (desktop mode)
  --first-party      desktop mode: start like a first-party Desktop session (claude-desktop)

How it works
  * control / positive / negative / task start Claude Code in a real pseudo terminal, read what is
    on screen, and answer the two dialogs themselves (folder trust, Code Mode consent) by moving the
    highlight to "Yes" - never by pressing Enter blindly.
  * desktop starts the binary the way Claude Desktop starts it on an SSH host (stream-json input and
    output, permission prompts over stdio, entry point "claude-desktop-3p"), sends one message, and
    looks at the tools the first API request asks for.  The request goes to the local stand-in.
  * Both use a private copy of the configuration (their own CLAUDE_CONFIG_DIR), so the user's own
    settings, history and consent record are not touched.  The copy is deleted afterwards.
  * Output is ASCII only.  The last line is always "RESULT: PASS - ..." or "RESULT: FAIL - ...".
    Exit code 0 on PASS, 1 otherwise.
  * "control" needs an UNPATCHED binary: run it before codemode_patch.py --apply.
"""
import argparse
import atexit
import codecs
import fcntl
import glob
import http.server
import importlib.util
import json
import os
import pty
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
import unicodedata

ENV_KEY = "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE"
PROMPT = ("Read notes.md and README.md in the current directory and list every markdown link "
          "that points to a file that does not exist. Reply with just the list, nothing else.")
STATES = [
    ("consent", "turn on Code Mode"),
    ("on", "Code Mode (experimental) is on"),
    ("refused", "Code Mode (experimental) isn't available"),
    ("declined", "is off for this session"),
    ("trust", "trust this folder"),
]
DESKTOP_ENTRYPOINT = "claude-desktop-3p"
STAND_IN_TOKEN = "codemode-verify-stand-in"
LAST_SCREEN = os.path.join(tempfile.gettempdir(), "codemode-verify-last-screen.txt")
HERE = os.path.dirname(os.path.abspath(__file__))
CONSENT_KEYS = ("codeModeCaveatsAcceptedV1", "codeModeAutoModeCaveatAcceptedV1")


def say(text=""):
    sys.stdout.write(text.encode("ascii", "replace").decode("ascii") + "\n")
    sys.stdout.flush()


# ------------------------------------------------------------ screen model ----

class Screen:
    """Good enough for cursor-addressed TUIs: CUP/CUU.., ED/EL, scroll, ECH, wrap, wide chars."""

    def __init__(self, cols=140, rows=45):
        self.w, self.h = cols, rows
        self.reset()

    def reset(self):
        self.buf = [[" "] * self.w for _ in range(self.h)]
        self.x = self.y = 0
        self.saved = (0, 0)

    def _scroll(self, n=1):
        for _ in range(n):
            self.buf.pop(0)
            self.buf.append([" "] * self.w)

    def _put(self, ch):
        wide = unicodedata.east_asian_width(ch) in ("W", "F")
        if self.x >= self.w:
            self.x, self.y = 0, self.y + 1
            if self.y >= self.h:
                self.y = self.h - 1
                self._scroll()
        self.buf[self.y][self.x] = ch
        self.x += 2 if wide else 1
        if wide and self.x - 1 < self.w:
            self.buf[self.y][self.x - 1] = ""

    def feed(self, text):
        i, n = 0, len(text)
        while i < n:
            ch = text[i]
            if ch == "\x1b":
                i = self._escape(text, i + 1)
                continue
            if ch == "\r":
                self.x = 0
            elif ch == "\n":
                self.y += 1
                if self.y >= self.h:
                    self.y = self.h - 1
                    self._scroll()
            elif ch == "\b":
                self.x = max(0, self.x - 1)
            elif ch == "\t":
                self.x = min(self.w - 1, (self.x // 8 + 1) * 8)
            elif ch >= " ":
                self._put(ch)
            i += 1

    def _escape(self, t, i):
        if i >= len(t):
            return i
        c = t[i]
        if c == "[":
            j = i + 1
            while j < len(t) and not ("@" <= t[j] <= "~"):
                j += 1
            if j >= len(t):
                return j
            return self._csi(t[i + 1:j], t[j], j + 1)
        if c == "]":
            j, k2 = t.find("\x07", i), t.find("\x1b\\", i)
            ends = [e for e in (j, k2) if e >= 0]
            return (min(ends) + (1 if min(ends) == j else 2)) if ends else len(t)
        if c in "()*+":
            return i + 2
        if c == "7":
            self.saved = (self.x, self.y)
        elif c == "8":
            self.x, self.y = self.saved
        elif c == "D":
            self.y += 1
            if self.y >= self.h:
                self.y = self.h - 1
                self._scroll()
        elif c == "M":
            self.y -= 1
            if self.y < 0:
                self.y = 0
                self.buf.insert(0, [" "] * self.w)
                self.buf.pop()
        elif c == "E":
            self.x, self.y = 0, min(self.h - 1, self.y + 1)
        elif c == "c":
            self.reset()
        return i + 1

    def _csi(self, params, final, nxt):
        priv = params.startswith("?")
        ps = [int(p) if p.isdigit() else 0 for p in params.lstrip("?<>=").split(";")] or [0]
        a = ps[0] if ps else 0
        b = ps[1] if len(ps) > 1 else 1
        if final in "Hf":
            self.y = max(0, min(self.h - 1, (a or 1) - 1))
            self.x = max(0, min(self.w - 1, b - 1))
        elif final == "A":
            self.y = max(0, self.y - max(1, a))
        elif final == "B":
            self.y = min(self.h - 1, self.y + max(1, a))
        elif final == "C":
            self.x = min(self.w - 1, self.x + max(1, a))
        elif final == "D":
            self.x = max(0, self.x - max(1, a))
        elif final == "G":
            self.x = max(0, min(self.w - 1, (a or 1) - 1))
        elif final == "d":
            self.y = max(0, min(self.h - 1, (a or 1) - 1))
        elif final == "J":
            if a in (2, 3):
                self.buf = [[" "] * self.w for _ in range(self.h)]
            elif a == 0:
                self._csi("", "K", nxt)
                for yy in range(self.y + 1, self.h):
                    self.buf[yy] = [" "] * self.w
            elif a == 1:
                self._csi("1", "K", nxt)
                for yy in range(self.y):
                    self.buf[yy] = [" "] * self.w
        elif final == "K":
            if a == 0:
                for xx in range(self.x, self.w):
                    self.buf[self.y][xx] = " "
            elif a == 1:
                for xx in range(min(self.x + 1, self.w)):
                    self.buf[self.y][xx] = " "
            else:
                self.buf[self.y] = [" "] * self.w
        elif final == "X":
            for xx in range(self.x, min(self.w, self.x + a)):
                self.buf[self.y][xx] = " "
        elif final == "S":
            self._scroll(max(1, a))
        elif final == "T":
            for _ in range(max(1, a)):
                self.buf.insert(0, [" "] * self.w)
                self.buf.pop()
        elif final == "L":
            for _ in range(max(1, a)):
                self.buf.insert(self.y, [" "] * self.w)
                self.buf.pop()
        elif final == "M":
            for _ in range(max(1, a)):
                self.buf.pop(self.y)
                self.buf.append([" "] * self.w)
        elif final == "@":
            row = self.buf[self.y]
            row[self.x:self.x] = [" "] * max(1, a)
            del row[self.w:]
        elif final == "P":
            row = self.buf[self.y]
            del row[self.x:self.x + max(1, a)]
            row.extend([" "] * (self.w - len(row)))
        elif final == "s":
            self.saved = (self.x, self.y)
        elif final == "u" and not priv:        # CSI ? u asks for the keyboard flags (Kitty); it moves nothing
            self.x, self.y = self.saved
        elif final in "hl" and priv and "1049" in params:
            self.buf = [[" "] * self.w for _ in range(self.h)]
            self.x = self.y = 0
        return nxt

    def text(self):
        lines = ["".join(r).rstrip() for r in self.buf]
        while lines and not lines[-1]:
            lines.pop()
        return "\n".join(lines)


# ------------------------------------------------------------- pty driver ----

class Pty:
    """The child gets a real pseudo terminal (its own session, with the terminal as controlling tty)."""

    def __init__(self, argv, env, cwd, cols=140, rows=45):
        self.master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

        def child():
            os.setsid()
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
        self.p = subprocess.Popen(argv, stdin=slave, stdout=slave, stderr=slave, env=env, cwd=cwd,
                                  preexec_fn=child, close_fds=True)
        os.close(slave)
        self.screen = Screen(cols, rows)
        self.alive = True
        self._lock = threading.Lock()
        self._decoder = codecs.getincrementaldecoder("utf-8")("replace")
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self):
        while True:
            try:
                data = os.read(self.master, 65536)
            except OSError:                        # EIO once the child has closed the terminal
                break
            if not data:
                break
            with self._lock:
                self.screen.feed(self._decoder.decode(data))
        self.alive = False

    def send(self, s):
        os.write(self.master, s.encode("utf-8"))

    def text(self):
        with self._lock:
            return self.screen.text()

    def wait_for(self, patterns, timeout):
        """First label whose needle appears on the whitespace-stripped screen; "timeout" otherwise."""
        end = time.time() + timeout
        while time.time() < end:
            flat = re.sub(r"\s+", "", self.text())
            for label, needle in patterns:
                if re.sub(r"\s+", "", needle) in flat:
                    return label
            time.sleep(0.5)
        return "timeout"

    def wait_gone(self, needle, timeout):
        end = time.time() + timeout
        while time.time() < end:
            if re.sub(r"\s+", "", needle) not in re.sub(r"\s+", "", self.text()):
                return True
            time.sleep(0.4)
        return False

    def wait_idle(self, minimum, maximum):
        last, same_since, start = self.text(), time.time(), time.time()
        while time.time() - start < maximum:
            time.sleep(1.5)
            cur = self.text()
            if cur != last:
                last, same_since = cur, time.time()
            elif time.time() - same_since > 10 and time.time() - start > minimum:
                return "idle"
        return "timeout"

    def exited(self):
        return self.p.poll() is not None

    def close(self):
        if not self.exited():
            try:
                self.p.terminate()
                self.p.wait(timeout=5)
            except Exception:
                self.p.kill()
                self.p.wait()
        try:
            os.close(self.master)
        except OSError:
            pass


# ---------------------------------------------------------- local stand-in ----

class Mock:
    """Stands in for the API on 127.0.0.1: records every request (tool names, model, system prompt
    size) and answers 400, so nothing reaches a real endpoint."""

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            self._handle(b"")

        def do_POST(self):
            self._handle(self.rfile.read(int(self.headers.get("Content-Length") or 0)))

        def _handle(self, raw):
            rec = {"method": self.command, "path": self.path}
            try:
                j = json.loads(raw)
                rec["tools"] = [x.get("name") for x in j.get("tools", []) if isinstance(x, dict)]
                rec["model"] = j.get("model")
                system = j.get("system", "")
                rec["system_chars"] = len(system) if isinstance(system, str) else len(json.dumps(system))
                rec["mentions_code_mode"] = "code mode" in json.dumps(system).lower()
            except Exception as ex:
                rec["not_json"] = type(ex).__name__
            self.server.records.append(rec)
            body = json.dumps({"type": "error", "error": {"type": "invalid_request_error", "message":
                                    "codemode_verify: local stand-in endpoint; the request was recorded and not forwarded"}}).encode()
            self.send_response(400)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    def __init__(self):
        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), self.Handler)
        self.srv.daemon_threads = True
        self.records = self.srv.records = []
        self.url = "http://127.0.0.1:%d" % self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def stop(self):
        self.srv.shutdown()
        self.srv.server_close()


# --------------------------------------------------------------- the session ----

def find_binary(explicit):
    if explicit:
        return os.path.abspath(explicit) if os.path.isfile(explicit) else None
    shim = shutil.which("claude")
    if shim:
        real = os.path.realpath(shim)
        if os.path.isfile(real) and os.path.getsize(real) > 50_000_000:
            return real
    return None


def desktop_binary():
    """-> (path, how it was chosen).  A Desktop session runs the copy Desktop installed under
    ~/.claude/remote/ccd-cli, never the npm build the `claude` command starts; without --file the newest
    copy is checked.  (None, None) when Desktop has not installed one on this machine."""
    copies = patch_module().remote_copies()
    if not copies:
        return None, None
    how = "the newest copy under ~/.claude/remote/ccd-cli"
    if len(copies) > 1:
        how += " (older copies here: %s)" % ", ".join(os.path.basename(c) for c in copies[1:])
    return copies[0], how


def user_settings():
    path = os.path.join(os.path.expanduser("~"), ".claude", "settings.json")
    if os.path.isfile(path):
        with open(path, encoding="utf-8-sig") as f:
            return json.load(f)
    return {}


def user_state():
    path = os.path.join(os.path.expanduser("~"), ".claude.json")
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    return {}


def private_config(work, env_block, switch_in_settings, consent, model=None):
    """A private CLAUDE_CONFIG_DIR: the env block and model of the user's settings (with the switch
    set or removed as asked) and a copy of the onboarding / feature-flag state."""
    cfg, proj = os.path.join(work, "cfg"), os.path.join(work, "proj")
    os.makedirs(cfg)
    os.makedirs(proj)
    if switch_in_settings:
        env_block[ENV_KEY] = "1"
    else:
        env_block.pop(ENV_KEY, None)
    settings = {"env": env_block}
    if isinstance(model, str) and model:
        settings["model"] = model
    with open(os.path.join(cfg, "settings.json"), "w", encoding="utf-8") as f:
        json.dump(settings, f, indent=2)
    state = user_state()
    state.setdefault("projects", {})[proj] = {"allowedTools": [], "hasTrustDialogAccepted": True}
    state["hasCompletedOnboarding"] = True
    state.setdefault("theme", "dark")
    if consent == "fresh":
        for k in [k for k in state if k.lower().startswith("codemode")]:
            del state[k]
    elif consent == "accepted":
        for k in CONSENT_KEYS:
            state[k] = True
    with open(os.path.join(cfg, ".claude.json"), "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2)
    with open(os.path.join(proj, "notes.md"), "w", encoding="utf-8") as f:
        f.write("# notes\n\n- [missing](nope.md)\n- [present](README.md)\n")
    with open(os.path.join(proj, "README.md"), "w", encoding="utf-8") as f:
        f.write("# readme\n")
    return cfg, proj, state


def route_to_stand_in(env_block, mock, host_token=False):
    """The model defaults stay; the route points at the stand-in and a stand-in token takes the place
    of the real credentials.  A token in the settings is used without any dialog, like the token of a
    gateway; a stand-in API key in the process environment would make Claude Code ask whether to use it.
    host_token: a Desktop session gets its credentials from the Desktop host, not from the settings;
    the stand-in token is then handed over the same way (see run_desktop)."""
    env_block["ANTHROPIC_BASE_URL"] = mock.url
    for k in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_CUSTOM_OAUTH_URL",
              "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_UNIX_SOCKET"):
        env_block.pop(k, None)
    if not host_token:
        env_block["ANTHROPIC_AUTH_TOKEN"] = STAND_IN_TOKEN


def selected_option(p):
    for line in p.text().splitlines():
        s = line.strip()
        if s.startswith(">") or s.startswith("\u276f"):
            return s
    return ""


def choose_yes(p, tries=6):
    """Move the dialog highlight to the "Yes" option, then confirm."""
    for _ in range(tries):
        if "yes" in selected_option(p).lower():
            time.sleep(0.3)
            p.send("\r")
            return True
        p.send("\x1b[B")                      # arrow down
        time.sleep(0.6)
    return False


def type_text(p, s):
    for i in range(0, len(s), 24):
        p.send(s[i:i + 24])
        time.sleep(0.05)
    time.sleep(0.4)
    p.send("\r")


def banner_text(p):
    return " ".join(l.strip() for l in p.text().splitlines() if "Code Mode" in l)


def transcript_tools(cfg):
    files = sorted(glob.glob(os.path.join(cfg, "projects", "*", "*.jsonl")), key=os.path.getmtime)
    tools = []
    for path in files:
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                try:
                    content = (json.loads(line).get("message") or {}).get("content")
                except Exception:
                    continue
                if isinstance(content, list):
                    tools += [c.get("name") for c in content if isinstance(c, dict) and c.get("type") == "tool_use"]
    return tools


def base_env():
    env = {k: v for k, v in os.environ.items() if not k.startswith("CLAUDE_")}
    env.setdefault("TERM", "xterm-256color")
    env.setdefault("DISABLE_AUTOUPDATER", "1")
    return env


def run_terminal(mode, exe, via_shell_force=False, consent="keep", mock=None):
    work = tempfile.mkdtemp(prefix="codemode-verify-")
    atexit.register(shutil.rmtree, work, True)      # holds a copy of the user's config: always delete it
    user = user_settings()
    env_block = dict(user.get("env") or {})
    in_settings = env_block.get(ENV_KEY) == "1"
    via_shell = mode == "control" or via_shell_force or (mode in ("positive", "task") and not in_settings)
    if mock:
        route_to_stand_in(env_block, mock)
    cfg, proj, _ = private_config(work, env_block, in_settings, consent, user.get("model"))
    env = base_env()
    if mock:
        env = {k: v for k, v in env.items() if not k.startswith("ANTHROPIC_")}     # the route is in the private settings
    env["CLAUDE_CONFIG_DIR"] = cfg
    if via_shell:
        env[ENV_KEY] = "1"
    say("mode        : %s" % mode)
    say("binary      : %s" % exe)
    say("config      : private copy; your own settings and history are not touched")
    say("api route   : %s" % ("local stand-in (requests are recorded, not forwarded)" if mock else "as in your settings.json"))
    say("switch      : %s" % ("shell environment" if via_shell else
                              "settings.json" if in_settings and mode not in ("control", "negative") else "off"))
    log = os.path.join(work, "debug.log")
    outcome, banner, tools = "none", "", []
    p = Pty([exe, "--debug", "--debug-file=" + log], env, proj)
    try:
        label = "timeout"
        for _ in range(8):
            label = p.wait_for(STATES, {"control": 150, "negative": 60}.get(mode, 180))
            if label in ("trust", "consent"):
                ok = choose_yes(p)
                gone = p.wait_gone(dict(STATES)[label], 40)
                say("dialog      : %s -> %s" % (label, "accepted" if ok and gone else "COULD NOT BE ANSWERED"))
                if not (ok and gone):
                    label = "stuck"
                    break
                continue
            break
        banner = banner_text(p)
        if label == "timeout":
            outcome = "none"
        elif label == "refused":
            outcome = "refused"
        elif label in ("on", "declined", "stuck", "exited"):
            outcome = label
        if outcome == "on" and mode == "task":
            time.sleep(2)
            type_text(p, PROMPT)
            p.wait_idle(25, 240)
            tools = transcript_tools(cfg)
            say("tools used  : %s" % (tools if tools else "none"))
    finally:
        try:
            with open(LAST_SCREEN, "w", encoding="utf-8") as f:
                f.write(p.text())
        except Exception:
            pass
        try:
            if not p.exited():
                type_text(p, "/exit")
                for _ in range(12):
                    if p.exited():
                        break
                    time.sleep(1)
                if not p.exited():
                    p.send("\x03")
                    time.sleep(1)
                    p.send("\x03")
                    time.sleep(4)
        except Exception:
            pass
        p.close()
    say("screen      : the last screen was saved to %s" % LAST_SCREEN)
    say("state       : %s" % outcome)
    if banner:
        say("banner      : %s" % banner[:200])
    return outcome, banner, tools


def run_desktop(exe, consent, first_party, assume_switch, how=None):
    """Start the binary the way Claude Desktop starts it on an SSH host and look at the tools the
    first API request asks for."""
    cm = patch_module()
    work = tempfile.mkdtemp(prefix="codemode-verify-")
    atexit.register(shutil.rmtree, work, True)
    entry = "claude-desktop" if first_party else DESKTOP_ENTRYPOINT
    try:
        info = cm.describe(exe, "desktop")
        pstate = cm.overall(info)
    except cm.Refuse as ex:
        say("binary      : %s" % exe)
        say("patch state : not recognised (%s)" % ex)
        return False, "the binary is not recognised as a known Claude Code build: %s" % ex
    user = user_settings()
    env_block = dict(user.get("env") or {})
    in_settings = env_block.get(ENV_KEY) == "1" or assume_switch
    mock = Mock()
    route_to_stand_in(env_block, mock, host_token=True)
    cfg, proj, state = private_config(work, env_block, in_settings, consent, user.get("model"))
    accepted = all(state.get(k) is True for k in CONSENT_KEYS)
    # A Desktop session gets the API route in its environment from the start; with the route only in
    # the settings file, Claude Code checks the stand-in token against Anthropic's own address first.
    env = {k: v for k, v in base_env().items() if not k.startswith("ANTHROPIC_")}
    env.update({"CLAUDE_CONFIG_DIR": cfg, "ANTHROPIC_BASE_URL": mock.url, "CLAUDE_CODE_ENTRYPOINT": entry,
                "DISABLE_GROWTHBOOK": "1",
                "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST": "1", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
                "DISABLE_TELEMETRY": "1", "DISABLE_ERROR_REPORTING": "1", "CLAUDE_CODE_DISABLE_TERMINAL_TITLE": "1",
                "CLAUDE_CODE_OAUTH_TOKEN": STAND_IN_TOKEN})
    say("mode        : desktop (entry point %s)" % entry)
    say("binary      : %s" % exe)
    if how:
        say("target      : %s; --file PATH checks another binary" % how)
    say("config      : private copy; your own settings and history are not touched")
    say("api route   : local stand-in (requests are recorded, not forwarded)")
    say("build       : Claude Code %s, module layout %s" % (info["version"], info["layout"]))
    say("patch state : %s" % pstate)
    say("switch      : %s" % (("settings.json" + (" (assumed for this test)" if assume_switch else ""))
                               if in_settings else "off (not in the env block of ~/.claude/settings.json)"))
    if info["layout"] == "AOT":
        say("consent     : not required for headless AOT Desktop sessions")
    else:
        say("consent     : %s" % (("accepted (saved in ~/.claude.json)" + (" (assumed for this test)" if consent == "accepted" else ""))
                                 if accepted else "NOT accepted yet"))
    log = os.path.join(work, "debug.log")
    argv = [exe, "--output-format", "stream-json", "--verbose", "--input-format", "stream-json",
            "--permission-prompt-tool=stdio", "--debug-file", log]
    try:
        p = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             env=env, cwd=proj)
        out, err = [], []
        threading.Thread(target=lambda: out.extend(l.decode("utf-8", "replace") for l in p.stdout), daemon=True).start()
        threading.Thread(target=lambda: err.extend(l.decode("utf-8", "replace") for l in p.stderr), daemon=True).start()
        try:
            p.stdin.write((json.dumps({"type": "control_request", "request": {"subtype": "initialize", "hooks": {}}}) + "\n").encode())
            p.stdin.write((json.dumps({"type": "user", "message": {"role": "user", "content": [
                {"type": "text", "text": "List the files in the current directory."}]}}) + "\n").encode())
            p.stdin.flush()
        except BrokenPipeError:
            pass
        try:
            p.stdin.close()
        except OSError:
            pass
        try:
            rc = p.wait(timeout=90)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
            rc = "timeout"
    finally:
        mock.stop()
        try:
            p.stdin.close()
        except Exception:
            pass
    reqs = mock.records
    offered = [r for r in reqs if "REPL" in (r.get("tools") or [])]
    endings = []
    for line in out:
        try:
            j = json.loads(line)
        except ValueError:
            continue
        if j.get("type") == "result":
            endings.append("%s (is_error=%s)" % (str(j.get("result"))[:160], j.get("is_error")))
    say("exit        : %s" % rc)
    say("requests    : %d to the stand-in" % len(reqs))
    for r in reqs[:3]:
        say("  %s %s -> tools: %s" % (r["method"], r["path"], ", ".join(r.get("tools") or []) or "(none / not a message request)"))
    if endings:
        say("session end : %s" % " | ".join(endings))
    if err and not reqs:
        say("stderr      : %s" % " | ".join(e.strip() for e in err if e.strip())[-300:])
    say("REPL tool   : %s" % ("offered in the request" if offered else "NOT offered"))
    if pstate != "PATCHED (provider+desktop)":
        if cm.kind_of(exe) != "desktop-remote":
            # e.g. the npm build the `claude` command starts.  A Desktop session never runs it, so patching it
            # further would only change what `claude -p` does in the terminal.
            return False, ("the binary is %s, and by its location it is not a Desktop copy: a Desktop session runs "
                           "the copy under ~/.claude/remote/ccd-cli, never this file. Check that copy instead: "
                           "python3 codemode_verify.py desktop --file <copy>" % pstate)
        return False, ("the binary is %s; a Desktop session needs the desktop profile: "
                       "python3 codemode_patch.py --apply --profile desktop --file <this file>" % pstate)
    if not in_settings:
        return False, ("%s is not in the env block of ~/.claude/settings.json; turn it on with codemode_switch.py" % ENV_KEY)
    if not accepted and info["layout"] != "AOT":
        return False, ("the Code Mode consent was never accepted on this machine; start the patched `claude` in a "
                       "terminal once and answer the Code Mode dialog")
    if not reqs:
        return False, "the session made no API request; see the 'session end' and 'stderr' lines above"
    if not offered:
        return False, "the session started, but without the REPL tool"
    return True, "a Desktop style session is offered the REPL tool"


def patch_module():
    spec = importlib.util.spec_from_file_location("codemode_patch", os.path.join(HERE, "codemode_patch.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def verdict(mode, outcome, banner, tools):
    if mode == "control":
        if outcome == "refused" and "gateway" in banner:
            return True, "the unpatched binary is refused with the gateway reason, as expected"
        if outcome == "on":
            return False, "the binary already starts Code Mode: it is patched already, or no custom base URL is used"
        if outcome == "refused":
            return False, "refused, but for another reason: " + banner[:160]
        return False, "no Code Mode banner appeared: is a custom base URL configured in the settings?"
    if mode == "negative":
        if outcome == "none":
            return True, "with the switch off, no Code Mode banner or dialog appeared, as expected"
        return False, "Code Mode output appeared although the switch is off (state: %s)" % outcome
    if outcome != "on":
        return False, "Code Mode did not start (state: %s) %s" % (outcome, banner[:160])
    if mode == "task" and not any((t or "").lower() == "repl" for t in tools):
        return False, "Code Mode started, but the task did not use the REPL tool; tools used: %s" % tools
    if mode == "task":
        return True, "Code Mode is on and the task ran through the REPL tool"
    return True, "Code Mode started and is on"


def main():
    ap = argparse.ArgumentParser(description="Prove whether Claude Code starts in Code Mode (Linux).")
    ap.add_argument("mode", choices=["control", "positive", "negative", "task", "desktop"],
                    help="control / positive / negative / task: a real terminal session; desktop: a Desktop-style session")
    ap.add_argument("--file", help="the Claude Code binary (default: the one the `claude` command starts; in desktop mode: the newest copy "
                         "under ~/.claude/remote/ccd-cli)")
    ap.add_argument("--mock", action="store_true", help="use a local stand-in instead of the API route in the settings")
    ap.add_argument("--via-shell", action="store_true", help="testing aid: switch through the shell environment")
    ap.add_argument("--fresh-consent", action="store_true", help="testing aid: behave as if the consent dialog was never answered")
    ap.add_argument("--assume-consent", action="store_true", help="testing aid: behave as if the consent dialog was answered")
    ap.add_argument("--assume-switch", action="store_true", help="testing aid: behave as if the switch were in settings.json (desktop mode)")
    ap.add_argument("--first-party", action="store_true", help="desktop mode: entry point claude-desktop instead of claude-desktop-3p")
    a = ap.parse_args()
    mode = a.mode
    if not sys.platform.startswith("linux"):
        say("RESULT: FAIL - this tool needs Linux")
        return 1
    if a.fresh_consent and a.assume_consent:
        say("RESULT: FAIL - --fresh-consent and --assume-consent contradict each other")
        return 1
    consent = "fresh" if a.fresh_consent else "accepted" if a.assume_consent else "keep"
    how = None
    if a.file:
        exe = find_binary(a.file)
    elif mode == "desktop":
        exe, how = desktop_binary()             # never the npm build: a Desktop session does not run it
        if exe is None:
            say("RESULT: FAIL - no Claude Code copy under ~/.claude/remote/ccd-cli (Desktop has not installed "
                "one on this machine); pass --file <path>")
            return 1
    else:
        exe = find_binary(None)
    if exe is None:
        say("RESULT: FAIL - Claude Code binary not found; pass --file <path>")
        return 1
    if mode == "desktop":
        if a.via_shell:
            say("RESULT: FAIL - --via-shell does not apply to desktop mode")
            return 1
        try:
            ok, why = run_desktop(exe, consent, a.first_party, a.assume_switch, how)
        except Exception as ex:
            say("error       : %s: %s" % (type(ex).__name__, str(ex).encode("ascii", "replace").decode()[:200]))
            say("RESULT: FAIL - the test could not be run")
            return 1
        say(("RESULT: PASS - " if ok else "RESULT: FAIL - ") + why)
        return 0 if ok else 1
    mock = None
    if a.mock:
        if mode == "task":
            say("RESULT: FAIL - task needs a real API route; run it without --mock")
            return 1
        mock = Mock()
    try:
        outcome, banner, tools = run_terminal(mode, exe, a.via_shell, consent, mock)
    except Exception as ex:
        say("error       : %s: %s" % (type(ex).__name__, str(ex).encode("ascii", "replace").decode()[:200]))
        say("RESULT: FAIL - the test could not be run")
        return 1
    finally:
        if mock:
            mock.stop()
    ok, why = verdict(mode, outcome, banner, tools)
    say(("RESULT: PASS - " if ok else "RESULT: FAIL - ") + why)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
