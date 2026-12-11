"""Read the muse.ai login straight from a browser's cookie store.

Firefox, on every system: cookies.sqlite holds plain values, so nothing needs
decrypting.

Chromium browsers, macOS only: values are AES-128-CBC encrypted with a key
derived from the browser's "Safe Storage" password in the login keychain, so
macOS asks the user once before `security` may read it. (Windows Chromium uses
app-bound encryption that only the browser itself can undo.)

Nothing here needs Node.js or a debugging port, and the browser can stay closed.
"""
import ctypes
import glob
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

SUPPORT = os.path.expanduser("~/Library/Application Support")

# name -> (data dir under Application Support, keychain service, keychain account)
BROWSERS = {
    "chrome": ("Google/Chrome", "Chrome Safe Storage", "Chrome"),
    "brave": ("BraveSoftware/Brave-Browser", "Brave Safe Storage", "Brave"),
    "arc": ("Arc/User Data", "Arc Safe Storage", "Arc"),
    "edge": ("Microsoft Edge", "Microsoft Edge Safe Storage", "Microsoft Edge"),
    "chromium": ("Chromium", "Chromium Safe Storage", "Chromium"),
}

KEYCHAIN_WAIT = 120   # seconds; macOS shows an Allow dialog the first time

CHROMIUM_SQL = ("SELECT host_key, name, path, is_secure, expires_utc, value, encrypted_value "
                "FROM cookies WHERE host_key IN ('muse.ai', '.muse.ai')")
# Default container only: container tabs keep a second copy of each cookie.
FIREFOX_SQL = ("SELECT host, name, path, isSecure, expiry, value FROM moz_cookies "
               "WHERE host IN ('muse.ai', '.muse.ai') AND originAttributes = ''")


class BrowserCookieError(RuntimeError):
    pass


def supported():
    return sys.platform == "darwin"


def cookie_stores(names=None):
    """(browser, profile, path) for every cookie database that exists."""
    found = []
    for name in names or BROWSERS:
        try:
            data_dir = BROWSERS[name][0]
        except KeyError:
            raise BrowserCookieError(
                f"unknown browser '{name}'; choose from: "
                + ", ".join(["auto", *BROWSERS])
            ) from None
        base = os.path.join(SUPPORT, data_dir)
        try:
            profiles = sorted(os.listdir(base))
        except OSError:
            continue
        for profile in profiles:
            if profile != "Default" and not profile.startswith("Profile "):
                continue
            for rel in ("Network/Cookies", "Cookies"):
                path = os.path.join(base, profile, rel)
                if os.path.isfile(path):
                    found.append((name, profile, path))
                    break
    return found


def _file_stamp(path):
    try:
        s = os.stat(path)
    except FileNotFoundError:
        return None
    return s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns


def firefox_roots():
    """Directories that hold Firefox profile folders on this system."""
    if sys.platform == "win32":
        return [os.path.join(os.environ.get("APPDATA", ""), "Mozilla", "Firefox", "Profiles")]
    if sys.platform == "darwin":
        return [os.path.join(SUPPORT, "Firefox", "Profiles")]
    home = os.path.expanduser("~")
    return [os.path.join(home, rel) for rel in (
        ".mozilla/firefox", "snap/firefox/common/.mozilla/firefox",
        ".var/app/org.mozilla.firefox/.mozilla/firefox")]


def _firefox_expires(expiry):
    # Newer Firefox stores milliseconds, older seconds; 0 marks a session cookie.
    return int(expiry / 1000 if expiry > 1e11 else expiry or 0)


def _firefox_paths(profile=None):
    paths = sorted(p for root in firefox_roots()
                   for p in glob.glob(os.path.join(glob.escape(root), "*", "cookies.sqlite")))
    if profile:
        paths = [p for p in paths
                 if os.path.basename(os.path.dirname(p)) == profile]
    return paths


def read_firefox_cookies(profile=None):
    """(jar, source) from the Firefox profile with the newest muse.ai login.

    With `profile`, only that profile folder is read: the way to export a
    second account instead of whichever login happens to be newest.
    """
    paths = _firefox_paths(profile)
    if not paths:
        raise BrowserCookieError(
            f"no Firefox profile named '{profile}'" if profile else "no Firefox profile found")
    now = time.time()
    best, errors = None, []
    for path in paths:
        try:
            rows = _muse_rows(path, FIREFOX_SQL)
        except BrowserCookieError as e:
            errors.append(str(e))
            continue
        jar = [{"name": name, "domain": host, "path": cpath or "/", "secure": bool(secure),
                "expires": _firefox_expires(expiry), "value": value or ""}
               for host, name, cpath, secure, expiry, value in rows]
        jar = [c for c in jar if not c["expires"] or c["expires"] > now]
        sess = [c["expires"] or float("inf") for c in jar if c["name"] == "hatch_sess" and c["value"]]
        if sess and (best is None or max(sess) > best[0]):
            best = (max(sess), jar, path)
    if best:
        return best[1], f"firefox ({os.path.basename(os.path.dirname(best[2]))})"
    if errors:
        raise BrowserCookieError("; ".join(errors))
    raise BrowserCookieError(
        f"no muse.ai login (hatch_sess) in Firefox profile '{profile}'" if profile
        else "no muse.ai login (hatch_sess) in Firefox")


def _muse_rows(path, sql=CHROMIUM_SQL):
    """muse.ai rows from a copy of the database (the browser locks the original)."""
    paths = [path, path + "-wal", path + "-journal"]
    try:
        for _ in range(3):
            before = [_file_stamp(p) for p in paths]
            with tempfile.TemporaryDirectory(prefix="muse-cli-") as tmp:  # mode 0700
                copy = os.path.join(tmp, "Cookies")
                try:
                    shutil.copy(path, copy)
                    for src, stamp in zip(paths[1:], before[1:]):
                        if stamp is not None:
                            shutil.copy(src, copy + src[len(path):])
                except FileNotFoundError:
                    continue
                # A checkpoint between copying the DB and WAL can silently lose cookies.
                if before != [_file_stamp(p) for p in paths]:
                    continue
                db = sqlite3.connect(copy)
                try:
                    return db.execute(sql).fetchall()
                finally:
                    db.close()
    except (OSError, sqlite3.Error) as e:
        raise BrowserCookieError(f"cannot read {path}: {e}")
    raise BrowserCookieError(f"cookie database changed while reading {path}; close the browser and retry")


def _safe_storage_key(service, account):
    try:
        r = subprocess.run(["security", "find-generic-password", "-w", "-s", service, "-a", account],
                           capture_output=True, text=True, timeout=KEYCHAIN_WAIT)
    except subprocess.TimeoutExpired:
        raise BrowserCookieError("timed out waiting for the macOS keychain prompt")
    except OSError as e:
        raise BrowserCookieError(f"could not read '{service}' from the keychain ({e})")
    if r.returncode != 0:
        why = (r.stderr or "").strip().splitlines()[-1:] or [f"exit {r.returncode}"]
        raise BrowserCookieError(f"could not read '{service}' from the keychain ({why[0]})")
    # 1003 rounds, fixed salt: Chromium's own derivation on macOS.
    return hashlib.pbkdf2_hmac("sha1", r.stdout.strip().encode(), b"saltysalt", 1003, 16)


def _aes_cbc_decrypt(key, iv, data):
    lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
    lib.CCCrypt.argtypes = [ctypes.c_uint32, ctypes.c_uint32, ctypes.c_uint32,
                            ctypes.c_char_p, ctypes.c_size_t, ctypes.c_char_p,
                            ctypes.c_char_p, ctypes.c_size_t,
                            ctypes.c_void_p, ctypes.c_size_t, ctypes.POINTER(ctypes.c_size_t)]
    out = ctypes.create_string_buffer(len(data) + 16)
    moved = ctypes.c_size_t()
    # op 1 = decrypt, algorithm 0 = AES, options 1 = PKCS7 padding
    rc = lib.CCCrypt(1, 0, 1, key, len(key), iv, data, len(data), out, len(out), ctypes.byref(moved))
    if rc != 0:
        raise BrowserCookieError(f"cookie decryption failed (CCCrypt {rc}); wrong keychain key?")
    return out.raw[:moved.value]


def _decrypt(blob, key, host, decrypt=_aes_cbc_decrypt):
    if blob[:3] not in (b"v10", b"v11"):
        raise BrowserCookieError("unknown cookie encryption format")
    plain = decrypt(key, b" " * 16, bytes(blob[3:]))
    # Chromium 130+ (cookie DB version 24) prefixes the value with SHA-256 of the host.
    if plain[:32] == hashlib.sha256(host.encode()).digest():
        plain = plain[32:]
    try:
        return plain.decode("utf-8")
    except UnicodeDecodeError:
        raise BrowserCookieError("cookie decrypted to garbage; wrong keychain key?")


def _expires(chrome_us):
    # Chromium counts microseconds from 1601-01-01; 0 marks a session cookie.
    return int(chrome_us / 1e6 - 11644473600) if chrome_us else 0


def read_cookies(browser="auto", profile=None, key_for=_safe_storage_key, decrypt=_aes_cbc_decrypt):
    """Return (jar, source) with the muse.ai cookies of the profile that is logged in.

    jar entries match what `auth export` writes: name, value, domain, path,
    secure, expires. The keychain is asked only once a profile with an
    unexpired `hatch_sess` row is found, so a browser without a muse.ai login never
    triggers a prompt. `auto` tries Chromium browsers first on macOS, then
    Firefox. Raises BrowserCookieError with a reason otherwise.
    """
    if browser == "firefox" or (browser == "auto" and not supported()):
        return read_firefox_cookies(profile)
    if not supported():
        raise BrowserCookieError("reading Chromium browsers directly is macOS-only; "
                                 "use --browser firefox or agent-browser")
    try:
        return _read_chromium(browser, key_for, decrypt, profile)
    except BrowserCookieError as e:
        if browser != "auto" or profile:
            raise
        try:
            return read_firefox_cookies()
        except BrowserCookieError as ff:
            raise BrowserCookieError(f"{e}; {ff}") from None


def _read_chromium(browser, key_for, decrypt, profile=None):
    names = None if browser == "auto" else [browser]
    stores = cookie_stores(names)
    if profile:
        stores = [s for s in stores if s[1] == profile]
    if not stores:
        raise BrowserCookieError(
            f"no browser profile named '{profile}'" if profile else
            "no Chromium-based browser profile found"
            if names is None else f"no {browser} profile found")
    logged_in, errors = [], []
    now = time.time()
    for name, profile, path in stores:
        try:
            rows = [r for r in _muse_rows(path) if not r[4] or _expires(r[4]) > now]
        except BrowserCookieError as e:
            errors.append(str(e))
            continue
        sess = [r for r in rows if r[1] == "hatch_sess"]
        if sess:
            logged_in.append((max(r[4] for r in sess), name, profile, rows))
    keys = {}
    for _, name, profile, rows in sorted(logged_in, key=lambda t: t[0], reverse=True):
        try:
            if name not in keys:
                _, service, account = BROWSERS[name]
                try:
                    keys[name] = key_for(service, account)
                except BrowserCookieError as e:
                    keys[name] = e
            key = keys[name]
            if isinstance(key, BrowserCookieError):
                raise key
            jar = []
            for host, cname, cpath, secure, expires, value, blob in rows:
                jar.append({"name": cname, "domain": host, "path": cpath or "/",
                            "secure": bool(secure), "expires": _expires(expires),
                            "value": _decrypt(blob, key, host, decrypt) if blob else value})
            if any(c["name"] == "hatch_sess" and c["value"] for c in jar):
                return jar, f"{name} ({profile})"
        except (BrowserCookieError, OSError) as e:
            errors.append(f"{name} ({profile}): {e}")
    if errors:
        raise BrowserCookieError("; ".join(errors))
    raise BrowserCookieError("no muse.ai login (hatch_sess) in " +
                             ", ".join(sorted({f"{n} {p}" for n, p, _ in stores})))


def login_profiles():
    """Browser profiles holding a muse.ai login, without decrypting anything.

    Rows: {"browser", "profile", "expires"} where expires is the hatch_sess
    expiry (0 = session cookie). This is how a user finds the --profile
    value that holds their second account.
    """
    now = time.time()
    rows = []
    for path in _firefox_paths():
        try:
            jar = _muse_rows(path, FIREFOX_SQL)
        except BrowserCookieError:
            continue
        sess = [_firefox_expires(e) for _h, name, _p, _s, e, value in jar
                if name == "hatch_sess" and value]
        sess = [e for e in sess if not e or e > now]
        if sess:
            rows.append({"browser": "firefox",
                         "profile": os.path.basename(os.path.dirname(path)),
                         "expires": max(sess)})
    if supported():
        for name, profile, path in cookie_stores():
            try:
                jar = _muse_rows(path)
            except BrowserCookieError:
                continue
            sess = [_expires(r[4]) for r in jar
                    if r[1] == "hatch_sess" and (r[5] or r[6])]
            sess = [e for e in sess if not e or e > now]
            if sess:
                rows.append({"browser": name, "profile": profile,
                             "expires": max(sess)})
    return sorted(rows, key=lambda r: (r["browser"], r["profile"]))


# -- dedicated sign-in window -------------------------------------------------
# Like muse-ai-connector (playwright-core + persistent Chrome profile): each
# account gets its own Chrome profile, the user signs in at muse.ai in a
# window opened for that account alone, and we poll the cookies over the
# DevTools protocol until the login lands. No browser profile is scanned, no
# cookie database is decrypted, and another account's profile can never be
# read by mistake. Works the same on macOS, Linux and Windows.

LOGIN_URL = "https://muse.ai/"
DEDICATED_TIMEOUT = 600   # seconds to finish signing in, as in the connector
DEDICATED_POLL = 1.0


def _app_paths(app, exe):
    # Apps may live in /Applications or the per-user ~/Applications.
    return (f"/Applications/{app}/Contents/MacOS/{exe}",
            os.path.expanduser(f"~/Applications/{app}/Contents/MacOS/{exe}"))


# Chromium-family executables, in preference order, per platform.
CHROMIUM_APPS = {
    "chrome": _app_paths("Google Chrome.app", "Google Chrome") + (
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
    "brave": _app_paths("Brave Browser.app", "Brave Browser") + (
        r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",),
    "edge": _app_paths("Microsoft Edge.app", "Microsoft Edge") + (
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
    "arc": _app_paths("Arc.app", "Arc"),
    "chromium": _app_paths("Chromium.app", "Chromium"),
}
CHROMIUM_COMMANDS = {
    "chrome": ("google-chrome", "google-chrome-stable", "chrome"),
    "brave": ("brave-browser", "brave"),
    "edge": ("microsoft-edge", "microsoft-edge-stable"),
    "chromium": ("chromium", "chromium-browser"),
}


def _find_dedicated_browser():
    """(name, executable) of a Chrome/Chromium-family browser, or None."""
    for name, paths in CHROMIUM_APPS.items():
        for exe in paths:
            if os.path.isfile(exe) and os.access(exe, os.X_OK):
                return name, exe
        for command in CHROMIUM_COMMANDS.get(name, ()):
            exe = shutil.which(command)
            if exe:
                return name, exe
    return None


def dedicated_browser_info():
    """Which browser a dedicated sign-in would open, for `doctor`."""
    found = _find_dedicated_browser()
    if found:
        return {"available": True, "browser": found[0], "kind": "chromium",
                "error": None}
    return {"available": False, "browser": None, "kind": None,
            "error": "no Chrome or Chromium browser found; install Google "
                     "Chrome to sign in with a dedicated window"}


def _dedicated_browser():
    found = _find_dedicated_browser()
    if found:
        return found
    raise BrowserCookieError(
        "no Chrome or Chromium browser found to open a sign-in window; "
        "install Google Chrome and try again")


def _valid_sess(jar, now=None):
    now = time.time() if now is None else now
    return any(c["name"] == "hatch_sess" and c.get("value")
               and (not c.get("expires") or c["expires"] > now) for c in jar)


def _close_browser(proc):
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass


def _cdp_ws_connect(url, timeout):
    from curl_cffi.requests import WebSocket
    ws = WebSocket()
    ws.connect(url, timeout=timeout)
    return ws


class _Cdp:
    """One DevTools-protocol connection; only cookie reads are used."""

    def __init__(self, ws):
        self.ws = ws
        self.next_id = 0

    def cookies(self, timeout):
        self.next_id += 1
        request_id = self.next_id
        self.ws.send_bytes(json.dumps(
            {"id": request_id, "method": "Storage.getCookies",
             "params": {}}).encode(), timeout=timeout)
        while True:
            data, _flags = self.ws.recv(timeout=timeout)
            message = json.loads(bytes(data).decode("utf-8", "replace"))
            if message.get("id") != request_id:
                continue   # a DevTools event, not our reply
            if "error" in message:
                raise BrowserCookieError(
                    f"DevTools cookie read failed: {message['error']}")
            return message.get("result", {}).get("cookies", [])

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass


def _jar_from_cdp(cookies):
    now = time.time()
    jar = []
    for cookie in cookies or []:
        domain = str(cookie.get("domain") or "").lower()
        if domain not in ("muse.ai", ".muse.ai"):
            continue
        expires = cookie.get("expires") or 0
        expires = int(expires) if expires and expires > 0 else 0
        if expires and expires <= now:
            continue
        jar.append({"name": cookie.get("name") or "", "domain": domain,
                    "path": cookie.get("path") or "/",
                    "secure": bool(cookie.get("secure")),
                    "expires": expires,
                    "value": cookie.get("value") or ""})
    return jar


def _devtools_ws_url(profile_dir):
    """ws:// URL from the DevToolsActivePort file Chrome writes, or None."""
    try:
        with open(os.path.join(profile_dir, "DevToolsActivePort")) as fh:
            lines = fh.read().splitlines()
        port = int(lines[0].strip())
        path = lines[1].strip() if len(lines) > 1 else ""
    except (OSError, ValueError, IndexError):
        return None
    return f"ws://127.0.0.1:{port}{path}"


def _launch_dedicated(name, exe, profile_dir, launch, headless=False):
    os.makedirs(profile_dir, mode=0o700, exist_ok=True)
    try:
        os.chmod(profile_dir, 0o700)
    except OSError:
        pass
    # A stale port file from an earlier window must not be mistaken for
    # this launch's DevTools endpoint.
    try:
        os.remove(os.path.join(profile_dir, "DevToolsActivePort"))
    except OSError:
        pass
    argv = [exe, f"--user-data-dir={profile_dir}",
            "--remote-debugging-port=0", "--no-first-run",
            "--no-default-browser-check"]
    if headless:
        argv.append("--headless=new")
    else:
        argv.append("--new-window")
    argv.append(LOGIN_URL)
    try:
        return launch(argv, stdout=subprocess.DEVNULL,
                      stderr=subprocess.DEVNULL)
    except OSError as e:
        raise BrowserCookieError(
            f"could not open {name} for sign-in: {e}") from None


def dedicated_login(profile_dir, timeout=None, poll=DEDICATED_POLL,
                    launch=subprocess.Popen, ws_connect=_cdp_ws_connect,
                    sleep=time.sleep, clock=time.monotonic):
    """Open Chrome on this account's own profile; wait for sign-in.

    Returns (jar, source) like read_cookies. Cookies are read over the
    DevTools protocol, so nothing is decrypted and no other profile is
    touched. The profile directory is kept (mode 0700) so the next sign-in
    reopens the same profile, already signed in.
    """
    if timeout is None:
        timeout = float(os.environ.get("MUSE_CLI_LOGIN_TIMEOUT")
                        or DEDICATED_TIMEOUT)
    name, exe = _dedicated_browser()
    proc = _launch_dedicated(name, exe, profile_dir, launch)
    deadline = clock() + timeout
    cdp = None
    try:
        while True:
            if cdp is None:
                url = _devtools_ws_url(profile_dir)
                if url:
                    try:
                        cdp = _Cdp(ws_connect(url, timeout=10))
                    except Exception:
                        cdp = None   # DevTools not up yet; keep polling
            if cdp is not None:
                try:
                    jar = _jar_from_cdp(cdp.cookies(timeout=max(poll, 2)))
                except BrowserCookieError:
                    raise
                except Exception:
                    cdp.close()
                    cdp = None   # window may be restarting; reconnect
                    jar = []
                if _valid_sess(jar):
                    return jar, f"dedicated {name} profile"
            if proc.poll() is not None:
                raise BrowserCookieError(
                    "the sign-in Chrome window was closed before sign-in "
                    f"finished (browser exited with code {proc.poll()}); "
                    "nothing was saved. If a window for this account is "
                    "already open, close it and try again")
            if clock() >= deadline:
                raise BrowserCookieError(
                    f"timed out after {int(timeout)}s waiting for sign-in "
                    "at muse.ai in the dedicated Chrome window; nothing "
                    "was saved. The profile is kept, so retrying reopens it")
            sleep(poll)
    finally:
        if cdp is not None:
            cdp.close()
        _close_browser(proc)


def read_dedicated_profile(profile_dir, timeout=30, poll=DEDICATED_POLL,
                           launch=subprocess.Popen,
                           ws_connect=_cdp_ws_connect, sleep=time.sleep,
                           clock=time.monotonic):
    """Re-read the login from an account's dedicated profile, no window.

    Headless Chrome on the same profile, cookies over DevTools — the
    connector's session-keeper re-export. Raises BrowserCookieError with
    the remedy when the profile has no usable sign-in yet.
    """
    if not os.path.isdir(profile_dir):
        raise BrowserCookieError(
            f"no dedicated browser profile at {profile_dir} yet; run "
            "`muse-cli accounts login <id> --browser dedicated` to create "
            "one and sign in there")
    name, exe = _dedicated_browser()
    proc = _launch_dedicated(name, exe, profile_dir, launch, headless=True)
    deadline = clock() + timeout
    cdp = None
    try:
        while True:
            if cdp is None:
                url = _devtools_ws_url(profile_dir)
                if url:
                    try:
                        cdp = _Cdp(ws_connect(url, timeout=10))
                    except Exception:
                        cdp = None
            if cdp is not None:
                try:
                    jar = _jar_from_cdp(cdp.cookies(timeout=max(poll, 2)))
                except BrowserCookieError:
                    raise
                except Exception:
                    cdp.close()
                    cdp = None
                    jar = []
                if _valid_sess(jar):
                    return jar, f"dedicated {name} profile"
                raise BrowserCookieError(
                    "the dedicated browser profile has no muse.ai sign-in "
                    "yet; run `muse-cli accounts login <id> --browser "
                    "dedicated` and sign in there first")
            if proc.poll() is not None or clock() >= deadline:
                raise BrowserCookieError(
                    "could not read the dedicated browser profile (its "
                    "Chrome window may still be open); close it and retry, "
                    "or sign in again with `muse-cli accounts login <id> "
                    "--browser dedicated`")
            sleep(poll)
    finally:
        if cdp is not None:
            cdp.close()
        _close_browser(proc)
