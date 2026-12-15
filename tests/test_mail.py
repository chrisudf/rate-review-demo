import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rates.mail import FOOTER, compose, footer, links, main, send, settings, to_html

MOVE = {"on": "2026-12-22", "since": "2026-12-15", "OO_PI": -0.25, "OO_IO": -0.25, "INV_PI": -0.25, "INV_IO": -0.25}
ENV = {
    "SMTP_HOST": "smtp.example.com",
    "SMTP_USERNAME": "sender@example.com",
    "SMTP_PASSWORD": "app password",
    "NOTIFY_TO": "a@example.com, b@example.com;a@example.com\nnot-an-address",
}


def run(*args, env=ENV):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = main([str(a) for a in args], env)
    return code, out.getvalue(), err.getvalue()


class SettingsTest(unittest.TestCase):
    def test_reads_the_environment(self):
        cfg = settings(ENV)
        self.assertEqual((cfg["host"], cfg["port"], cfg["sender"]), ("smtp.example.com", 587, "sender@example.com"))
        self.assertEqual(cfg["to"], ["a@example.com", "b@example.com"])
        self.assertEqual(settings({**ENV, "SMTP_PORT": "465", "NOTIFY_FROM": "news@example.com"})["port"], 465)
        self.assertEqual(settings({**ENV, "NOTIFY_FROM": "news@example.com"})["sender"], "news@example.com")
        self.assertEqual(settings({**ENV, "SMTP_PORT": "smtp"})["port"], 587)

    def test_is_off_until_it_is_set_up(self):
        self.assertIsNone(settings({}))
        # Secrets that are not set reach the workflow as empty text.
        self.assertIsNone(settings({**ENV, "SMTP_HOST": ""}))
        self.assertIsNone(settings({**ENV, "NOTIFY_TO": " "}))
        self.assertIsNone(settings({**ENV, "NOTIFY_TO": "nobody"}))
        self.assertIsNone(settings({**ENV, "SMTP_USERNAME": "apikey"}))  # no sender address
        self.assertIsNotNone(settings({**ENV, "SMTP_USERNAME": "apikey", "NOTIFY_FROM": "news@example.com"}))


class ListTest(unittest.TestCase):
    LINKS = {"subscribe": "https://groups.example.com/g/rate-review", "unsubscribe": "https://groups.example.com/g/rate-review/leave"}

    def test_a_mailing_list_is_enough_and_goes_first(self):
        cfg = settings({**ENV, "NOTIFY_LIST": "rate-review@groups.example.com"})
        self.assertEqual(cfg["list"], "rate-review@groups.example.com")
        self.assertEqual(cfg["to"], ["rate-review@groups.example.com", "a@example.com", "b@example.com"])
        only = settings({**ENV, "NOTIFY_TO": "", "NOTIFY_LIST": "rate-review@groups.example.com"})
        self.assertEqual(only["to"], ["rate-review@groups.example.com"])
        # Not one address: ignored, and with nobody else to tell the feature is off.
        self.assertEqual(settings({**ENV, "NOTIFY_LIST": "a@example.com, b@example.com"})["list"], "")
        self.assertIsNone(settings({**ENV, "NOTIFY_TO": "", "NOTIFY_LIST": "the list"}))
        self.assertEqual(settings(ENV)["list"], "")

    def test_only_safe_links_are_used(self):
        value = {
            "about": "x",
            "subscribe": "https://groups.example.com/g/rate-review",
            "unsubscribe": "mailto:leave@example.com?subject=unsubscribe",
            "chat": "http://chat.example.com/invite",
            "issues": "javascript:alert(1)",
        }
        self.assertEqual(links(value), {"subscribe": value["subscribe"], "unsubscribe": value["unsubscribe"]})
        self.assertEqual(links({"subscribe": "mailto:join@example.com", "unsubscribe": "https://x.example.com/a b", "chat": 5}), {})
        self.assertEqual(links({"subscribe": "", "unsubscribe": ""}), {})
        self.assertEqual(links(None), {})

    def test_the_last_paragraph_says_how_to_leave_and_join(self):
        self.assertEqual(footer({}), FOOTER)
        self.assertEqual(
            footer(self.LINKS),
            "You are getting this because you joined the Rate Review list. To leave it: https://groups.example.com/g/rate-review/leave"
            " Passed on to you? Join here: https://groups.example.com/g/rate-review",
        )
        self.assertIn("To leave it, email leave@example.com.", footer({"unsubscribe": "mailto:leave@example.com?subject=unsubscribe"}))
        self.assertEqual(footer({"subscribe": self.LINKS["subscribe"]}), FOOTER + " Passed on to you? Join here: https://groups.example.com/g/rate-review")

    def test_the_email_is_addressed_to_the_list_and_carries_the_list_headers(self):
        mail = compose([("Westpac", MOVE)], None, None, None, "sender@example.com", "rate-review@groups.example.com", self.LINKS)
        self.assertIn("rate-review@groups.example.com", mail["To"])
        self.assertNotIn("sender@example.com", mail["To"])
        self.assertEqual(mail["List-Unsubscribe"], "<https://groups.example.com/g/rate-review/leave>")
        self.assertEqual(mail["List-Subscribe"], "<https://groups.example.com/g/rate-review>")
        page = mail.get_body(("html",)).get_content()
        self.assertIn('<a href="https://groups.example.com/g/rate-review/leave">', page)
        # Without links: no list headers, and the reader is asked to reply.
        plain = compose([("Westpac", MOVE)], None, None, None, "sender@example.com")
        self.assertIsNone(plain["List-Unsubscribe"])
        self.assertIn(FOOTER, plain.get_body(("plain",)).get_content())


class HtmlTest(unittest.TestCase):
    def test_paragraphs_headings_tables_and_links(self):
        text = "Look: https://example.com/a?b=1.\n\n### Shared <rates>\n\n| Lender | Change |\n|---|--:|\n| A & B | −0.25 |\n"
        page = to_html(text)
        self.assertIn('<p>Look: <a href="https://example.com/a?b=1">https://example.com/a?b=1</a>.</p>', page)
        self.assertIn("<h3>Shared &lt;rates&gt;</h3>", page)
        self.assertIn("text-align:left\">Lender</th>", page)
        self.assertIn("text-align:right\">−0.25</td>", page)
        self.assertIn(">A &amp; B</td>", page)
        self.assertNotIn("---", page)


class ComposeTest(unittest.TestCase):
    def test_the_email_has_a_text_and_an_html_copy_and_names_no_reader(self):
        mail = compose([("Westpac", MOVE)], None, "https://example.com/", None, "sender@example.com")
        self.assertEqual(mail["Subject"], "Variable rates moved: Westpac (refresh of 2026-12-22)")
        self.assertIn("sender@example.com", mail["From"])
        self.assertIn("sender@example.com", mail["To"])
        self.assertIsNone(mail["Bcc"])
        text = mail.get_body(("plain",)).get_content()
        page = mail.get_body(("html",)).get_content()
        self.assertIn("| Westpac | −0.25 |", text)
        self.assertIn(FOOTER, text)
        self.assertNotIn("Close it once", text)  # that line is for the issue
        self.assertIn("<td", page)
        self.assertIn('<a href="https://example.com/">', page)


class SendTest(unittest.TestCase):
    def setUp(self):
        self.mail = compose([("Westpac", MOVE)], None, None, None, "sender@example.com")

    def test_starttls_then_sign_in_then_blind_copies(self):
        with mock.patch("rates.mail.smtplib.SMTP") as smtp, mock.patch("rates.mail.smtplib.SMTP_SSL") as smtp_ssl:
            send(self.mail, settings(ENV))
        server = smtp.return_value
        self.assertEqual(smtp.call_args.args, ("smtp.example.com", 587))
        self.assertEqual([call[0] for call in server.method_calls], ["starttls", "login", "send_message"])
        server.login.assert_called_once_with("sender@example.com", "app password")
        self.assertEqual(server.send_message.call_args.kwargs, {"from_addr": "sender@example.com", "to_addrs": ["a@example.com", "b@example.com"]})
        smtp_ssl.assert_not_called()

    def test_port_465_is_tls_from_the_start(self):
        with mock.patch("rates.mail.smtplib.SMTP") as smtp, mock.patch("rates.mail.smtplib.SMTP_SSL") as smtp_ssl:
            send(self.mail, settings({**ENV, "SMTP_PORT": "465"}))
        server = smtp_ssl.return_value
        self.assertEqual([call[0] for call in server.method_calls], ["login", "send_message"])
        smtp.assert_not_called()

    def test_no_sign_in_without_a_username_and_no_send_without_tls(self):
        with mock.patch("rates.mail.smtplib.SMTP") as smtp:
            send(self.mail, settings({"SMTP_HOST": "relay.example.com", "NOTIFY_FROM": "news@example.com", "NOTIFY_TO": "a@example.com"}))
        self.assertEqual([call[0] for call in smtp.return_value.method_calls], ["starttls", "send_message"])
        import smtplib

        with mock.patch("rates.mail.smtplib.SMTP") as smtp:
            server = smtp.return_value
            server.starttls.side_effect = smtplib.SMTPNotSupportedError("STARTTLS extension not supported by server.")
            with self.assertRaises(smtplib.SMTPException):
                send(self.mail, settings(ENV))
            server.login.assert_not_called()
            server.send_message.assert_not_called()


class MainTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.old, self.new = Path(self.folder.name) / "old.json", Path(self.folder.name) / "new.json"
        self.old.write_text(json.dumps({"moves": {}}), encoding="utf-8")
        self.new.write_text(json.dumps({"moves": {"Westpac": [MOVE]}}), encoding="utf-8")

    def test_sends_one_email_for_a_build_with_a_move(self):
        with mock.patch("rates.mail.send") as sent:
            code, out, err = run(self.new, "--previous", self.old, "--site", "https://example.com/")
        self.assertEqual((code, out), (0, ""))
        self.assertIn("emailed 2 readers: Variable rates moved: Westpac", err)
        self.assertNotIn("app password", err)
        mail, cfg = sent.call_args.args
        self.assertEqual(cfg["to"], ["a@example.com", "b@example.com"])
        self.assertIn("https://example.com/", mail.get_body(("plain",)).get_content())

    def test_sends_nothing_without_news_or_without_settings(self):
        with mock.patch("rates.mail.send") as sent:
            self.assertIn("no email", run(self.new, "--previous", self.new)[2])
            code, _, err = run(self.new, "--previous", self.old, env={})
            self.assertEqual(code, 0)
            self.assertIn("email is not set up", err)
            self.assertEqual(run(Path(self.folder.name) / "none.json")[0], 1)
        sent.assert_not_called()

    def test_reads_the_links_beside_the_data_and_sends_to_the_list(self):
        (Path(self.folder.name) / "notify.json").write_text(json.dumps(ListTest.LINKS), encoding="utf-8")
        env = {**ENV, "NOTIFY_LIST": "rate-review@groups.example.com"}
        with mock.patch("rates.mail.send") as sent:
            code, _, err = run(self.new, "--previous", self.old, env=env)
        self.assertEqual(code, 0)
        self.assertIn("emailed the mailing list and 2 readers:", err)
        mail, cfg = sent.call_args.args
        self.assertEqual(cfg["to"][0], "rate-review@groups.example.com")
        self.assertEqual(mail["List-Unsubscribe"], "<https://groups.example.com/g/rate-review/leave>")
        # Another file can be named, and the list alone is enough.
        other = Path(self.folder.name) / "other.json"
        other.write_text(json.dumps({"unsubscribe": "mailto:leave@example.com"}), encoding="utf-8")
        with mock.patch("rates.mail.send") as sent:
            _, _, err = run(self.new, "--previous", self.old, "--links", other, env={**env, "NOTIFY_TO": ""})
        self.assertIn("emailed the mailing list:", err)
        self.assertEqual(sent.call_args.args[0]["List-Unsubscribe"], "<mailto:leave@example.com>")

    def test_dry_run_prints_the_email_and_sends_nothing(self):
        with mock.patch("rates.mail.send") as sent:
            code, out, _ = run(self.new, "--previous", self.old, "--dry-run", env={})
        self.assertEqual(code, 0)
        self.assertIn("Subject: Variable rates moved: Westpac (refresh of 2026-12-22)", out)
        self.assertIn("text/html", out)
        sent.assert_not_called()

    def test_a_failed_send_is_reported_without_the_password(self):
        import smtplib

        with mock.patch("rates.mail.send", side_effect=smtplib.SMTPAuthenticationError(535, b"bad credentials")):
            code, _, err = run(self.new, "--previous", self.old)
        self.assertEqual(code, 1)
        self.assertIn("could not be sent: SMTPAuthenticationError", err)
        self.assertNotIn("app password", err)


if __name__ == "__main__":
    unittest.main()
