import io
import json
import os
import unittest
from unittest import mock

from muse_cli import bridge, mcp


def rpc(server, method, params=None, rid=1):
    return server.handle({"jsonrpc": "2.0", "id": rid, "method": method,
                          "params": params or {}})


def call(server, name, arguments=None, rid=2):
    reply = rpc(server, "tools/call",
                {"name": name, "arguments": arguments or {}}, rid)
    assert "result" in reply, reply
    return reply["result"]


class DemoMcpTest(unittest.TestCase):
    """The full stack over demo accounts: no network, no login."""

    def setUp(self):
        env = mock.patch.dict(os.environ, {"MUSE_CLI_DEMO_SPEED": "100"})
        env.start()
        self.addCleanup(env.stop)
        self.sup = bridge.make_backend(True, lambda name, data: None)
        self.addCleanup(self.sup.close)
        self.server = mcp.McpServer(self.sup, poll_seconds=0.05)

    def test_initialize_and_tools_list(self):
        reply = rpc(self.server, "initialize",
                    {"protocolVersion": "2025-06-18",
                     "capabilities": {},
                     "clientInfo": {"name": "test", "version": "1"}})
        result = reply["result"]
        self.assertEqual(result["protocolVersion"], "2025-06-18")
        self.assertEqual(result["serverInfo"]["name"], "muse-cli")
        self.assertIn("tools", result["capabilities"])
        # Unknown version: answer with our newest, client decides.
        reply = rpc(self.server, "initialize",
                    {"protocolVersion": "1999-01-01"})
        self.assertEqual(reply["result"]["protocolVersion"],
                         mcp.PROTOCOL_VERSIONS[0])
        self.assertIsNone(self.server.handle(
            {"jsonrpc": "2.0", "method": "notifications/initialized"}))
        self.assertEqual(rpc(self.server, "ping")["result"], {})

        tools = rpc(self.server, "tools/list")["result"]["tools"]
        names = [t["name"] for t in tools]
        self.assertEqual(names, [
            "muse_status", "muse_accounts", "muse_sync_chrome",
            "muse_chats", "muse_history", "muse_send", "muse_wait_reply",
            "muse_new_chat", "muse_approvals", "muse_approval_decide",
            "muse_usage"])
        for tool in tools:
            self.assertEqual(tool["inputSchema"]["type"], "object")
            self.assertFalse(tool["inputSchema"]["additionalProperties"])
            self.assertTrue(tool["description"])

    def test_status_accounts_and_label_resolution(self):
        result = call(self.server, "muse_status")
        self.assertFalse(result["isError"])
        structured = result["structuredContent"]
        self.assertEqual(structured["totals"]["accounts"], 3)
        self.assertIn("Personal", result["content"][0]["text"])

        # Label, case-insensitive, resolves like the id does.
        chats = call(self.server, "muse_chats", {"account": "work"})
        self.assertFalse(chats["isError"])
        titles = [c["title"] for c in chats["structuredContent"]["chats"]]
        self.assertIn("Main chat", titles)

        history = call(self.server, "muse_history",
                       {"account": "Personal", "limit": 5})
        messages = history["structuredContent"]["messages"]
        self.assertTrue(messages)
        self.assertIn("seq", messages[-1])

    def test_unknown_account_is_tool_error(self):
        result = call(self.server, "muse_chats", {"account": "nope"})
        self.assertTrue(result["isError"])
        self.assertIn("unknown account 'nope'",
                      result["content"][0]["text"])
        self.assertIn("personal", result["content"][0]["text"])

    def test_send_waits_for_reply(self):
        result = call(self.server, "muse_send", {
            "account": "Personal", "text": "hello there",
            "wait_reply_seconds": 30})
        self.assertFalse(result["isError"], result)
        structured = result["structuredContent"]
        self.assertTrue(structured["sent"])
        self.assertFalse(structured["timed_out"])
        self.assertEqual(structured["reply"]["role"], "assistant")
        self.assertTrue(structured["reply"]["text"])
        self.assertIn("replied", result["content"][0]["text"])

    def test_send_without_wait_then_wait_reply(self):
        sent = call(self.server, "muse_send", {
            "account": "research", "text": "plan my week"})
        structured = sent["structuredContent"]
        self.assertTrue(structured["sent"])
        waited = call(self.server, "muse_wait_reply", {
            "account": "Research", "timeout_seconds": 30,
            "after_seq": structured["after_seq"]})
        self.assertFalse(waited["structuredContent"]["timed_out"])
        self.assertTrue(waited["structuredContent"]["reply"]["text"])

    def test_new_chat_then_send_there(self):
        created = call(self.server, "muse_new_chat", {
            "account": "personal", "title": "MCP scratch"})
        chat = created["structuredContent"]["chat"]
        self.assertTrue(chat["session_id"])
        sent = call(self.server, "muse_send", {
            "account": "personal", "chat": chat["session_id"],
            "text": "hi from MCP", "wait_reply_seconds": 30})
        self.assertFalse(sent["structuredContent"]["timed_out"])

    def test_approvals_and_decide(self):
        result = call(self.server, "muse_approvals")
        pending = result["structuredContent"]["pending"]
        self.assertEqual(len(pending), 1)
        self.assertEqual(pending[0]["account_id"], "work")
        decided = call(self.server, "muse_approval_decide", {
            "account": "Work", "approval_id": pending[0]["id"],
            "decision": "deny"})
        self.assertFalse(decided["isError"], decided)
        self.assertEqual(decided["structuredContent"]["option"]["kind"],
                         "deny")
        again = call(self.server, "muse_approvals", {"account": "work"})
        self.assertEqual(again["structuredContent"]["pending"], [])

    def test_usage_all_accounts(self):
        result = call(self.server, "muse_usage")
        rows = result["structuredContent"]["usage"]
        self.assertEqual(len(rows), 3)
        by_id = {r["account_id"]: r for r in rows}
        self.assertEqual(by_id["personal"]["usage"]["percent_used"], 28)
        self.assertIsNone(by_id["work"]["usage"]["percent_used"])

    def test_sync_chrome_refuses_demo(self):
        result = call(self.server, "muse_sync_chrome", {"dry_run": True})
        self.assertTrue(result["isError"])
        self.assertIn("demo", result["content"][0]["text"])

    def test_no_secret_keys_anywhere(self):
        for name, args in (("muse_status", {}), ("muse_accounts", {}),
                           ("muse_usage", {}), ("muse_approvals", {})):
            blob = json.dumps(call(self.server, name, args))
            for secret in ("hatch_sess", "cookies_file", "access_token"):
                self.assertNotIn(secret, blob)


class ProtocolTest(unittest.TestCase):
    def setUp(self):
        self.server = mcp.McpServer(mock.Mock())

    def test_bad_requests(self):
        self.assertEqual(self.server.handle({"nope": 1})["error"]["code"],
                         -32600)
        self.assertEqual(rpc(self.server, "bogus/method")["error"]["code"],
                         -32601)
        reply = rpc(self.server, "tools/call", {"name": "bogus"})
        self.assertEqual(reply["error"]["code"], -32602)

    def test_stdio_round_trip(self):
        env = mock.patch.dict(os.environ, {"MUSE_CLI_DEMO_SPEED": "100"})
        env.start()
        self.addCleanup(env.stop)
        sup = bridge.make_backend(True, lambda name, data: None)
        self.addCleanup(sup.close)
        lines = "\n".join(json.dumps(m) for m in [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize",
             "params": {"protocolVersion": "2025-03-26"}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
             "params": {"name": "muse_accounts", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 3, "method": "ping"},
        ]) + "\nnot json\n"
        out = io.StringIO()
        mcp.serve(mcp.McpServer(sup, poll_seconds=0.05),
                  io.StringIO(lines), out)
        replies = [json.loads(line) for line in out.getvalue().splitlines()]
        by_id = {r.get("id"): r for r in replies}
        self.assertEqual(by_id[1]["result"]["protocolVersion"],
                         "2025-03-26")
        self.assertFalse(by_id[2]["result"]["isError"])
        self.assertEqual(by_id[3]["result"], {})
        self.assertEqual(by_id[None]["error"]["code"], -32700)


if __name__ == "__main__":
    unittest.main()
