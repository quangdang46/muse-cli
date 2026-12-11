import argparse
import json
import os
import stat
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from muse_cli import accounts, bridge, browsers, cli
from muse_cli.gateway import AuthError


class RegistryTest(unittest.TestCase):
    def test_legacy_install_is_default_account_without_writing(self):
        with tempfile.TemporaryDirectory() as tmp:
            rows, active = accounts.list_accounts(tmp)
            self.assertEqual([r["id"] for r in rows], ["default"])
            self.assertEqual(active, "default")
            self.assertFalse(os.path.exists(os.path.join(tmp, "accounts.json")))
            paths = accounts.account_paths(tmp, rows[0])
            self.assertEqual(paths["cookies_file"], os.path.join(tmp, "cookies.txt"))

    def test_add_slugifies_dedupes_and_isolates_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            work = accounts.add_account(tmp, "Work Account!")
            again = accounts.add_account(tmp, "Work Account!")
            self.assertEqual(work["id"], "work-account")
            self.assertEqual(again["id"], "work-account-2")
            paths = accounts.account_paths(tmp, work)
            self.assertEqual(paths["cookies_file"],
                             os.path.join(tmp, "accounts", "work-account", "cookies.txt"))
            self.assertEqual(stat.S_IMODE(os.stat(paths["account_dir"]).st_mode), 0o700)
            rows, _ = accounts.list_accounts(tmp)
            self.assertEqual([r["id"] for r in rows],
                             ["default", "work-account", "work-account-2"])

    def test_remove_refuses_default_and_purges_others(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(accounts.AccountError):
                accounts.remove_account(tmp, "default", purge=True)
            work = accounts.add_account(tmp, "work")
            accounts.set_active(tmp, "work")
            accounts.remove_account(tmp, "work", purge=True)
            rows, active = accounts.list_accounts(tmp)
            self.assertEqual([r["id"] for r in rows], ["default"])
            self.assertEqual(active, "default")
            self.assertFalse(os.path.exists(accounts.account_dir(tmp, work)))

    def test_unknown_account_names_known_ones(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(accounts.AccountError, "known: default"):
                accounts.get_account(tmp, "nope")

    def test_import_connector_copies_only_muse_cookies(self):
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as src:
            os.makedirs(os.path.join(src, "accounts", "work"))
            with open(os.path.join(src, "accounts.json"), "w") as fh:
                json.dump({"version": 1, "accounts": [
                    {"id": "work", "label": "Work", "status": "signed_in"}]}, fh)
            with open(os.path.join(src, "accounts", "work", "cookies.json"), "w") as fh:
                json.dump([
                    {"name": "hatch_sess", "value": "secret", "domain": ".muse.ai",
                     "path": "/", "secure": True, "expires": 9999999999},
                    {"name": "other", "value": "nope", "domain": "auth.meta.com",
                     "path": "/", "secure": True, "expires": 9999999999},
                ], fh)
            rows = accounts.import_connector(tmp, src)
            self.assertEqual(rows, [{"id": "work", "label": "Work", "imported": True}])
            dest = os.path.join(tmp, "accounts", "work", "cookies.txt")
            self.assertEqual(stat.S_IMODE(os.stat(dest).st_mode), 0o600)
            with open(dest) as fh:
                body = fh.read()
            self.assertIn("hatch_sess\tsecret", body)
            self.assertNotIn("nope", body)
            # A second import does not clobber the login without --overwrite.
            rows = accounts.import_connector(tmp, src)
            self.assertFalse(rows[0]["imported"])


class AccountConfigTest(unittest.TestCase):
    def test_load_config_isolates_node_and_paths_per_account(self):
        with tempfile.TemporaryDirectory() as tmp:
            accounts.add_account(tmp, "work")
            with patch.object(cli, "CONFIG_DIR", tmp), \
                    patch.dict(os.environ, {}, clear=False):
                os.environ.pop("MUSE_CLI_ACCOUNT", None)
                os.environ.pop("MUSE_NODE_ID", None)
                os.environ.pop("MUSE_VM_ID", None)
                default = cli.load_config("default")
                work = cli.load_config("work")
            self.assertNotEqual(default["node_id"], work["node_id"])
            self.assertTrue(work["cookies_file"].endswith(
                os.path.join("accounts", "work", "cookies.txt")))
            self.assertTrue(work["tokens_file"].endswith(
                os.path.join("accounts", "work", "tokens.json")))
            self.assertEqual(work["account_label"], "work")

    def test_token_cache_is_per_account_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            a = os.path.join(tmp, "a", "tokens.json")
            b = os.path.join(tmp, "b", "tokens.json")
            tokens = {"vm_id": "vm-a", "access_token": "x", "hatch_token": "y"}
            cli._save_tokens("hatch_sess=a", tokens, a)
            self.assertEqual(cli._cached_tokens("hatch_sess=a", a)["vm_id"], "vm-a")
            self.assertIsNone(cli._cached_tokens("hatch_sess=a", b))
            self.assertEqual(stat.S_IMODE(os.stat(a).st_mode), 0o600)

    def test_export_into_work_leaves_default_login_alone(self):
        jar = [{"name": "hatch_sess", "value": "work-secret", "domain": ".muse.ai"}]
        with tempfile.TemporaryDirectory() as tmp:
            accounts.add_account(tmp, "work")
            default_cookies = os.path.join(tmp, "cookies.txt")
            with open(default_cookies, "w") as fh:
                fh.write("hatch_sess=default-secret")
            args = argparse.Namespace(browser="firefox", profile="work.default",
                                      account_target="work")
            with patch.object(cli, "CONFIG_DIR", tmp), \
                    patch.object(cli, "COOKIES_FILE", default_cookies), \
                    patch.object(cli.browsers, "read_cookies",
                                 return_value=(jar, "firefox (work.default)")) as read, \
                    patch.object(cli, "fetch_session_info",
                                 side_effect=lambda cookies: {
                                     "vm_id": "vm-default" if "default-secret" in cookies
                                     else "vm-work"}):
                cli.cmd_auth_export(args)
            read.assert_called_once_with("firefox", profile="work.default")
            with open(default_cookies) as fh:
                self.assertEqual(fh.read(), "hatch_sess=default-secret")
            with open(os.path.join(tmp, "accounts", "work", "cookies.txt")) as fh:
                self.assertIn("hatch_sess\twork-secret", fh.read())
            rows, _ = accounts.list_accounts(tmp)
            work = next(r for r in rows if r["id"] == "work")
            self.assertEqual((work["status"], work["vm_id"]), ("signed_in", "vm-work"))

    def test_dedicated_export_uses_the_accounts_own_browser_profile(self):
        jar = [{"name": "hatch_sess", "value": "trading-secret", "domain": ".muse.ai"}]
        with tempfile.TemporaryDirectory() as tmp:
            accounts.add_account(tmp, "trading")
            args = argparse.Namespace(browser="dedicated", profile=None,
                                      account_target="trading")
            with patch.object(cli, "CONFIG_DIR", tmp), \
                    patch.object(cli.browsers, "dedicated_login",
                                 return_value=(jar, "dedicated chrome profile")) as login, \
                    patch.object(cli, "fetch_session_info",
                                 return_value={"vm_id": "vm-trading"}):
                cli.cmd_auth_export(args)
            login.assert_called_once_with(
                os.path.join(tmp, "accounts", "trading", "browser-profile"))
            with open(os.path.join(tmp, "accounts", "trading", "cookies.txt")) as fh:
                self.assertIn("hatch_sess\ttrading-secret", fh.read())

    def test_dedicated_timeout_leaves_cookies_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            accounts.add_account(tmp, "trading")
            cookies = os.path.join(tmp, "accounts", "trading", "cookies.txt")
            with open(cookies, "w") as fh:
                fh.write("hatch_sess=old")
            args = argparse.Namespace(browser="dedicated", profile=None,
                                      account_target="trading")
            with patch.object(cli, "CONFIG_DIR", tmp), \
                    patch.object(cli.browsers, "dedicated_login",
                                 side_effect=cli.browsers.BrowserCookieError("timed out")):
                with self.assertRaises(SystemExit):
                    cli.cmd_auth_export(args)
            with open(cookies) as fh:
                self.assertEqual(fh.read(), "hatch_sess=old")

    def test_export_of_duplicate_login_rolls_back(self):
        jar = [{"name": "hatch_sess", "value": "same-secret", "domain": ".muse.ai"}]
        with tempfile.TemporaryDirectory() as tmp:
            accounts.add_account(tmp, "work")
            accounts.touch(tmp, "default", status="signed_in", vm_id="vm-same")
            work_cookies = os.path.join(tmp, "accounts", "work", "cookies.txt")
            with open(work_cookies, "w") as fh:
                fh.write("hatch_sess=old-work")
            args = argparse.Namespace(browser="firefox", profile=None,
                                      account_target="work")
            with patch.object(cli, "CONFIG_DIR", tmp), \
                    patch.object(cli.browsers, "read_cookies",
                                 return_value=(jar, "firefox (x)")), \
                    patch.object(cli, "fetch_session_info",
                                 return_value={"vm_id": "vm-same"}):
                with self.assertRaises(SystemExit):
                    cli.cmd_auth_export(args)
            with open(work_cookies) as fh:
                self.assertEqual(fh.read(), "hatch_sess=old-work")


class BrowserProfileTest(unittest.TestCase):
    def firefox(self, root, profile, value):
        import sqlite3
        path = os.path.join(root, profile, "cookies.sqlite")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        db = sqlite3.connect(path)
        db.execute("CREATE TABLE moz_cookies (originAttributes TEXT NOT NULL DEFAULT '', "
                   "name TEXT, value TEXT, host TEXT, path TEXT, expiry INTEGER, isSecure INTEGER)")
        db.execute("INSERT INTO moz_cookies VALUES ('', 'hatch_sess', ?, '.muse.ai', '/', 9999999999, 1)",
                   (value,))
        db.commit()
        db.close()

    def test_profile_selects_second_account_and_profiles_list(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.firefox(tmp, "personal.default", "PERSONAL")
            self.firefox(tmp, "work.default", "WORK")
            with patch.object(browsers, "firefox_roots", return_value=[tmp]), \
                    patch.object(browsers, "supported", return_value=False):
                jar, source = browsers.read_cookies("firefox", profile="work.default")
                self.assertEqual(jar[0]["value"], "WORK")
                self.assertIn("work.default", source)
                rows = browsers.login_profiles()
            self.assertEqual([(r["browser"], r["profile"]) for r in rows],
                             [("firefox", "personal.default"),
                              ("firefox", "work.default")])


class FakeGW:
    def __init__(self, vm_id, delay=0):
        self.vm_id = vm_id
        self.delay = delay

    def call_json(self, method, path_params=None, body=None, query=None, timeout=30):
        if self.delay:
            time.sleep(self.delay)
        if method == "identity":
            return {"name": self.vm_id}
        if method == "sessions.list":
            return {"sessions": []}
        if method == "chat.unread_count":
            return {"unread_count": 0}
        if method == "egress.approvals":
            return {"pending_approvals": []}
        if method == "chat.history":
            return {"chat_events": []}
        return {}

    def close(self):
        pass


def make_backend(account_id, gw=None, fail=None):
    def connect(cfg):
        if fail:
            raise fail
        return gw
    backend = bridge.Backend(lambda name, data: None, connect=connect,
                             cfg={"node_id": "n", "cookies_file": "x",
                                  "account_id": account_id,
                                  "account_label": account_id.title()},
                             account_id=account_id,
                             account_label=account_id.title())
    backend.load_state = lambda: {"session_id": None, "title": "main chat"}
    backend.save_state = lambda st: None
    return backend


class TuiAccountValidationTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(cli.set_selected_account, None)
        self.addCleanup(os.environ.pop, "MUSE_CLI_ACCOUNT", None)
        cli.set_selected_account(None)
        os.environ.pop("MUSE_CLI_ACCOUNT", None)
        os.environ.pop("MUSE_CLI_DEMO", None)

    def _tui_args(self, demo=False):
        return argparse.Namespace(demo=demo, bun=None, ask=True)

    def test_unknown_account_flag_fails_before_launch(self):
        accounts.add_account(self.tmp.name, "work")
        cli.set_selected_account("wrok")  # typo
        with patch.object(cli, "CONFIG_DIR", self.tmp.name), \
                patch("muse_cli.tui.launch") as launch:
            with self.assertRaisesRegex(accounts.AccountError,
                                        "unknown account 'wrok'.*known: default, work"):
                cli.cmd_tui(self._tui_args())
            launch.assert_not_called()

    def test_unknown_account_env_fails_before_launch(self):
        os.environ["MUSE_CLI_ACCOUNT"] = "nope"
        with patch.object(cli, "CONFIG_DIR", self.tmp.name), \
                patch("muse_cli.tui.launch") as launch:
            with self.assertRaisesRegex(accounts.AccountError, "unknown account 'nope'"):
                cli.cmd_tui(self._tui_args())
            launch.assert_not_called()

    def test_known_account_launches_and_main_exits_2_on_typo(self):
        accounts.add_account(self.tmp.name, "work")
        cli.set_selected_account("work")
        with patch.object(cli, "CONFIG_DIR", self.tmp.name), \
                patch("muse_cli.tui.launch", return_value=0) as launch:
            cli.cmd_tui(self._tui_args())
            launch.assert_called_once()
        with patch.object(cli, "CONFIG_DIR", self.tmp.name), \
                patch.object(cli, "start_update_check", return_value=None), \
                patch("muse_cli.tui.launch") as launch:
            with self.assertRaises(SystemExit) as ctx:
                cli.main(["--account", "wrok", "tui"])
            self.assertEqual(ctx.exception.code, 2)
            launch.assert_not_called()

    def test_demo_account_must_be_a_demo_account(self):
        cli.set_selected_account("default")
        with patch("muse_cli.tui.launch") as launch:
            with self.assertRaisesRegex(accounts.AccountError,
                                        "unknown demo account 'default'.*personal, work, research"):
                cli.cmd_tui(self._tui_args(demo=True))
            launch.assert_not_called()
        cli.set_selected_account("research")
        with patch("muse_cli.tui.launch", return_value=0) as launch:
            cli.cmd_tui(self._tui_args(demo=True))
            launch.assert_called_once()


class SupervisorTest(unittest.TestCase):
    def test_events_are_tagged_and_accounts_route_separately(self):
        events = []
        sup = bridge.Supervisor(lambda n, d: events.append((n, d)), backends=[
            make_backend("personal", FakeGW("vm-personal")),
            make_backend("work", FakeGW("vm-work")),
        ], active_id="personal")
        try:
            res = sup.dispatch("connect", {"account_id": "work"})
            self.assertEqual(res["vm_id"], "vm-work")
            self.assertEqual([a["id"] for a in res["accounts"]], ["personal", "work"])
            self.assertEqual(sup.dispatch("status", {"account_id": "personal"})["vm_id"],
                             "vm-personal")
            tagged = [d for _n, d in events if isinstance(d, dict) and "account_id" in d]
            self.assertTrue(tagged)
            self.assertTrue(all(d["account_id"] in ("personal", "work") for d in tagged))
        finally:
            sup.close()

    def test_one_auth_failure_does_not_hide_other_accounts(self):
        sup = bridge.Supervisor(lambda n, d: None, backends=[
            make_backend("personal", FakeGW("vm-personal")),
            make_backend("work", fail=AuthError("login expired")),
        ], active_id="personal")
        try:
            res = sup.dispatch("connect", {"account_id": "work"})
            self.assertEqual(res["auth_error"], "login expired")
            self.assertEqual(len(res["accounts"]), 2)
            self.assertEqual(sup.dispatch("connect", {"account_id": "personal"})["vm_id"],
                             "vm-personal")
        finally:
            sup.close()

    def test_slow_account_does_not_block_another(self):
        sup = bridge.Supervisor(lambda n, d: None, backends=[
            make_backend("personal", FakeGW("vm-personal", delay=0.4)),
            make_backend("work", FakeGW("vm-work", delay=0.4)),
        ], active_id="personal")
        try:
            start = time.monotonic()
            threads = [threading.Thread(
                target=lambda aid=aid: sup.dispatch("sessions", {"account_id": aid}))
                for aid in ("personal", "work")]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
            self.assertLess(time.monotonic() - start, 0.75)
        finally:
            sup.close()

    def test_audio_is_a_global_singleton(self):
        sup = bridge.Supervisor(lambda n, d: None, backends=[
            make_backend("personal", FakeGW("vm-personal")),
            make_backend("work", FakeGW("vm-work")),
        ], active_id="personal")
        try:
            sup.audio_owner = "personal"
            with self.assertRaisesRegex(bridge.BadRequest, "audio is busy"):
                sup.dispatch("dictation_start",
                             {"account_id": "work", "recording_id": "r1"})
        finally:
            sup.close()

    def test_demo_has_three_accounts_and_work_approval(self):
        with patch.dict(os.environ, {"MUSE_CLI_DEMO_SPEED": "20"}):
            sup = bridge.make_backend(True, lambda n, d: None)
        try:
            rows = sup.dispatch("accounts", {})["accounts"]
            self.assertEqual([r["id"] for r in rows], ["personal", "work", "research"])
            res = sup.dispatch("connect", {"account_id": "work"})
            self.assertEqual(res["vm_id"], "demo-vm-work")
            self.assertEqual(res["identity"]["name"], "Muse Work")
            pending = sup.dispatch("approvals", {"account_id": "work"})["pending"]
            self.assertEqual(len(pending), 1)
            self.assertEqual(sup.dispatch("approvals", {"account_id": "personal"})["pending"], [])
            self.assertEqual(
                sup.dispatch("login_profiles", {"account_id": "work"}),
                {"profiles": []})
            usage = {aid: sup.dispatch("account_usage", {"account_id": aid})
                     for aid in ("personal", "work", "research")}
            self.assertEqual(usage["personal"]["usage"]["percent_used"], 28)
            self.assertIsNone(usage["work"]["usage"]["percent_used"])
            self.assertEqual(usage["work"]["usage"]["state"], "UNLIMITED")
            self.assertEqual(usage["research"]["usage"]["percent_used"], 86)
            self.assertTrue(all(u["error"] is None for u in usage.values()))
            rows = {r["id"]: r for r in sup.dispatch("accounts", {})["accounts"]}
            self.assertEqual(rows["research"]["usage_percent"], 86)
            self.assertIsNone(rows["work"]["usage_percent"])
        finally:
            sup.close()

    def test_demo_send_to_never_opened_account_connects_and_sends(self):
        # Regression: send to an account that was never connect/open'ed (still
        # connecting in the background) used to fail with "no chat is open".
        with patch.dict(os.environ, {"MUSE_CLI_DEMO_SPEED": "20"}):
            sup = bridge.make_backend(True, lambda n, d: None)
        try:
            sup.dispatch("connect", {})
            res = sup.dispatch("send", {"account_id": "research", "text": "hi"})
            self.assertTrue(res["sent"])
            self.assertIn("baseline", res)
        finally:
            sup.close()


if __name__ == "__main__":
    unittest.main()
