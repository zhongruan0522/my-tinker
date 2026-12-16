#!/usr/bin/env python3
"""codemode_switch.py - make Code Mode start in every new Claude Code session,
or turn that off again. It edits the env block of the Claude Code user settings
file, which is the documented way to set the switch permanently.

    python codemode_switch.py --status    is the permanent switch on?
    python codemode_switch.py --on        every new session starts in Code Mode
    python codemode_switch.py --off       remove the switch again

Optional: --file <settings.json>   (default: ~/.claude/settings.json)
Without a settings file --on creates it; --off and --status report OFF.

* The file is edited textually - one line is added, changed or removed and every
  other byte stays as it was. The result is parsed and compared with the
  intended change before anything is written; it is written through a temp file.
* A backup copy is kept before the file is changed.
* Output is ASCII only. The last line is "RESULT: ON" or "RESULT: OFF" on
  success and "RESULT: FAIL - reason" otherwise. Exit code 0 for ON and OFF.

Note: a value of 0 in the shell environment wins over this switch for that one
session, so "set CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0" before "claude" starts one
session without Code Mode.
"""
import argparse
import copy
import json
import os
import re
import shutil
import sys
import time

KEY = "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE"


def say(text=""):
    sys.stdout.write(text.encode("ascii", "replace").decode("ascii") + "\n")
    sys.stdout.flush()


def default_settings():
    return os.path.join(os.path.expanduser("~"), ".claude", "settings.json")


def key_lines(text):
    """Indexes of the lines that set the switch (there must never be more than one)."""
    return [i for i, line in enumerate(text.splitlines(keepends=True))
            if re.match(r'\s*"%s"\s*:\s*("[^"]*"|[^,}\s]+)\s*,?\s*\r?\n?$' % KEY, line)]


def turn_on(text, nl):
    lines = text.splitlines(keepends=True)
    hits = key_lines(text)
    if len(hits) > 1:
        return None, "the switch appears %d times in the file; edit it by hand" % len(hits)
    if len(hits) == 1:
        i = hits[0]
        m = re.match(r'(\s*"%s"\s*:\s*)("[^"]*"|[^,}\s]+)(\s*,?\s*\r?\n?)$' % KEY, lines[i])
        lines[i] = m.group(1) + '"1"' + m.group(3)
        return "".join(lines), "value of the switch set to 1"
    # not present: add it as the first entry of the "env" object
    m = re.search(r'(?m)^([ \t]*)"env"[ \t]*:[ \t]*\{[ \t]*\r?(\n)', text)
    if m:
        indent = m.group(1) + "  "
        empty = re.match(r'[ \t]*\}', text[m.end():]) is not None
        line = indent + '"%s": "1"%s%s' % (KEY, "" if empty else ",", nl)
        return text[:m.end()] + line + text[m.end():], "one line added to the env block"
    m = re.search(r'(?m)^([ \t]*)"env"[ \t]*:[ \t]*\{[ \t]*\}([ \t]*,?)[ \t]*\r?(\n|$)', text)
    if m:                                             # an empty env block on one line
        i0 = m.group(1)
        block = '"env": {%s%s"%s": "1"%s%s}' % (nl, i0 + "  ", KEY, nl, i0)
        return text[:m.start()] + i0 + block + m.group(2) + m.group(3) + text[m.end():], "env block filled (it was empty)"
    if re.fullmatch(r"\s*\{\s*\}\s*", text):          # an empty settings object
        return ('{%s  "env": {%s    "%s": "1"%s  }%s}' % (nl, nl, KEY, nl, nl)), "env block created (the file was empty)"
    m = re.match(r'[ \t]*\{[ \t]*\r?(\n)', text)       # no env block at all
    if not m:
        return None, "the settings file is not a pretty-printed JSON object; edit it by hand"
    only_braces = re.fullmatch(r'\s*\}\s*', text[m.end():]) is not None
    block = '  "env": {%s    "%s": "1"%s  }%s%s' % (nl, KEY, nl, "" if only_braces else ",", nl)
    return text[:m.end()] + block + text[m.end():], "env block created"


def turn_off(text, nl):
    hits = key_lines(text)
    if not hits:
        return text, "the switch was not present; nothing to remove"
    if len(hits) > 1:
        return None, "the switch appears %d times in the file; edit it by hand" % len(hits)
    lines = text.splitlines(keepends=True)
    i = hits[0]
    removed = lines[i]
    del lines[i]
    if not removed.rstrip().endswith(","):
        # it was the last entry of its object: the entry before it must not keep a comma
        j = i - 1
        while j >= 0 and not lines[j].strip():
            j -= 1
        if j >= 0 and lines[j].rstrip().endswith(","):
            lines[j] = lines[j].rstrip()[:-1] + nl
    return "".join(lines), "the line with the switch was removed"


def main():
    ap = argparse.ArgumentParser(description="Permanent Code Mode switch in the Claude Code user settings.")
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--status", action="store_true")
    g.add_argument("--on", action="store_true")
    g.add_argument("--off", action="store_true")
    ap.add_argument("--file")
    a = ap.parse_args()
    path = a.file or default_settings()
    mode = "on" if a.on else "off" if a.off else "status"
    try:
        if not os.path.isfile(path):
            if mode == "on":
                if a.file is not None:
                    raise IOError("settings file not found")
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "w", encoding="utf-8", newline="") as f:
                    f.write('{\n  "env": {\n    "%s": "1"\n  }\n}' % KEY)
                say("settings : did not exist; created with the switch")
                say('switch   : "%s": "1" in the env block' % KEY)
                say("RESULT: ON")
            else:
                say("settings : none; there is no switch to %s" % ("show" if mode == "status" else "turn off"))
                say("switch   : not present")
                say("RESULT: OFF")
            return 0
        raw = open(path, "rb").read()
        bom = raw.startswith(b"\xef\xbb\xbf")
        text = raw.decode("utf-8-sig")
        obj = json.loads(text)
        nl = "\r\n" if "\r\n" in text else "\n"
        say("settings : valid JSON")
        present = isinstance(obj.get("env"), dict) and KEY in obj["env"]
        value = obj.get("env", {}).get(KEY) if isinstance(obj.get("env"), dict) else None
        if mode == "status":
            say("switch   : %s" % ('"%s": %s in the env block' % (KEY, json.dumps(value)) if present else "not present"))
            say("RESULT: %s" % ("ON" if present and str(value) == "1" else "OFF"))
            return 0
        expected = copy.deepcopy(obj)
        if mode == "on":
            expected.setdefault("env", {})[KEY] = "1"
            new, what = turn_on(text, nl)
        else:
            if isinstance(expected.get("env"), dict):
                expected["env"].pop(KEY, None)
            new, what = turn_off(text, nl)
        if new is None:
            if "\n" not in text:
                # a minified single-line file cannot be edited line by line: rewrite it pretty-printed.
                # Safe, because the result is checked below to parse to exactly the intended change.
                new = json.dumps(expected, indent=2, ensure_ascii=False) + "\n"
                what = "file was a single line; rewritten pretty-printed with the change"
            else:
                raise ValueError(what)
        if json.loads(new) != expected:
            raise ValueError("the edited file does not parse to exactly the intended change; nothing was written")
        if new == text:
            say("change   : %s" % what)
        else:
            bdir = os.path.dirname(path) if a.file else os.path.join(os.path.expanduser("~"), ".claude", "backup")
            os.makedirs(bdir, exist_ok=True)
            base = os.path.join(bdir, "%s.before-codemode-switch-%s" % (os.path.basename(path), time.strftime("%Y%m%d-%H%M%S")))
            backup, n = base, 1
            while os.path.exists(backup):             # never overwrite an earlier backup
                n += 1
                backup = "%s.%d" % (base, n)
            shutil.copy2(path, backup)
            data = (b"\xef\xbb\xbf" if bom else b"") + new.encode("utf-8")
            tmp = path + ".codemode-tmp"
            with open(tmp, "wb") as f:
                f.write(data)
            # The new file keeps the permissions of the old one: a fresh temp file gets the umask default, which
            # can be more permissive than a settings file that holds API credentials.
            shutil.copymode(path, tmp)
            os.replace(tmp, path)
            say("change   : %s" % what)
            say("backup   : %s" % os.path.basename(backup))
        check = json.load(open(path, encoding="utf-8-sig"))
        on = isinstance(check.get("env"), dict) and str(check["env"].get(KEY)) == "1"
        say('switch   : %s' % ('"%s": "1" in the env block' % KEY if on else "off"))
        say("RESULT: %s" % ("ON" if on else "OFF"))
        return 0
    except Exception as ex:
        say("RESULT: FAIL - %s: %s" % (type(ex).__name__, str(ex).encode("ascii", "replace").decode()[:200]))
        return 1


if __name__ == "__main__":
    sys.exit(main())
