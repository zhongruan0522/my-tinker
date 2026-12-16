#!/usr/bin/env python3
"""codemode_patch.py - let Claude Code start Code Mode when its API requests go through a
non-Anthropic base URL (a gateway or proxy).  Linux port of the Windows handbook tool.

    python3 codemode_patch.py --targets                 list the Claude Code binaries found here and their state
    python3 codemode_patch.py --preflight               check this machine; changes nothing
    python3 codemode_patch.py --check  [--file PATH]    report the state of a binary; changes nothing
    python3 codemode_patch.py --apply  [-file PATH] [--remote] [--profile provider|desktop]
                                                         back up the original, then patch
    python3 codemode_patch.py --restore [-file PATH]    put the original binary back

Without --file a command works on the Claude Code that the `claude` command starts (npm native build).
--remote selects every copy that Claude Desktop installed for SSH hosts (~/.claude/remote/ccd-cli).
Optional:  --backup PATH   --backup-dir DIR   --no-boot-test

Rules of the tool
  * Never edits a binary in place: it patches a copy, starts that copy once to prove it boots,
    then swaps the copy in.  A process that is already running keeps the old file until it exits.
  * --restore puts back what this tool patched.  A binary that has no backup of its own was never
    patched by it and is left as it is; so restore can be run again at any time.
  * Finds everything by content, never by fixed offsets.  A file that differs from the expected
    shape is refused and nothing is changed.
  * Output is ASCII only.  The last line is always "RESULT: ...".
    Exit code 0 when RESULT is ORIGINAL, PATCHED or PASS; 1 otherwise.

What the patch does
  One module inside the executable holds the Code Mode opt-in logic: several reviews that can each
  return a refusal reason.  The patch
  1. zeroes the three "bytecode" fields of that module's header record, so the runtime compiles this
     one module from its embedded source instead of running its precompiled bytecode, and
  2. changes source expressions, always keeping the file size:
     profile "provider" (default; what the Windows handbook does)
         the reviews no longer return the refusal reason "provider".  Everything else is untouched:
         engine self-test, credentials, model, the feature gate, organisation policy, the consent
         dialog and all headless / entry-point rules.  It has an effect in interactive terminal
         sessions only: `claude -p`, Agent SDK apps and Claude Desktop sessions are refused for
         other reasons before the provider is looked at.
     profile "desktop" (experimental; for the copies Desktop installs on SSH hosts)
         the provider edits, plus what refuses a Desktop session in the module layout at hand.
         A Desktop session is a headless launch (no terminal) with the entry point "claude-desktop" /
         "claude-desktop-3p" and the switch in ~/.claude/settings.json, never in --settings.
         layout B
         - the review's entry-point rule no longer refuses.
         - the server-delivered feature gate reads as open.  With a third-party gateway the Desktop
           turns the flag system off, so the gate value never arrives.
         layout A
         - the launch review's entry-point rule no longer refuses.  Unchanged, a headless launch is
           accepted for the Agent SDK entry points only.
         - a headless launch needs the saved consent instead of the switch in --settings.
           Unchanged, this rule refuses every headless launch whose switch comes from
           ~/.claude/settings.json.  It is not simply dropped: in this layout a headless launch never
           looks at the consent, so without this edit a Desktop session would start Code Mode on a
           machine that has not answered the dialog.  The refusal text stays the one of "not_passed".
         - the review after a headless launch, and the veto it registers, no longer refuse with
           "headless_provider" (first-party provider behind a non-Anthropic base URL).
         - no edit for the feature gate: in this layout a flag value that never arrives leaves it open.
         - no edit for the rule on CLAUDE_AGENT_SDK_MCP_NO_PREFIX either: Desktop passes 0, which the
           module reads as "not set", so the rule does not refuse a Desktop session.
         Consent (the caveats saved when you accept the Code Mode dialog once in a terminal
         session), engine self-test, credentials, model and policy checks stay as they are.

Three module layouts are known, chosen by content; all have a desktop profile:
  AOT Claude Code 2.1.34x (Bun AOT BUNAOT01 native code, installed by Desktop 19.x on SSH hosts):
      no embedded JS source; patches the two private Code Mode provider predicates plus the headless
      entrypoint allowlist and settings-source check in x86-64 machine code
  A   Claude Code 2.1.33x: two provider predicates, a headless-launch review, gate closed only by a flag
  B   Claude Code 2.1.32x (what Desktop 6.x installs on SSH hosts): one provider predicate,
      gate opened only by a server-delivered flag
Anything else: RESULT: REFUSED, nothing is written.
"""
import argparse
import glob
import hashlib
import json
import mmap
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import traceback

ENV_KEY = "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE"
REC = 52                      # bytes per header record (Bun standalone module graph)
HDR_OFF = 24                  # offset of the three bytecode fields inside a record
TAIL = 16 * 1024 * 1024       # the module table lives near the end of the file
CHUNK_HDR = b"// @bun @bytecode"
NAME_PREFIXES = (b"/$bunfs/root/", b"B:/~BUN/root/")      # POSIX builds, Windows builds
ID = rb"[A-Za-z_$][\w$]*"     # a minified identifier
FLAG_NAME = "tengu_rustling_blossom"
# a string that occurs exactly once in the whole executable, inside the opt-in module
ANCHORS = [b'="' + FLAG_NAME.encode() + b'"', b'"write queue drain timeout (opt-in restart)"']
# strings that must occur in the opt-in module of every known layout
COMMON_MARKERS = [b'"admin_unread"', b'"flagSettings"', b'"credentials"', b'"provider"',
                  b'"restart_without_mode"', b'"restart_into_mode"']
MIN_NATIVE_SIZE = 50_000_000

# Files this tool was exercised on, untouched and as this tool patches them: sha256 -> (label, version, size)
KNOWN_BUILDS = {
    # 2.1.347: the copy Claude Desktop 19.28495.1 installs on SSH hosts, and the npm release of the same version
    "4e4eea994ca6eb684ac161b897e1871aa286d900b57cd7a0a813c96cdc394fb9":
        ("Claude Code 2.1.347 linux-x64 (BUNAOT01): Desktop 19.28495.1 remote copy and npm release", "2.1.347",
         313025280),
    "7710a4e1c3fefce8f0e3b3c122207d2bf738fc18aa72114328f8fd79996043ea":
        ("Claude Code 2.1.347 linux-x64 (BUNAOT01), patched (provider)", "2.1.347", 313025280),
    "90a935a56eef294868d125394fc41714d35e70cc6d8ce9d717a9b70795a41e80":
        ("Claude Code 2.1.347 linux-x64 (BUNAOT01), patched (provider+desktop)", "2.1.347", 313025280),
    "4b9d91c439fe61367d06c797a894a59838b82b8b381425660361cf04cfcc5257":
        ("npm @anthropic-ai/claude-code 2.1.348 linux-x64 (BUNAOT01)", "2.1.348", 314901248),
    "59f4b487410a67e0889d19b38d6f2b1775a51f04d66bf15e45e2fbf2218c2a79":
        ("npm @anthropic-ai/claude-code 2.1.348 linux-x64 (BUNAOT01), patched (provider)", "2.1.348", 314901248),
    "9f686b5f4ed2f822ec163a5c2ec8fc1820ce3b323d0a1b48bf2e4de55e3baf80":
        ("npm @anthropic-ai/claude-code 2.1.348 linux-x64 (BUNAOT01), patched (provider+desktop)", "2.1.348", 314901248),
    "ae700e8ead0ca546017716bb07d708b13647de63e0cb9218eed14f3ec59139d6":
        ("Claude Desktop remote CLI 2.1.345 linux-x64 (BUNAOT01)", "2.1.345", 303960936),
    "b44b8c0e5465e949bf53ac56d048d73b338073bd5a48173cc118d00b76b2258c":
        ("Claude Desktop remote CLI 2.1.345 linux-x64 (BUNAOT01), patched (provider)", "2.1.345", 303960936),
    "b4382ca7d7ca6e8b5d2bda239a3134f2f2dc653fbc022146aa661395b117e9f7":
        ("Claude Desktop remote CLI 2.1.345 linux-x64 (BUNAOT01), patched (provider+desktop)", "2.1.345", 303960936),
    "a2df1f41bb00250992926420d0063f89b127cb81abdd284dbefb80c50ff1d026":
        ("npm @anthropic-ai/claude-code 2.1.332 linux-x64", "2.1.332", 402325736),
    "6db43bbc3cd7e507c46356da34d0dcff507cfa2dccfc36918d6bc33e40d802d0":
        ("npm @anthropic-ai/claude-code 2.1.332 linux-x64, patched (provider)", "2.1.332", 402325736),
    "29bb90e29b369197cb782bba2a81e2a868a4589df360e2fa834e88814de49751":
        ("npm @anthropic-ai/claude-code 2.1.332 linux-x64, patched (provider+desktop)", "2.1.332", 402325736),
    "a982d38030b97e750848add2cbb2df6d9a70d5544a22ca9b216a349ba25865e8":
        ("Claude Desktop remote CLI 2.1.328 linux-x64", "2.1.328", 373019152),
    "e1b283f9e8f6a95660db2554bf852e99a61aaf220f5165d439f5ada35a05d341":
        ("Claude Desktop remote CLI 2.1.328 linux-x64, patched (provider)", "2.1.328", 373019152),
    "ee361467e2a08ff07333595ec49ad70bce134ea84c4228d44ab37a13547f0226":
        ("Claude Desktop remote CLI 2.1.328 linux-x64, patched (provider+desktop)", "2.1.328", 373019152),
    "0dc4f4a9a165fc60746d7ae8489712e5fc352f1e7ad4eb22e7141bd0812eb0cf":
        ("Claude Desktop remote CLI 2.1.325 linux-x64", "2.1.325", 365842960),
    "426c33815ca6645a772f722fbff10dbf2cbdb124a8aeab733c1365dbf8bbf61f":
        ("Claude Desktop remote CLI 2.1.321 linux-x64", "2.1.321", 341910032),
}


class Refuse(Exception):
    pass


def say(text=""):
    sys.stdout.write(text.encode("ascii", "replace").decode("ascii") + "\n")
    sys.stdout.flush()


# ------------------------------------------------------------------ the edits ----
# old = shipped source, new = patched source; both are regexes over bytes.  (@ID@) captures a
# minified identifier so the tool can check that the same predicate functions appear at every site.

def P(pattern):
    """@ID@ becomes a minified identifier, @SPn@ becomes n spaces (padding that keeps the file size)."""
    return re.sub(rb"@SP(\d+)@", lambda m: b" " * int(m.group(1)), pattern.replace(b"@ID@", ID))


def drop_first_return(m):
    return m.replace(b"return", b"      ", 1)


def drop_last_return(m):
    i = m.rindex(b"return")
    return m[:i] + b"      " + m[i + 6:]


def false_condition(m, start):
    """The expression from `start` up to the first `?` becomes `!1` plus padding."""
    q = m.index(b"?", start)
    return m[:start] + b"!1" + b" " * (q - start - 2) + m[q:]


def true_after_return(m):
    """`return <expression>}` becomes `return !0<padding>}`; the closing brace stays."""
    start = m.index(b"return") + len(b"return")
    return m[:start] + b"!0" + b" " * (len(m) - 1 - start - 2) + m[-1:]


def both_gates(m):
    """Two adjacent one-line functions: in each, `return <expression>}` becomes `return !0<padding>}`."""
    i = m.index(b"}function") + 1
    return true_after_return(m[:i]) + true_after_return(m[i:])


def false_condition_after(m, text):
    """Like false_condition, for the expression that follows `text`."""
    return false_condition(m, m.index(text) + len(text))


def consent_gates_headless(consent_id):
    """`<result>!=="entrypoint"` becomes `!<consent>()` plus padding."""
    def build(m):
        tail = b'!=="entrypoint"'
        end = m.index(tail) + len(tail)
        start = m.rindex(b"&&", 0, end) + 2
        new = b"!" + consent_id.encode("ascii") + b"()"
        return m[:start] + new + b" " * (end - start - len(new)) + m[end:]
    return build


# Every edit keeps the file size: `build` turns the matched source into the patched form.
# old / new are regexes over bytes; (@ID@) captures a minified identifier.  `roles` names the
# captured identifiers of the old form and `roles_new` those of the patched form (default: the
# same).  The tool checks that a role is one and the same identifier wherever it is captured, so
# the edits are known to address the same predicate functions.

PROVIDER_A = [
    dict(key="E1", label="startup review, first-party-credentials branch",
         old=P(rb'if\((@ID@)\(\)\)return"provider";'),
         new=P(rb'if\((@ID@)\(\)\)@SP6@"provider";'), build=drop_first_return,
         roles=("first_party_credentials",)),
    dict(key="E2", label="startup review, custom-base-URL branch",
         old=P(rb'if\((@ID@)\(\)\)return (@ID@)\(\)\?"headless_provider":"provider";'),
         new=P(rb'if\((@ID@)\(\)\)@SP7@(@ID@)\(\)\?"headless_provider":"provider";'), build=drop_first_return,
         roles=("custom_base_url", "noninteractive")),
    dict(key="E3", label="review after the settings were loaded",
         old=P(rb'if\((@ID@)\(\)\|\|(@ID@)\(\)\)return"provider";'),
         new=P(rb'if\((@ID@)\(\)\|\|(@ID@)\(\)\)@SP6@"provider";'), build=drop_first_return,
         roles=("first_party_credentials", "custom_base_url")),
    dict(key="E4", label="review after a restart",
         old=P(rb':(@ID@)\(\)\|\|(@ID@)\(\)\?"provider":!(@ID@)\((@ID@)\(\)\)\?"model":void 0'),
         new=P(rb':!1@SP6@\?"provider":!(@ID@)\((@ID@)\(\)\)\?"model":void 0'),
         build=lambda m: false_condition(m, 1),
         roles=("first_party_credentials", "custom_base_url", "model_ok", "model_getter"),
         roles_new=("model_ok", "model_getter")),
    dict(key="E5", label="review after a restart, lazy callback",
         old=P(rb'(@ID@)\(\(\)=>(@ID@)\(\)\?"provider":void 0\)'),
         new=P(rb'(@ID@)\(\(\)=>!1 \?"provider":void 0\)'),
         build=lambda m: false_condition(m, m.index(b"=>") + 2),
         roles=("lazy_review", "custom_base_url"), roles_new=("lazy_review",)),
]

PROVIDER_B = [
    dict(key="B1", label="startup review, provider branch",
         old=P(rb'if\(!(@ID@)\(\)\)return"provider";if\((@ID@)\(\)\)return"credentials";'),
         new=P(rb'if\(!(@ID@)\(\)\)@SP6@"provider";if\((@ID@)\(\)\)return"credentials";'),
         build=drop_first_return, roles=("provider_ok", "credentials_elsewhere")),
    dict(key="B2", label="review after the settings were loaded",
         old=P(rb'if\(!(@ID@)\(\)\)return"provider";if\(!(@ID@)\((@ID@)\(\)\)\)return"model";'),
         new=P(rb'if\(!(@ID@)\(\)\)@SP6@"provider";if\(!(@ID@)\((@ID@)\(\)\)\)return"model";'),
         build=drop_first_return, roles=("provider_ok", "model_ok", "model_getter")),
    dict(key="B3", label="review after a restart",
         old=P(rb':!(@ID@)\(\)\|\|(@ID@)\(\)\?"provider":!(@ID@)\((@ID@)\(\)\)\?"model":void 0'),
         new=P(rb':!1@SP7@\?"provider":!(@ID@)\((@ID@)\(\)\)\?"model":void 0'),
         build=lambda m: false_condition(m, 1),
         roles=("provider_ok", "second_predicate", "model_ok", "model_getter"),
         roles_new=("model_ok", "model_getter")),
]

GATE_HEAD = P(rb'function (@ID@)\(\)\{let\{value:(@ID@),source:(@ID@)\}=(@ID@)\(')
GATE_ROLES = ("gate_value_fn", "value", "source", "getter", "gate_source_fn", "value", "source", "getter")


def desktop_b(flag_id):
    """Desktop-profile edits for layout B.  `flag_id` is the minified name that holds the gate's
    flag name inside this module, so the two gate functions are pinned to that flag."""
    flag = re.escape(flag_id)
    gate_new = GATE_HEAD + flag + rb',!1\);return!0 +\}'
    return [
        dict(key="D1", label="startup review, entry-point rule (refuses Desktop sessions before the provider)",
             old=P(rb'function (@ID@)\((@ID@),(@ID@)\)\{if\(!(@ID@)\(\)\)return"runtime";'
                   rb'if\(!(@ID@)\(\)\)return"no_bash";if\((@ID@)\.CLAUDE_CODE_REMOTE\)return"entrypoint";'
                   rb'if\((@ID@)\(\)!=="cli"\|\|(@ID@)\(\)\|\|\2\.thinClient\|\|\6\.ANTHROPIC_UNIX_SOCKET!==void 0\)'
                   rb'return"entrypoint";'),
             new=P(rb'function (@ID@)\((@ID@),(@ID@)\)\{if\(!(@ID@)\(\)\)return"runtime";'
                   rb'if\(!(@ID@)\(\)\)return"no_bash";if\((@ID@)\.CLAUDE_CODE_REMOTE\)return"entrypoint";'
                   rb'if\((@ID@)\(\)!=="cli"\|\|(@ID@)\(\)\|\|\2\.thinClient\|\|\6\.ANTHROPIC_UNIX_SOCKET!==void 0\)'
                   rb'@SP6@"entrypoint";'),
             build=drop_last_return,
             roles=("review", "session", "flag", "runtime_ok", "bash_ok", "env", "entrypoint_getter", "noninteractive")),
        dict(key="D2", label="feature gate, both functions (the gate value arrives only from the server)",
             old=(GATE_HEAD + flag + P(rb',!1\);return \3==="disabled"\?void 0:\2===!0\}')
                  + (GATE_HEAD + flag + P(rb',!1\);return \6===!0&&\(\7==="payload"\|\|\7==="override"\)\}'))),
             new=gate_new + gate_new,
             build=both_gates, roles=GATE_ROLES),
    ]


# layout A: the one-line function that tests the two saved consent keys
CONSENT_DEF = P(rb'function (@ID@)\(\)\{let (@ID@)=(@ID@)\(\);return \2\.codeModeCaveatsAcceptedV1===!0&&'
                rb'\2\.codeModeAutoModeCaveatAcceptedV1===!0\}')


def desktop_a(consent_id):
    """Desktop-profile edits for layout A.  `consent_id` is the minified name of the function that
    tests the two saved consent keys; the headless rule (D2) is tied to that function."""
    c = re.escape(consent_id.encode("ascii"))
    pad = b" " * (16 - 3 - len(consent_id))       # `X!=="entrypoint"` (16 bytes) becomes `!z()` + padding
    launch = (rb'var (@ID@)=new Set\(\["sdk-cli","sdk-ts","sdk-py"\]\);'
              rb'function (@ID@)\((@ID@),(@ID@)\)\{if\(!(@ID@)\(\)\)return"runtime";'
              rb'if\(!(@ID@)\(\)\)return"no_bash";if\((@ID@)\.CLAUDE_CODE_REMOTE\)return"entrypoint";let (@ID@)=(@ID@)\(\);'
              rb'if\(\(\8\?!\1\.has\((@ID@)\(\)\?\?""\):\10\(\)!=="cli"\)\|\|\3\.workerOrSpare\|\|\3\.thinClient'
              rb'\|\|\7\.ANTHROPIC_UNIX_SOCKET!==void 0\)')
    return [
        dict(key="D1", label="launch review, entry-point rule (a headless launch was for the Agent SDK entry points only)",
             old=P(launch + rb'return"entrypoint";'), new=P(launch + rb'@SP6@"entrypoint";'),
             build=drop_last_return,
             roles=("allowed_entrypoints", "review", "session", "flag", "runtime_ok", "bash_ok", "env", "launch_headless",
                    "noninteractive", "entrypoint_getter")),
        dict(key="D2", label="launch review, headless rule (was: the switch must come from --settings; "
                             "now: the consent must be saved)",
             old=P(rb'(@ID@)&&(@ID@)\.source!=="flagSettings"&&(@ID@)!=="entrypoint"\?"not_passed":\3'),
             new=P(rb'(@ID@)&&(@ID@)\.source!=="flagSettings"&&!(') + c + rb')\(\)' + pad + P(rb'\?"not_passed":(@ID@)'),
             build=consent_gates_headless(consent_id),
             roles=("headless", "switch_review", "review_result"),
             roles_new=("headless", "switch_review", "consent_ok", "review_result")),
        dict(key="D3", label="review after a headless launch (turns Code Mode off again: gateway)",
             old=P(rb'\?"credential_changed":(@ID@)\(\)\?"headless_provider":void 0\)'),
             new=P(rb'\?"credential_changed":!1@SP1@\?"headless_provider":void 0\)'),
             build=lambda m: false_condition_after(m, b'"credential_changed":'),
             roles=("base_url_nonfirst_party",), roles_new=()),
        dict(key="D4", label="veto callback of a headless launch (blocks every REPL call: gateway)",
             old=P(rb'(@ID@)\(\(\)=>(@ID@)\(\)\?"admin":(@ID@)\(\)\?"compliance":(@ID@)\(\)\|\|(@ID@)\(\)\?"headless_provider":void 0\)'),
             new=P(rb'(@ID@)\(\(\)=>(@ID@)\(\)\?"admin":(@ID@)\(\)\?"compliance":!1@SP6@\?"headless_provider":void 0\)'),
             build=lambda m: false_condition_after(m, b'"compliance":'),
             roles=("veto_register", "managed_off", "compliance", "custom_base_url", "base_url_nonfirst_party"),
             roles_new=("veto_register", "managed_off", "compliance")),
    ]


def desktop_edits(layout, body):
    """The desktop-profile edits of a layout.  They address module functions by their minified names,
    which are read from this module's source; a module without them is refused."""
    if layout == "B":
        m = re.search(rb'(?<![A-Za-z0-9_$])([A-Za-z_$][\w$]*)="' + FLAG_NAME.encode() + rb'"', body)
        if not m:
            raise Refuse("the feature-gate flag name is not defined in this module")
        return desktop_b(m.group(1))
    m = list(re.finditer(CONSENT_DEF, body))
    if len(m) != 1:
        raise Refuse("the consent check (the function that tests the two saved keys) is not defined exactly once in this module")
    return desktop_a(m[0].group(1).decode("ascii"))


LAYOUTS = {
    "AOT": dict(label="layout AOT (Claude Code 2.1.34x Bun AOT BUNAOT01 native x86-64)",
                markers=[], provider=[], desktop=True),
    "A": dict(label="layout A (Claude Code 2.1.33x: two provider predicates, headless launch review)",
              markers=[b'"headless_provider"', b'"third_party_provider"', b'"custom_base_url"'],
              provider=PROVIDER_A, desktop=True),
    "B": dict(label="layout B (Claude Code 2.1.32x, installed by Desktop: one provider predicate)",
              markers=[b'"no_flags"', b'"entrypoint"'], provider=PROVIDER_B, desktop=True),
}


# ---------------------------------------------------------------- locating ----

def find_all(mm, pat):
    out, p = [], 0
    while True:
        p = mm.find(pat, p)
        if p < 0:
            return out
        out.append(p)
        p += 1


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def header_records(mm, size, src):
    """-> (records, root).  Bun standalone layout: a NUL-separated list of module names, followed by
    one fixed-size record per module.  Raises Refuse on anything unexpected."""
    tail = max(0, size - TAIL)
    last_err = "module name list not found (not a Bun standalone build?)"
    for prefix in NAME_PREFIXES:
        end = size
        for _ in range(8):                       # source text may contain the prefix too: try the last few
            e = mm.rfind(b"\x00" + prefix, tail, end)
            if e < 0:
                break
            end = e
            first = e + 1
            while first - 1 > tail:
                p = mm.rfind(b"\x00", tail, first - 1)
                if p < 0 or mm[p + 1:p + 1 + len(prefix)] != prefix:
                    break
                first = p + 1
            p, nnames = first, 0
            while mm[p:p + len(prefix)] == prefix:
                q = mm.find(b"\x00", p)
                if q < 0:
                    break
                nnames += 1
                p = q + 1
            if nnames < 100:
                continue
            table = p
            root = first - struct.unpack_from("<4I", mm, table)[0]
            recs, p = [], table
            while p + REC <= size:
                fl = struct.unpack_from("<13I", mm, p)
                name_off, name_len = fl[0], fl[1]
                if not 0 < name_len < 4096:
                    break
                off = root + name_off
                if off < 0 or off + name_len > size:
                    break
                name = mm[off: off + name_len]
                if not name.startswith(prefix):
                    break
                recs.append((p, fl, name))
                p += REC
            if len(recs) < 100 or len(recs) > 50000:
                last_err = "header record table not recognized (record layout differs)"
                continue
            if sum(1 for pp, fl, name in recs if fl[2] and root + fl[2] == src) == 1:
                return recs, root
            last_err = "header record of the opt-in module not found uniquely"
    raise Refuse(last_err)


AOT_MAGIC = b"BUNAOT01"
AOT_RET_FALSE = bytes.fromhex("b8 06 00 00 00 c3")          # mov $6, %eax (JS false); ret
AOT_PRED_ORIG = bytes.fromhex("55 48 89 e5 48 83")          # push %rbp; mov %rsp, %rbp; sub $imm8, %rsp (prefix)
AOT_PRED_TAIL = bytes.fromhex("53 49 3b 65 28 0f 82")       # push %rbx; cmp 0x28(%r13), %rsp; jb ...
AOT_FN_ENTRY = bytes.fromhex("55 48 89 e5")                 # push %rbp; mov %rsp, %rbp : how a compiled function begins

# D1, the headless entrypoint rule of getCodeModeIneligibilityReason:
#   call <is non-interactive>; keep the answer in a register (mov %eax,%r15d; and $1,%r15d; test %r15d,%r15d)
#   or in a stack slot (mov %eax,N(%rbp); test %eax,%eax); je <entry point is not "cli">
AOT_NONINTERACTIVE = re.compile(
    rb"\xe8....(?:\x41\x89\xc7\x41\x83\xe7\x01\x45\x85\xff|\x89(?:\x45.|\x85....)\x85\xc0)\x0f\x84(....)", re.S)
# <entry point is not "cli">: mov $"cli\0", %r10d; call <string compare>; jne <returns the reason "entrypoint">
AOT_CLI_CHECK = re.compile(rb"\x41\xba\x63\x6c\x69\x00\xe8....\x0f\x85(....)", re.S)
# the first instruction of the headless branch: mov disp32(%r13), %r8..%r15 (a module-level object); 7 bytes
AOT_LOAD_GLOBAL = re.compile(rb"\x4d\x8b[\x85\x8d\x95\x9d\xb5\xbd]")
# P1 and P2 called back to back, each answer pushed through toBool, both rejects jumping to the same target
AOT_P1P2 = re.compile(rb"\xe8(....)\xe8(....)\x0f\x85(....)\xe8(....)\x48\x8d\x48\xfa\x48\x83\xf9\x01"
                      rb"\x77.\xa8\x01\x0f\x85(....)", re.S)
# D2, a headless launch asking for the reason with the switch source "settings.json" (JS true):
#   mov %rbx,%rdi; lea 0xa(%r14),%esi; call getCodeModeIneligibilityReason; test %r15d,%r15d; je/jmp rel8
AOT_D2 = re.compile(rb"\x48\x89\xdf\x41\x8d\x76\x0a\xe8(....)\x45\x85\xff([\x74\xeb])(.)", re.S)
# a jump with a distance of one byte (70..7f, eb) or of four bytes (0f 80..8f, e9)
AOT_JUMP = re.compile(rb"[\x70-\x7f\xeb].|\x0f[\x80-\x8f]....|\xe9....", re.S)


def s32(group):
    """A little-endian signed 32-bit number read from four bytes of a regular-expression group."""
    return struct.unpack("<i", group)[0]


def jump_target(ins, at):
    """Destination of a rel8 / rel32 jump instruction `ins` that lies at `at`."""
    if len(ins) == 2:
        return at + 2 + struct.unpack_from("<b", ins, 1)[0]
    return at + len(ins) + struct.unpack_from("<i", ins, len(ins) - 4)[0]


def find_aot_header(mm):
    """-> (aot_base, aot_va, code_base, code_va, exec_sz) or None if not an ELF64 BUNAOT01 binary."""
    if len(mm) < 64 or mm[:4] != b"\x7fELF" or mm[4] != 2 or mm[5] != 1:
        return None
    e_phoff, = struct.unpack_from("<Q", mm, 32)
    e_phentsize, e_phnum = struct.unpack_from("<HH", mm, 54)
    pt_loads = []
    for i in range(e_phnum):
        p_type, p_flags, p_offset, p_vaddr, _, p_filesz, _, _ = struct.unpack_from(
            "<IIQQQQQQ", mm, e_phoff + i * e_phentsize)
        if p_type == 1:
            pt_loads.append((p_offset, p_vaddr, p_filesz, p_flags))
    hits = []
    p = 0
    while True:
        p = mm.find(AOT_MAGIC, p)
        if p < 0:
            break
        if p % 0x1000 == 0:
            for fo, va, fsz, flags in pt_loads:
                if fo <= p < fo + fsz and (flags & 1) == 0 and p + 0x48 <= len(mm):
                    hdr_va = struct.unpack_from("<Q", mm, p + 0x38)[0]
                    if hdr_va == va + (p - fo):
                        hits.append((p, hdr_va))
        p += 8
    if len(hits) != 1:
        return None
    aot_base, aot_va = hits[0]
    code_rel, _code_sz, _, exec_sz = struct.unpack_from("<QQQQ", mm, aot_base + 0x28)
    code_base = aot_base + code_rel
    code_va = aot_va + code_rel
    if code_base <= aot_base or exec_sz < 0x100000 or code_base + exec_sz > len(mm):
        raise Refuse("BUNAOT01 header geometry is outside the file")
    return aot_base, aot_va, code_base, code_va, exec_sz


def locate_aot(f, profile):
    """Read-only.  Locate the Code Mode opt-in gates inside a Bun AOT (BUNAOT01) x86-64 binary by
    instruction patterns and by checks that tie the sites to one another (no fixed offsets).
    Raises Refuse on mismatch."""
    size = os.fstat(f.fileno()).st_size
    with mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as mm:
        hdr = find_aot_header(mm)
        if hdr is None:
            return None
        aot_base, _aot_va, code_base, code_va, exec_sz = hdr
        vm = re.search(rb"([0-9]+\.[0-9]+\.[0-9]+) \(Claude Code\)", mm[aot_base:code_base])
        version = vm.group(1).decode("ascii") if vm else "unknown"
        code = mm[code_base:code_base + exec_sz]

        def reason_helper(off):
            """The helper that turns a constant index into a string, for a block that begins with
            `mov $index, %eax; call <helper>` (how a review returns its reason); None if not that."""
            if code[off + 5:off + 6] != b"\xe8":
                return None
            return off + 10 + struct.unpack_from("<i", code, off + 6)[0]

        def merges_into(start, end):
            """Whether some jump in code[start:end] has `end` as its destination."""
            for i in range(start, end):
                m = AOT_JUMP.match(code, i, end)
                if m and jump_target(m.group(), i) == end:
                    return True
            return False

        def starts_a_function(off):
            """Whether what precedes `off` ends a function: the padding after one, a `ret`, an `int3`,
            or the closing `call` of the function before it."""
            return off >= 5 and (code[off - 1] in (0xf4, 0xc3, 0xcc) or code[off - 5] == 0xe8)

        # 1. D1.  A headless launch is checked against its entry point; a terminal session ("cli")
        #    is not.  The edit makes every headless launch take the terminal session's path.
        d1_cands = []
        for m in AOT_NONINTERACTIVE.finditer(code):
            d1_off = m.end()                               # first instruction of the headless branch
            rel_je = s32(m.group(1))
            if not 0x20 <= rel_je <= 0x300:
                continue
            je_tgt = d1_off + rel_je                       # where a terminal session continues
            cm = AOT_CLI_CHECK.search(code, je_tgt, je_tgt + 0x80)
            if cm is None:
                continue
            d1_target = cm.end()                           # where the entrypoint rule hands over to the next rule
            # the block that returns "entrypoint", and the headless branch: it must also end by jumping
            # to the hand-over point
            helper = reason_helper(d1_target + s32(cm.group(1)))
            if helper is None or not merges_into(d1_off, d1_target):
                continue
            cur7 = code[d1_off:d1_off + 7]
            patch7 = b"\xe9" + struct.pack("<i", d1_target - (d1_off + 5)) + b"\x90\x90"
            if AOT_LOAD_GLOBAL.match(cur7):
                d1_cands.append((d1_off, d1_target, "original", cur7, patch7))
            elif cur7 == patch7:
                d1_cands.append((d1_off, d1_target, "patched", None, patch7))
        if len(d1_cands) != 1:
            raise Refuse("BUNAOT01 Code Mode entrypoint gate not found uniquely (%d hits)" % len(d1_cands))
        d1_off, d1_target, d1_state, d1_orig, d1_patch = d1_cands[0]

        # 2. P1 (custom gateway) and P2 (third-party provider), called back to back after the
        #    entrypoint rule, both branching to the same reject target, which returns a reason
        #    through the same helper as the "entrypoint" block.
        p_hits = []
        for m in AOT_P1P2.finditer(code, d1_target, d1_target + 0x600):
            pos = m.start()
            p1_off = pos + 5 + s32(m.group(1))
            rej1 = pos + 16 + s32(m.group(3))
            p2_off = pos + 21 + s32(m.group(4))
            rej2 = m.end() + s32(m.group(5))
            if rej1 == rej2 and reason_helper(rej1) == helper:
                p_hits.append((pos, p1_off, p2_off))
        if len(p_hits) != 1:
            raise Refuse("BUNAOT01 provider predicate pair not found uniquely (%d hits)" % len(p_hits))
        p_call, p1_off, p2_off = p_hits[0]

        # Cross-verify that the same (P1, P2) pair also appears in the async/re-check helpers.
        pat_pair_anchor = b"\x48\x8d\x48\xfa\x48\x83\xf9\x01"
        cross = 0
        q = 0
        while True:
            q = code.find(pat_pair_anchor, q)
            if q < 0:
                break
            if q >= 17 and code[q - 5] == 0xe8 and code[q - 17] == 0xe8 and code[q - 12] == 0xe8 and code[q - 7] == 0x75:
                if (q - 12) + struct.unpack_from("<i", code, q - 16)[0] == p1_off and q + struct.unpack_from("<i", code, q - 4)[0] == p2_off:
                    if q + 14 <= len(code) and code[q + 8] == 0x77 and code[q + 10:q + 13] == b"\xa8\x01\x75":
                        r1 = (q - 5) + struct.unpack_from("<b", code, q - 6)[0]
                        r2 = (q + 14) + struct.unpack_from("<b", code, q + 13)[0]
                        if r1 == r2:
                            cross += 1
            q += 1
        if cross < 1:
            raise Refuse("BUNAOT01 provider predicates did not cross-verify in re-check helpers")

        def pred_edit(key, label, off):
            if not starts_a_function(off):
                raise Refuse("BUNAOT01 predicate %s does not start at a function boundary" % key)
            head = code[off:off + 15]
            if head[6] != 0xec or head[8:15] != AOT_PRED_TAIL:
                raise Refuse("BUNAOT01 predicate %s prologue does not match expected shape" % key)
            if head[:6] == AOT_PRED_ORIG:
                st = "original"
            elif head[:6] == AOT_RET_FALSE:
                st = "patched"
            else:
                raise Refuse("BUNAOT01 predicate %s is in an unknown state" % key)
            return dict(key=key, label=label, file_off=code_base + off,
                        orig_bytes=AOT_PRED_ORIG, patch_bytes=AOT_RET_FALSE, state=st)

        p1_edit = pred_edit("P1", "Code Mode custom-gateway predicate -> return false", p1_off)
        p2_edit = pred_edit("P2", "Code Mode third-party provider predicate -> return false", p2_off)

        # 3. D2, the headless launch that asks for the reason with the switch source "settings.json".
        #    Its call must land on the function that holds D1 and the P1/P2 pair.
        d2_cands = []
        for m in AOT_D2.finditer(code):
            r = m.start()
            tgt = (r + 12) + s32(m.group(1))
            if not 0 < d1_off - tgt <= 0x200 or not tgt < p_call < tgt + 0x1000:
                continue
            if not starts_a_function(tgt) or code[tgt:tgt + 4] != AOT_FN_ENTRY:
                continue
            d2_cands.append((r + 15, "original" if m.group(2) == b"\x74" else "patched",
                             b"\x74" + m.group(3), b"\xeb" + m.group(3)))
        if len(d2_cands) != 1:
            raise Refuse("BUNAOT01 headless switch-source gate not found uniquely (%d hits)" % len(d2_cands))
        d2_off, d2_state, d2_orig, d2_patch = d2_cands[0]

        prov = [p1_edit, p2_edit]
        desk = []
        if profile == "desktop":
            desk = [
                dict(key="D1", label="headless entrypoint allowlist in getCodeModeIneligibilityReason",
                     file_off=code_base + d1_off, orig_bytes=d1_orig, patch_bytes=d1_patch, state=d1_state),
                dict(key="D2", label="headless switch-source check (allow settings.json switch)",
                     file_off=code_base + d2_off, orig_bytes=d2_orig, patch_bytes=d2_patch, state=d2_state),
            ]
        states = {e["key"]: e["state"] for e in prov + desk}
        return dict(kind="aot", version=version, size=size, src=aot_base, src_len=exec_sz, rec=code_base,
                    hdr=(0, 0, 0), hdr_state="aot", name="BUNAOT01", layout="AOT",
                    states=states, provider_edits=prov, desktop_edits=desk)


def locate(f):
    """Read-only.  Find the opt-in module: its source range, its header record and the state of the
    header fields.  Raises Refuse on anything unexpected."""
    size = os.fstat(f.fileno()).st_size
    with mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as mm:
        pos = None
        for a in ANCHORS:
            hits = find_all(mm, a)
            if len(hits) == 1:
                pos = hits[0]
                break
        if pos is None:
            raise Refuse("cannot find the Code Mode opt-in module (no unique anchor string)")
        src = mm.rfind(CHUNK_HDR, 0, pos)
        if src < 0 or pos - src > 262144:
            raise Refuse("module chunk header not found")
        m = re.search(rb"// Version: (\d+\.\d+\.\d+)", mm[src:src + 512])
        version = m.group(1).decode("ascii") if m else "unknown"
        recs, root = header_records(mm, size, src)
        # Shape of the three bytecode fields, as measured on the known builds:
        #   data files   : 0, 0, 0
        #   code modules : A > 0, B > 0, A + B == C, third field is 0 or C
        # where C is one constant for the whole file.  Anything else means the format differs and
        # the three fields must not be touched.
        sums = [fl[6] + fl[7] for pp, fl, name in recs if fl[6] > 0]
        if len(sums) < 100:
            raise Refuse("header record table not recognized (no code modules)")
        c = max(set(sums), key=sums.count)
        bad = sum(1 for pp, fl, name in recs
                  if not (fl[6] == 0 and fl[7] == 0 and fl[8] == 0)
                  and not (fl[6] > 0 and fl[7] > 0 and fl[6] + fl[7] == c and fl[8] in (0, c)))
        if bad:
            raise Refuse("header record layout differs from the known format (%d inconsistent records)" % bad)
        rec, fl, name = [(pp, fl, name) for pp, fl, name in recs if fl[2] and root + fl[2] == src][0]
        body = bytes(mm[src: src + fl[3]])
        missing = [mk.decode("ascii") for mk in COMMON_MARKERS if mk not in body]
        if missing:
            raise Refuse("module does not look like the Code Mode opt-in module (missing: %s)" % ",".join(missing))
        return dict(version=version, size=size, src=src, src_len=fl[3], rec=rec, hdr=fl[6:9],
                    body=body, name=name.decode("ascii", "replace").rsplit("/", 1)[-1], nrec=len(recs))


def header_state(hdr):
    """"patched" = the three fields were zeroed; "original" = untouched shape (A > 0, B > 0, third
    field 0 or A + B); anything else is unknown."""
    a, b, end = hdr
    if a == 0 and b == 0 and end == 0:
        return "patched"
    if a > 0 and b > 0 and end in (0, a + b):
        return "original"
    return "unknown"


def one_state(body, e):
    """-> ("original"|"patched"|"unknown", captured identifiers, matched bytes)"""
    co, cn = list(re.finditer(e["old"], body)), list(re.finditer(e["new"], body))
    if len(co) == 1 and not cn:
        return "original", co[0].groups(), co[0].group(0)
    if len(cn) == 1 and not co:
        return "patched", cn[0].groups(), cn[0].group(0)
    return "unknown", (), b""


def edit_list(body, layout, profile):
    """The edits of a profile, in so far as their text occurs in this module."""
    edits = list(LAYOUTS[layout]["provider"])
    if profile == "desktop":
        if not LAYOUTS[layout]["desktop"]:
            raise Refuse('profile "desktop" is not defined for this module layout; it exists for the '
                         'Claude Code copies that Desktop installs on SSH hosts (layouts A and B) only')
        edits += desktop_edits(layout, body)
    return edits


def describe(path, profile="provider"):
    """Read-only.  Everything known about a file, or Refuse."""
    with open(path, "rb") as f:
        aot = locate_aot(f, profile)
        if aot is not None:
            aot["path"] = path
            return aot
        info = locate(f)
    body = info["body"]
    layouts = [k for k, v in LAYOUTS.items() if all(mk in body for mk in v["markers"])]
    if len(layouts) != 1:
        raise Refuse("module does not look like a known Code Mode opt-in module (%d layouts match)" % len(layouts))
    layout = layouts[0]
    edits = edit_list(body, layout, profile)
    states, rolemap = {}, {}
    for e in edits:
        st, g, _ = one_state(body, e)
        if st == "unknown":
            raise Refuse("module does not look like the Code Mode opt-in module (pattern %s is not found "
                         "exactly once)" % e["key"])
        states[e["key"]] = st
        roles = e["roles"] if st == "original" else e.get("roles_new", e["roles"])
        if len(roles) != len(g):
            raise Refuse("internal error: edit %s captures %d identifiers, %d are named" % (e["key"], len(g), len(roles)))
        for role, name in zip(roles, [x.decode("ascii", "replace") for x in g]):
            rolemap.setdefault(role, set()).add(name)
    # One role, one identifier: the edits are known to address the same predicate functions.
    consistent = all(len(names) <= 1 for names in rolemap.values())
    if layout == "A":
        consistent = consistent and "first_party_credentials" in rolemap and "custom_base_url" in rolemap
        if profile == "desktop":
            # D1 tests the same headless predicate as E2 (role "noninteractive"); the headless rule (D2) and the
            # veto callback (D4) are present.  D4's provider predicate is the one of E2..E4.
            consistent = consistent and {"noninteractive", "headless", "switch_review", "review_result", "veto_register"} <= set(rolemap)
            if "consent_ok" in rolemap:          # the function D2 was tied to is the consent check, not a predicate
                consistent = consistent and all(rolemap["consent_ok"].isdisjoint(names)
                                                for role, names in rolemap.items() if role != "consent_ok")
    else:
        consistent = consistent and "provider_ok" in rolemap
        if profile == "desktop":
            consistent = (consistent and "gate_value_fn" in rolemap and "gate_source_fn" in rolemap
                          and rolemap["gate_value_fn"] != rolemap["gate_source_fn"])
    if not consistent:
        raise Refuse("the edits do not agree on the predicate functions they address; not a known module")
    prov = [e for e in edits if e["key"][0] in "EB"]
    desk = [e for e in edits if e["key"][0] == "D"]
    info.update(path=path, layout=layout, hdr_state=header_state(info["hdr"]), states=states,
                provider_edits=prov, desktop_edits=desk)
    return info


def overall(info):
    s = info["states"]
    prov = [s[e["key"]] for e in info["provider_edits"]]
    desk = [s[e["key"]] for e in info["desktop_edits"]]
    if info["hdr_state"] == "aot":
        if all(x == "original" for x in prov + desk):
            return "ORIGINAL"
        if all(x == "patched" for x in prov) and all(x == "original" for x in desk):
            return "PATCHED (provider)"
        if all(x == "patched" for x in prov + desk):
            return "PATCHED (provider+desktop)"
        return "UNKNOWN"
    if info["hdr_state"] == "original" and all(x == "original" for x in prov + desk):
        return "ORIGINAL"
    if info["hdr_state"] == "patched" and all(x == "patched" for x in prov) and all(x == "original" for x in desk):
        return "PATCHED (provider)"
    if info["hdr_state"] == "patched" and all(x == "patched" for x in prov + desk):
        return "PATCHED (provider+desktop)"
    return "UNKNOWN"


def patch_copy(path, profile):
    """Apply the profile to `path`, which must be a dispensable COPY.  Returns the edits made."""
    with open(path, "r+b") as f:
        aot = locate_aot(f, profile)
        if aot is not None:
            todo = [e for e in aot["provider_edits"] + aot["desktop_edits"] if e["state"] == "original"]
            for e in todo:
                old, new = e["orig_bytes"], e["patch_bytes"]
                if old is None or len(old) != len(new):
                    raise Refuse("internal error: invalid AOT edit %s" % e["key"])
                f.seek(e["file_off"])
                if f.read(len(old)) != old:
                    raise Refuse("AOT code changed while working (%s)" % e["key"])
                f.seek(e["file_off"])
                f.write(new)
            f.flush()
            os.fsync(f.fileno())
            want = "PATCHED (provider+desktop)" if profile == "desktop" else "PATCHED (provider)"
            if overall(describe(path, profile)) != want:
                raise Refuse("verification of the patched AOT copy failed")
            return [e["key"] for e in todo]
        info = locate(f)
        layouts = [k for k, v in LAYOUTS.items() if all(mk in info["body"] for mk in v["markers"])]
        if len(layouts) != 1:
            raise Refuse("module does not look like a known Code Mode opt-in module")
        edits = edit_list(info["body"], layouts[0], profile)
        todo = []
        for e in edits:
            st, _, _ = one_state(info["body"], e)
            if st == "original":
                todo.append(e)
            elif st != "patched":
                raise Refuse("pattern %s is not found exactly once" % e["key"])
        if info["hdr"] != (0, 0, 0) and header_state(info["hdr"]) != "original":
            raise Refuse("the module's bytecode fields are in an unknown state")
        if info["hdr"] != (0, 0, 0):
            f.seek(info["rec"] + HDR_OFF)
            if f.read(12) != struct.pack("<3I", *info["hdr"]):
                raise Refuse("header record changed while working")
            f.seek(info["rec"] + HDR_OFF)
            f.write(struct.pack("<3I", 0, 0, 0))
        for e in todo:
            hits = list(re.finditer(e["old"], info["body"]))
            if len(hits) != 1:
                raise Refuse("pattern %s matched %d times" % (e["key"], len(hits)))
            off = info["src"] + hits[0].start()
            old = hits[0].group(0)
            new = e["build"](old)
            if len(new) != len(old):
                raise Refuse("internal error: replacement length differs (%s)" % e["key"])
            if not re.fullmatch(e["new"], new):
                raise Refuse("internal error: replacement is not the patched form (%s)" % e["key"])
            f.seek(off)
            if f.read(len(old)) != old:
                raise Refuse("source changed while working")
            f.seek(off)
            f.write(new)
        f.flush()
        os.fsync(f.fileno())
    if overall(describe(path, profile)) != ("PATCHED (provider+desktop)" if profile == "desktop" else "PATCHED (provider)"):
        raise Refuse("verification of the patched copy failed")
    return [e["key"] for e in todo]


# ----------------------------------------------------------- this machine ----

def kind_of(path):
    p = os.path.realpath(path).replace(os.sep, "/")
    if "/.claude/remote/ccd-cli/" in p:
        return "desktop-remote"
    if "/node_modules/@anthropic-ai/claude-code/" in p or "/@anthropic-ai/claude-code" in p:
        return "npm"
    return "other"


KIND_TEXT = {"npm": "npm native build", "desktop-remote": "Claude Desktop remote copy", "other": "native build"}


def npm_binary():
    """The native Claude Code that the `claude` command starts.  No path is hard-coded."""
    cands = []
    w = shutil.which("claude")
    if w:
        cands.append(os.path.realpath(w))
    for pat in ("~/.local/share/claude/versions/*", "~/.local/bin/claude", "~/.npm-global/bin/claude",
                "~/.bun/bin/claude", "~/.claude/local/claude"):
        cands += sorted(glob.glob(os.path.expanduser(pat)), key=os.path.getmtime, reverse=True)
    for c in cands:
        try:
            if os.path.isfile(c) and os.path.getsize(c) > MIN_NATIVE_SIZE:
                return c
        except OSError:
            pass
    return None


def version_key(path):
    """<version>-<hash> -> (major, minor, patch), so copies can be sorted by version."""
    try:
        return tuple(int(x) for x in os.path.basename(path).split("-")[0].split("."))
    except ValueError:
        return (0,)


def remote_copies():
    out = []
    for p in sorted(glob.glob(os.path.expanduser("~/.claude/remote/ccd-cli/*")), key=version_key, reverse=True):
        try:
            if os.path.isfile(p) and not os.path.islink(p) and os.path.getsize(p) > MIN_NATIVE_SIZE:
                out.append(os.path.realpath(p))
        except OSError:
            pass
    return out


def processes_using(path):
    """Linux: pids whose running executable is this file."""
    real = os.path.realpath(path)
    pids = []
    try:
        names = os.listdir("/proc")
    except OSError:
        return None
    for name in names:
        if name.isdigit():
            try:
                if os.path.realpath("/proc/%s/exe" % name) == real:
                    pids.append(int(name))
            except OSError:
                pass
    return sorted(pids)


def boot_run(copy, work, env, value):
    """Start the copy once in headless mode without a prompt, with the switch set to `value`.
    No API request is made."""
    env[ENV_KEY] = value
    try:
        r = subprocess.run([copy, "-p"], stdin=subprocess.DEVNULL, capture_output=True, timeout=180,
                           env=env, cwd=work)
    except subprocess.TimeoutExpired:
        raise Refuse("the patched copy did not stop within 180 s")
    return (r.stdout + r.stderr).decode("utf-8", "replace")


def boot_test(copy, profile):
    """Start the patched copy in a private configuration and prove that it runs and that the patched
    module is executed.  With the provider profile a headless start is still refused (for other
    reasons), which prints the Code Mode line.  With the desktop profile nothing is judged in the
    first start: this test has no API route and no saved consent, and a copy of layout A refuses a
    headless start for one of the two (its headless rule, or the organisation policy that cannot be
    read without a route).  A second start is made with a value that is not 1: the same module
    refuses that with its own message.  Whether a Desktop session really gets Code Mode is what
    codemode_verify.py desktop checks, against a local stand-in."""
    work = tempfile.mkdtemp(prefix="codemode-boot-")
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE_", "ANTHROPIC_"))}
    env.update({"CLAUDE_CONFIG_DIR": work, "DISABLE_AUTOUPDATER": "1", "DISABLE_TELEMETRY": "1",
                "DISABLE_ERROR_REPORTING": "1", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
                "DO_NOT_TRACK": "1", "DISABLE_GROWTHBOOK": "1"})
    try:
        with open(os.path.join(work, ".claude.json"), "w", encoding="utf-8") as f:
            json.dump({"hasCompletedOnboarding": True, "theme": "dark"}, f)
        out = boot_run(copy, work, env, "1")
        if "Input must be provided" not in out:
            raise Refuse("the patched copy did not stop with the expected 'no input' message")
        if profile != "desktop" and "Code Mode (experimental)" not in out:
            raise Refuse("the patched copy did not get as far as the Code Mode start-up check")
        if profile == "desktop":
            out = boot_run(copy, work, env, "bogus")
            if "Code Mode (experimental)" not in out or "must be 1 to turn it on" not in out:
                raise Refuse("the patched copy did not get as far as the Code Mode start-up check")
    finally:
        shutil.rmtree(work, ignore_errors=True)


def copy_verified(src, dst):
    """Copy src -> dst through a temp file in dst's folder; the copy must hash the same."""
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    tmp = dst + ".tmp-%d" % os.getpid()
    shutil.copyfile(src, tmp)
    shutil.copymode(src, tmp)
    if sha256_file(tmp) != sha256_file(src):
        os.remove(tmp)
        raise Refuse("copy verification failed for " + os.path.basename(dst))
    os.replace(tmp, dst)


def swap_in(staging, target):
    """Replace target with staging without editing either in place."""
    try:
        os.replace(staging, target)
    except OSError as ex:
        if ex.errno != 18:                        # EXDEV: different file systems
            raise
        tmp = target + ".codemode-tmp-%d" % os.getpid()
        shutil.copyfile(staging, tmp)
        shutil.copymode(staging, tmp)
        os.replace(tmp, target)
        os.remove(staging)


def staging_copy_of(original, backup_dir):
    d = tempfile.mkdtemp(prefix=".codemode-staging-", dir=backup_dir)
    staging = os.path.join(d, "copy")
    copy_verified(original, staging)
    return staging


def target_state(path, profile):
    try:
        info = describe(path, profile)
    except Refuse as ex:
        say("binary : %s" % os.path.basename(path))
        say("REFUSED: %s" % ex)
        return None
    say("build  : version %s, %d bytes, %s, known build: %s" % (
        info["version"], info["size"], KIND_TEXT.get(kind_of(path), "native build"),
        "yes" if sha256_file(path) in KNOWN_BUILDS else "no"))
    if info.get("kind") == "aot":
        say("module : %s  aot offset 0x%x  code offset 0x%x (%d bytes)  %s" % (
            info["name"], info["src"], info["rec"], info["src_len"], LAYOUTS[info["layout"]]["label"]))
        say("header : native AOT (no bytecode fields to clear)")
    else:
        say("module : %s  source offset %d (%d bytes)  header record %d  %s" % (
            info["name"], info["src"], info["src_len"], info["rec"], LAYOUTS[info["layout"]]["label"]))
        say("header : bytecode fields %s -> %s" % (info["hdr"], info["hdr_state"]))
    for e in info["provider_edits"] + info["desktop_edits"]:
        say("  [%s] %s %s" % (info["states"][e["key"]], e["key"], e["label"]))
    return info


def cmd_targets(args):
    found = []
    n = npm_binary()
    if n:
        found.append(("claude command", n))
    for r in remote_copies():
        found.append(("Desktop remote copy", r))
    if not found:
        say("no native Claude Code build found (neither the `claude` command nor ~/.claude/remote/ccd-cli)")
        say("RESULT: REFUSED")
        return 1
    bad = 0
    for role, path in found:
        say("%s: %s" % (role, path))
        info = target_state(path, args.profile)
        if info is None:
            bad += 1
        else:
            say("state  : %s" % overall(info))
        say("")
    say("RESULT: %s" % ("PASS" if not bad else "REFUSED"))
    return 1 if bad else 0


def cmd_preflight(args):
    fails = 0

    def line(ok, text, warn=False):
        nonlocal fails
        tag = "PASS" if ok else ("WARN" if warn else "FAIL")
        if not ok and not warn:
            fails += 1
        say("[%s] %s" % (tag, text))

    linux = sys.platform.startswith("linux")
    line(linux, "operating system: %s (this tool was exercised on Linux only)" % sys.platform)
    line(sys.version_info >= (3, 8), "Python: %d.%d (needs 3.8 or newer)" % sys.version_info[:2])
    path = os.path.abspath(args.file) if args.file else npm_binary()
    line(path is not None, "Claude Code: %s" % (
        "found (%s) %s" % (KIND_TEXT.get(kind_of(path), "native build"), path) if path else
        "not found - install it with: npm install -g @anthropic-ai/claude-code"))
    if path is None:
        say("RESULT: FAIL")
        return 1
    size = os.path.getsize(path)
    native = size > MIN_NATIVE_SIZE
    line(native, "build: %s (%d bytes)" % ("native executable" if native else "NOT a native executable", size))
    try:
        info = describe(path, args.profile)
    except Refuse as ex:
        say("REFUSED: %s" % ex)
        say("RESULT: REFUSED")
        return 1
    line(bool(re.match(r"\d+\.\d+\.\d+$", info["version"])), "Claude Code version: %s" % info["version"])
    known = sha256_file(path) in KNOWN_BUILDS
    line(known, "build: %s" % ("known build, every step of this tool was exercised on it" if known else
                               "NOT one of the builds this tool was exercised on; the tool matches by content "
                               "and refuses on any difference"), warn=not known)
    line(bool(shutil.which("bash")), "Bash: %s" % ("found" if shutil.which("bash") else "not found"))
    pids = processes_using(path)
    if pids is None:
        say("[INFO] could not list the processes that use this binary")
    else:
        say("[INFO] processes running this binary now: %d %s" % (
            len(pids), "(they keep the old file until they exit; new sessions get the patched one)" if pids else ""))
    settings = os.path.join(os.path.expanduser("~"), ".claude", "settings.json")
    base = None
    try:
        env = json.load(open(settings, encoding="utf-8-sig")).get("env", {}) or {}
        base = bool(env.get("ANTHROPIC_BASE_URL"))
        line(True, "settings file: valid JSON")
    except FileNotFoundError:
        line(True, "settings file: none yet")
    except Exception as ex:
        line(False, "settings file: cannot read it (%s)" % type(ex).__name__)
    say("[INFO] API route: %s" % ("custom base URL is set (requests go through a gateway) - the patch is for this case"
                                  if base else "no custom base URL set in ~/.claude/settings.json (direct Anthropic API)"
                                             " - the patch is probably not needed"))
    try:
        free = shutil.disk_usage(os.path.expanduser("~")).free
        line(free >= 3 * size, "disk space: %d MB free in the home folder, %d MB needed" % (
            free // 1048576, 3 * size // 1048576))
    except OSError as ex:
        line(False, "disk space: cannot determine it (%s)" % type(ex).__name__)
    rem = remote_copies()
    say("[INFO] Desktop remote copies: %d under ~/.claude/remote/ccd-cli%s" % (
        len(rem), " (see --targets; Desktop sessions use these, not the npm build)" if rem else ""))
    say("RESULT: %s" % ("PASS" if not fails else "FAIL"))
    return 1 if fails else 0


def backup_folder(args):
    return os.path.abspath(args.backup_dir) if args.backup_dir else os.path.join(os.path.expanduser("~"), ".claude", "backup")


def backup_for(args, path, info):
    if args.backup:
        return os.path.abspath(args.backup)
    return os.path.join(backup_folder(args), "%s.bak-%s-codemode" % (os.path.basename(path), info["version"]))


def cmd_check(args):
    path = os.path.abspath(args.file) if args.file else npm_binary()
    if path is None:
        say("REFUSED: claude not found; pass --file PATH")
        say("RESULT: REFUSED")
        return 1
    try:
        info = describe(path, args.profile)
    except Refuse as ex:
        say("binary : %s" % os.path.basename(path))
        say("REFUSED: %s" % ex)
        say("RESULT: REFUSED")
        return 1
    target_state(path, args.profile)
    backup = backup_for(args, path, info)
    if os.path.isfile(backup):
        try:
            say("backup : present (%s)" % overall(describe(backup, args.profile)))
        except Refuse as ex:
            say("backup : present but NOT usable (%s)" % ex)
    else:
        say("backup : none - it is created by --apply before the binary is replaced")
    res = overall(info)
    say("RESULT: %s" % res)
    return 0 if res.startswith(("ORIGINAL", "PATCHED")) else 1


def ensure_backup(path, backup, want_original=True):
    """-> True if the backup was created now."""
    if os.path.isfile(backup):
        try:
            binfo = describe(backup)
        except Refuse as ex:
            raise Refuse("the existing backup is not a usable original of this binary: %s" % ex)
        if binfo["size"] != os.path.getsize(path) or binfo["version"] != describe(path)["version"]:
            raise Refuse("the existing backup has a different size or version than this binary; it belongs to another build")
        return False
    if overall(describe(path)) != "ORIGINAL":
        raise Refuse("the binary is not in the original state, so an original backup cannot be made")
    copy_verified(path, backup)
    if overall(describe(backup)) != "ORIGINAL":
        raise Refuse("the backup does not read as an original")
    return True


def apply_one(path, profile, args):
    want = "PATCHED (provider+desktop)" if profile == "desktop" else "PATCHED (provider)"
    if profile == "desktop" and kind_of(path) != "desktop-remote" and not args.file:
        raise Refuse('profile "desktop" is for the copies under ~/.claude/remote/ccd-cli; pass --file PATH or --remote')
    info = describe(path, profile)
    backup = backup_for(args, path, info)
    say("target : %s (%s)" % (path, KIND_TEXT.get(kind_of(path), "native build")))
    state = overall(info)
    if state == want:
        say("nothing to do: the binary is already in the requested state")
        say("RESULT: PASS")
        return 0
    if state == "ORIGINAL" or (profile == "desktop" and state == "PATCHED (provider)"):
        pass
    elif state.startswith("PATCHED"):
        raise Refuse("the binary carries more than this profile asks for (%s); restore it first if you want that" % state)
    else:
        raise Refuse("the binary is in state %s; restore it from its backup first (see --restore)" % state)
    if ensure_backup(path, backup):
        say("backup : created and verified")
    else:
        say("backup : already present")
    staging = staging_copy_of(backup, os.path.dirname(backup))
    try:
        made = patch_copy(staging, profile)
        if info.get("kind") == "aot":
            say("patch  : applied to a copy, %d AOT code edit(s)" % len(made))
        else:
            say("patch  : applied to a copy, %d source edit(s) + header fields zeroed" % len(made))
        if not args.no_boot_test:
            boot_test(staging, profile)
            say("boot   : the patched copy starts and loads the module")
        digest = sha256_file(staging)
        pids = processes_using(path)
        if pids:
            say("[INFO] %d process(es) are running the old file; they keep it until they exit" % len(pids))
        swap_in(staging, path)
    except Exception:
        if os.path.exists(staging):
            shutil.rmtree(os.path.dirname(staging), ignore_errors=True)
        raise
    shutil.rmtree(os.path.dirname(staging), ignore_errors=True)
    if overall(describe(path, profile)) != want or sha256_file(path) != digest:
        raise Refuse("the installed binary did not end up in the patched state")
    say("install: patched copy is now the installed binary")
    say("RESULT: PASS")
    return 0


def cmd_apply(args):
    paths = []
    if args.file:
        paths.append(os.path.abspath(args.file))
    elif args.remote and args.profile == "desktop":
        pass
    else:
        n = npm_binary()
        if n is None:
            if not args.remote:
                raise Refuse("claude not found; pass --file PATH")
        else:
            paths.append(n)
    if args.remote:
        rem = remote_copies()
        if not rem:
            raise Refuse("no Desktop remote copies under ~/.claude/remote/ccd-cli")
        paths += [r for r in rem if r not in paths]
    rc = 0
    for path in paths:
        try:
            rc |= apply_one(path, args.profile, args)
        except Refuse as ex:
            say("REFUSED: %s" % ex)
            say("RESULT: REFUSED")
            rc = 1
    return rc


def restore_one(path, args):
    try:
        info = describe(path)
    except Refuse:
        # A binary is never patched without a backup of its own size being made first.  Where there is
        # none, this tool left the file as it found it.
        size = os.path.getsize(path)
        kept = [args.backup] if args.backup else glob.glob(
            os.path.join(backup_folder(args), "%s.bak-*-codemode" % os.path.basename(path)))
        if not any(os.path.isfile(b) and os.path.getsize(b) == size for b in kept):
            say("target : %s" % path)
            say("nothing to do: this tool made no backup of this file, so it never patched it")
            say("RESULT: PASS")
            return 0
        raise
    backup = backup_for(args, path, info)
    if not os.path.isfile(backup):
        if overall(describe(path, args.profile)) == "ORIGINAL":
            say("target : %s" % path)
            say("nothing to do: no backup of this binary exists and it is the original")
            say("RESULT: PASS")
            return 0
        raise Refuse("no backup found - nothing to restore from")
    if os.path.getsize(backup) != os.path.getsize(path):
        raise Refuse("the backup has a different size than the installed binary; it belongs to another build")
    if overall(describe(backup)) != "ORIGINAL":
        raise Refuse("the backup is not in the original state")
    say("target : %s" % path)
    if sha256_file(path) == sha256_file(backup):
        say("nothing to do: the binary is already the original")
        say("RESULT: PASS")
        return 0
    staging = staging_copy_of(backup, os.path.dirname(backup))
    try:
        pids = processes_using(path)
        if pids:
            say("[INFO] %d process(es) are running the patched file; they keep it until they exit" % len(pids))
        swap_in(staging, path)
    finally:
        if os.path.exists(staging):
            shutil.rmtree(os.path.dirname(staging), ignore_errors=True)
    if sha256_file(path) != sha256_file(backup):
        raise Refuse("restore verification failed")
    say("restore: the installed binary is byte-for-byte the original again")
    say("RESULT: PASS")
    return 0


def cmd_restore(args):
    paths = []
    if args.file:
        paths.append(os.path.abspath(args.file))
    elif not args.remote:
        n = npm_binary()
        if n is not None:
            paths.append(n)
    if args.remote:
        paths += [r for r in remote_copies() if r not in paths]
    if not paths:
        say("nothing to do: no Claude Code binary found here to restore")
        say("RESULT: PASS")
        return 0
    rc = 0
    for path in paths:
        try:
            rc |= restore_one(path, args)
        except Refuse as ex:
            say("REFUSED: %s" % ex)
            say("RESULT: REFUSED")
            rc = 1
    return rc


def main():
    ap = argparse.ArgumentParser(description="Enable Claude Code's Code Mode behind a non-Anthropic base URL (Linux).")
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--targets", action="store_true", help="list the Claude Code binaries found here and their state")
    g.add_argument("--preflight", action="store_true", help="check this machine")
    g.add_argument("--check", action="store_true", help="report the state of a binary (default)")
    g.add_argument("--apply", action="store_true", help="back up the original, then patch")
    g.add_argument("--restore", action="store_true", help="put the original binary back")
    ap.add_argument("--file", help="a Claude Code binary (default: the one the `claude` command starts)")
    ap.add_argument("--remote", action="store_true", help="also every copy under ~/.claude/remote/ccd-cli")
    ap.add_argument("--profile", choices=["provider", "desktop"], default="provider",
                    help="provider: for interactive terminal use (default); desktop: for the copies Desktop installs "
                         "on SSH hosts (experimental)")
    ap.add_argument("--backup", help="path of the pristine backup")
    ap.add_argument("--backup-dir", help="folder for backups (default: ~/.claude/backup)")
    ap.add_argument("--no-boot-test", action="store_true", help="testing aid: do not start the patched copy")
    args = ap.parse_args()
    mode = "targets" if args.targets else "preflight" if args.preflight else "restore" if args.restore \
        else "apply" if args.apply else "check"
    try:
        if not sys.platform.startswith("linux") and mode != "check":
            raise Refuse("this tool needs Linux (the running-process check and the boot test were only exercised here)")
        if args.profile == "desktop" and mode == "preflight" and not args.file:
            raise Refuse('profile "desktop" needs --file PATH (a copy under ~/.claude/remote/ccd-cli)')
        return {"targets": lambda: cmd_targets(args), "preflight": lambda: cmd_preflight(args),
                "check": lambda: cmd_check(args), "apply": lambda: cmd_apply(args),
                "restore": lambda: cmd_restore(args)}[mode]()
    except Refuse as ex:
        say("REFUSED: %s" % ex)
        say("RESULT: REFUSED")
        return 1
    except OSError as ex:
        say("REFUSED: a file is locked, missing or not writable (%s: %s)" % (type(ex).__name__, ex.strerror))
        say("RESULT: REFUSED")
        return 1
    except Exception:                           # a defect of this tool, or a file unlike any known build
        traceback.print_exc()
        say("REFUSED: internal error; an installed binary was replaced only if \"install:\" was printed above")
        say("RESULT: REFUSED")
        return 1


if __name__ == "__main__":
    sys.exit(main())
