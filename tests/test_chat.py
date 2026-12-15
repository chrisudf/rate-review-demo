import contextlib
import io
import json
import tempfile
import threading
import unittest
import urllib.error
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

from rates.chat import ChatError, hooks, kind, main, payload, send, text

MOVE = {"on": "2026-12-22", "since": "2026-12-15", "OO_PI": -0.25, "OO_IO": -0.25, "INV_PI": -0.25, "INV_IO": -0.25}
SLACK = "https://hooks.slack.com/services/T000/B000/secret"
WECOM = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=secret"
DISCORD = "https://discord.com/api/webhooks/1/secret"
OTHER = "https://chat.example.com/hooks/secret"


def run(*args, env=None):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = main([str(a) for a in args], env or {})
    return code, out.getvalue(), err.getvalue()


class TextTest(unittest.TestCase):
    def test_a_line_a_lender(self):
        found = [("ANZ", {"on": "2026-12-22", "since": "2026-12-15", "INV_PI": 0.1, "INV_IO": 0.1}), ("Westpac", MOVE), ("Zed", {"on": "2026-12-22", "OO_PI": -0.1})]
        post = text(found, "https://example.com/rate-review/")
        self.assertEqual(
            post.split("\n")[:4],
            [
                "Variable rates moved: ANZ, Westpac, Zed (refresh of 2026-12-22)",
                "ANZ: Investment P&I +0.10, Investment IO +0.10 (2026-12-15 to 2026-12-22)",
                "Westpac: −0.25 on all four kinds of loan (2026-12-15 to 2026-12-22)",
                "Zed: Owner occ. P&I −0.10 (by 2026-12-22)",
            ],
        )
        self.assertIn("not the new rate itself. https://example.com/rate-review/", post)
        self.assertNotIn("Shared reference rates", post)

    def test_shared_entries_of_these_lenders_are_named(self):
        shared = [{"brand": "Westpac", "kinds": [{"kind": "OO_PI"}]}, {"brand": "ANZ", "kinds": [{"kind": "OO_PI"}]}, "x"]
        self.assertIn("Shared reference rates to check: Westpac.", text([("Westpac", MOVE)], shared=shared))

    def test_a_long_list_is_cut_to_fit_and_the_rest_counted(self):
        found = [(f"Lender number {n:02d} of Australia", MOVE) for n in range(60)]
        post = text(found, "https://example.com/rate-review/")
        self.assertLessEqual(len(post.encode("utf-8")), 1800)
        listed = sum(1 for line in post.split("\n") if line.startswith("Lender number"))
        self.assertGreater(listed, 10)
        self.assertIn(f"and {60 - listed} more lenders: see the page", post)
        self.assertIn("https://example.com/rate-review/", post)  # the end is kept
        self.assertIn("and 1 more lender: see the page", text(found[:2], limit=360))

    def test_a_lender_name_cannot_ping_anyone(self):
        post = text([("Bank @everyone <!channel>", MOVE)])
        self.assertNotIn("@", post)
        self.assertNotIn("<", post)


class HooksTest(unittest.TestCase):
    def test_only_https_addresses_are_used(self):
        env = {"CHAT_WEBHOOKS": f"{SLACK}, {WECOM}\nhttp://chat.example.com/hook not-an-address {SLACK}"}
        self.assertEqual(hooks(env), [SLACK, WECOM])
        self.assertEqual(hooks({}), [])
        self.assertEqual(hooks({"CHAT_WEBHOOKS": ""}), [])

    def test_each_service_gets_its_own_shape(self):
        self.assertEqual([kind(u) for u in (SLACK, WECOM, DISCORD, OTHER)], ["slack", "wecom", "discord", "text"])
        post = "Owner occ. P&I −0.25\n"
        self.assertEqual(payload(SLACK, post), {"text": "Owner occ. P&amp;I −0.25\n"})
        self.assertEqual(payload(WECOM, post), {"msgtype": "text", "text": {"content": post}})
        self.assertEqual(payload(DISCORD, post), {"content": post, "allowed_mentions": {"parse": []}})
        self.assertEqual(payload(OTHER, post), {"text": post})


class Hook(BaseHTTPRequestHandler):
    got = []
    answer = (200, b"ok")

    def do_POST(self):
        Hook.got.append((self.path, self.headers["Content-Type"], json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
        self.send_response(Hook.answer[0])
        self.end_headers()
        self.wfile.write(Hook.answer[1])

    def log_message(self, *args):
        pass


class SendTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), Hook)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}/hook/secret"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        Hook.got, Hook.answer = [], (200, b"ok")

    def test_posts_json_over_the_wire(self):
        send(self.url, {"text": "Westpac: −0.25"})
        self.assertEqual(Hook.got, [("/hook/secret", "application/json", {"text": "Westpac: −0.25"})])

    def test_a_refusal_is_an_error_that_does_not_carry_the_address(self):
        Hook.answer = (404, b"no_service")
        with self.assertRaises(ChatError) as caught:
            send(self.url, {"text": "x"})
        self.assertEqual(str(caught.exception), "127.0.0.1: HTTP 404")
        self.assertNotIn("secret", str(caught.exception))

    def test_wecom_says_how_it_went_inside_a_200(self):
        answers = iter([b'{"errcode":0,"errmsg":"ok"}', b'{"errcode":93000,"errmsg":"invalid webhook url"}', b"<html>"])
        reply = lambda *a, **k: contextlib.closing(io.BytesIO(next(answers)))
        with mock.patch("rates.chat.urllib.request.urlopen", side_effect=reply):
            send(WECOM, {})
            for expected in ("qyapi.weixin.qq.com: errcode 93000", "qyapi.weixin.qq.com: errcode None"):
                with self.assertRaises(ChatError) as caught:
                    send(WECOM, {})
                self.assertEqual(str(caught.exception), expected)

    def test_a_server_that_cannot_be_reached(self):
        with mock.patch("rates.chat.urllib.request.urlopen", side_effect=urllib.error.URLError("timed out")):
            with self.assertRaises(ChatError) as caught:
                send(SLACK, {})
        self.assertEqual(str(caught.exception), "hooks.slack.com: URLError")


class MainTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.old, self.new = Path(self.folder.name) / "old.json", Path(self.folder.name) / "new.json"
        self.old.write_text(json.dumps({"moves": {}}), encoding="utf-8")
        self.new.write_text(json.dumps({"moves": {"Westpac": [MOVE]}}), encoding="utf-8")

    def test_posts_to_every_channel_and_goes_on_past_a_failure(self):
        calls = []

        def fake(url, body):
            calls.append((url, body))
            if url == WECOM:
                raise ChatError("qyapi.weixin.qq.com: errcode 93000")

        with mock.patch("rates.chat.send", side_effect=fake):
            code, out, err = run(self.new, "--previous", self.old, "--site", "https://example.com/", env={"CHAT_WEBHOOKS": f"{SLACK} {WECOM} {DISCORD}"})
        self.assertEqual((code, out), (1, ""))
        self.assertEqual([url for url, _ in calls], [SLACK, WECOM, DISCORD])
        self.assertIn("Westpac: −0.25 on all four kinds of loan", calls[0][1]["text"])
        self.assertIn("could not post: qyapi.weixin.qq.com: errcode 93000", err)
        self.assertEqual(err.count("posted to a"), 2)
        self.assertNotIn("secret", err)

    def test_posts_nothing_without_news_or_without_webhooks(self):
        with mock.patch("rates.chat.send") as sent:
            self.assertIn("nothing posted", run(self.new, "--previous", self.new, env={"CHAT_WEBHOOKS": SLACK})[2])
            code, _, err = run(self.new, "--previous", self.old)
            self.assertEqual(code, 0)
            self.assertIn("chat is not set up", err)
            self.assertIn("chat is not set up", run(self.new, "--previous", self.old, env={"CHAT_WEBHOOKS": "http://insecure.example.com/hook"})[2])
            self.assertEqual(run(Path(self.folder.name) / "none.json")[0], 1)
        sent.assert_not_called()

    def test_dry_run_prints_the_post_and_sends_nothing(self):
        with mock.patch("rates.chat.send") as sent:
            code, out, err = run(self.new, "--previous", self.old, "--dry-run", env={"CHAT_WEBHOOKS": f"{SLACK} {OTHER}"})
        self.assertEqual(code, 0)
        self.assertTrue(out.startswith("Variable rates moved: Westpac (refresh of 2026-12-22)\n"))
        self.assertIn("would post to 2 channels: slack, text", err)
        self.assertNotIn("secret", err)
        sent.assert_not_called()


if __name__ == "__main__":
    unittest.main()
