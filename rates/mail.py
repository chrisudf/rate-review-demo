"""Email the news of a build to the people who asked to be told.

    python -m rates.mail NEW.json --previous OLD.json [--site URL] [--shared CHECK.json]
    python -m rates.mail NEW.json --previous OLD.json --dry-run    # print the email, send nothing

The email is the message of rates/notify.py: the lenders that moved their variable rates
together since the build before. With no such move nothing is sent.

Where to send it comes from the environment (repository secrets, in the refresh workflow):

    SMTP_HOST      the mail server
    SMTP_PORT      587 by default; 465 means TLS from the first byte
    SMTP_USERNAME  the account to sign in with, if the server wants one
    SMTP_PASSWORD
    NOTIFY_FROM    the sender's address (SMTP_USERNAME when not given)
    NOTIFY_TO      who to tell: addresses separated by commas
    NOTIFY_LIST    the posting address of a mailing list people join and leave by themselves

Without SMTP_HOST, a sender, or one of NOTIFY_TO and NOTIFY_LIST, nothing is sent and that
is not an error: the feature is off until it is set up. The addresses in NOTIFY_TO are
sent blind copies, so nobody sees them. A mailing list is named in "To", which lists
expect. The connection is always encrypted before the password is sent.

This tool keeps no list of its own. Where to join and leave comes from notify.json beside
NEW.json (--links for another file): the email says how to leave, and carries the
List-Unsubscribe header mail programs turn into a button.
"""

from __future__ import annotations

import argparse
import html
import os
import re
import smtplib
import ssl
import sys
from email.message import EmailMessage
from email.utils import formataddr
from pathlib import Path

from .notify import _read, message, new_moves, title

FOOTER = "You are getting this because you asked to be told when lenders move their variable rates. Reply to be taken off the list."
_LINK = re.compile(r"https?://[^\s<>\"]+[^\s<>\".,;:)]")


LINKS = ("subscribe", "unsubscribe", "chat", "issues")


def links(value) -> dict:
    """The usable links of a notify.json: https pages, and for "unsubscribe" a mailto: address too."""
    out = {}
    for name in LINKS:
        link = value.get(name) if isinstance(value, dict) else None
        if not isinstance(link, str) or any(char.isspace() or char in '<>"' for char in link):
            continue
        if re.match(r"https://[^/]+", link) or (name == "unsubscribe" and re.match(r"mailto:[^@?]+@[^@?]+", link)):
            out[name] = link
    return out


def footer(found_links: dict) -> str:
    """The email's last paragraph: why the reader got it, and how to leave or join."""
    leave = found_links.get("unsubscribe")
    if not leave:
        text = FOOTER
    elif leave.startswith("mailto:"):
        text = f"You are getting this because you joined the Rate Review list. To leave it, email {leave[7:].split('?')[0]}."
    else:
        text = f"You are getting this because you joined the Rate Review list. To leave it: {leave}"
    join = found_links.get("subscribe")
    return text + (f" Passed on to you? Join here: {join}" if join else "")


def settings(env) -> dict | None:
    """Where to send, read from `env`; None when the feature is not set up.

    "to" is everyone the email goes to, the mailing list first when there is one; "list" is
    the list's address, or "".
    """
    get = lambda name: (env.get(name) or "").strip()
    posting = get("NOTIFY_LIST") if re.fullmatch(r"[^@\s,;]+@[^@\s,;]+", get("NOTIFY_LIST")) else ""
    to = [posting] if posting else []
    for address in re.split(r"[,;\s]+", get("NOTIFY_TO")):
        if "@" in address and address not in to:
            to.append(address)
    sender = get("NOTIFY_FROM") or get("SMTP_USERNAME")
    if not get("SMTP_HOST") or not to or "@" not in sender:
        return None
    port = int(get("SMTP_PORT")) if get("SMTP_PORT").isdigit() else 587
    return {
        "host": get("SMTP_HOST"),
        "port": port,
        "username": get("SMTP_USERNAME"),
        "password": env.get("SMTP_PASSWORD") or "",
        "sender": sender,
        "to": to,
        "list": posting,
    }


def _inline(text: str) -> str:
    """Escaped for HTML, with web addresses turned into links."""
    out, last = [], 0
    for hit in _LINK.finditer(text):
        out.append(html.escape(text[last : hit.start()]))
        out.append(f'<a href="{html.escape(hit.group(), quote=True)}">{html.escape(hit.group())}</a>')
        last = hit.end()
    return "".join(out) + html.escape(text[last:])


def to_html(markdown: str) -> str:
    """The message of rates/notify.py as HTML: its paragraphs, "###" headings and tables, nothing more."""
    cell = 'style="padding:4px 10px;border:1px solid #ccc;text-align:{}"'
    parts = []
    for block in re.split(r"\n\s*\n", markdown.strip()):
        lines = block.split("\n")
        if all(line.startswith("|") for line in lines) and len(lines) >= 2:
            rows = [[c.strip() for c in line.strip().strip("|").split("|")] for line in lines]
            align = ["right" if c.endswith(":") else "left" for c in rows[1]]
            side = lambda i: align[i] if i < len(align) else "left"
            head = "".join(f"<th {cell.format(side(i))}>{_inline(c)}</th>" for i, c in enumerate(rows[0]))
            body = "".join("<tr>" + "".join(f"<td {cell.format(side(i))}>{_inline(c)}</td>" for i, c in enumerate(row)) + "</tr>" for row in rows[2:])
            parts.append(f'<table style="border-collapse:collapse"><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>')
        elif block.startswith("### "):
            parts.append(f"<h3>{_inline(block[4:])}</h3>")
        else:
            parts.append(f"<p>{_inline(' '.join(lines))}</p>")
    return '<div style="font-family:sans-serif;font-size:14px">' + "\n".join(parts) + "</div>\n"


def compose(found, held, site, shared, sender: str, posting: str = "", found_links: dict | None = None) -> EmailMessage:
    """The email: plain text with an HTML copy.

    It is addressed to the mailing list `posting` when there is one, else to the sender;
    readers kept by hand get blind copies either way. `found_links` (see links) gives the
    way out its line and its header.
    """
    found_links = found_links or {}
    text = message(found, held, site, shared, footer=footer(found_links))
    mail = EmailMessage()
    mail["Subject"] = title(found)
    mail["From"] = formataddr(("Rate Review", sender))
    mail["To"] = formataddr(("Rate Review readers", posting or sender))
    if "unsubscribe" in found_links:
        mail["List-Unsubscribe"] = f"<{found_links['unsubscribe']}>"
    if "subscribe" in found_links:
        mail["List-Subscribe"] = f"<{found_links['subscribe']}>"
    mail.set_content(text)
    mail.add_alternative(to_html(text), subtype="html")
    return mail


def send(mail: EmailMessage, cfg: dict) -> None:
    """Send `mail` to everyone in cfg["to"]. TLS first, always: port 465 from the start, any other by STARTTLS."""
    context = ssl.create_default_context()
    if cfg["port"] == 465:
        server = smtplib.SMTP_SSL(cfg["host"], cfg["port"], timeout=30, context=context)
    else:
        server = smtplib.SMTP(cfg["host"], cfg["port"], timeout=30)
    with server:
        if cfg["port"] != 465:
            server.starttls(context=context)  # raises when the server cannot: better than a password in the clear
        if cfg["username"]:
            server.login(cfg["username"], cfg["password"])
        server.send_message(mail, from_addr=cfg["sender"], to_addrs=cfg["to"])


def main(argv: list[str] | None = None, env=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("new", type=Path)
    parser.add_argument("--previous", type=Path, help="the build before; without it every recorded move counts as new")
    parser.add_argument("--site", help="address of the page, for the message")
    parser.add_argument("--shared", type=Path, help="output of tools/shared-to-check.mjs; a file that cannot be read is left out")
    parser.add_argument("--links", type=Path, help="where readers join and leave (default: notify.json beside NEW)")
    parser.add_argument("--dry-run", action="store_true", help="print the email and send nothing")
    args = parser.parse_args(argv)
    env = os.environ if env is None else env

    new = _read(args.new)
    if new is None:
        print(f"{args.new} could not be read", file=sys.stderr)
        return 1
    found = new_moves(new, _read(args.previous))
    if not found:
        print("no lender moved its variable rates together: no email", file=sys.stderr)
        return 0
    cfg = settings(env)
    held = new.get("held") if isinstance(new.get("held"), dict) else None
    found_links = links(_read(args.links or args.new.with_name("notify.json")))
    sender = cfg["sender"] if cfg else "rate-review@example.invalid"
    mail = compose(found, held, args.site, _read(args.shared, list), sender, cfg["list"] if cfg else "", found_links)
    if args.dry_run:
        sys.stdout.write(mail.as_string())
        return 0
    if cfg is None:
        print("email is not set up (SMTP_HOST, a sender and NOTIFY_TO or NOTIFY_LIST are needed): nothing sent", file=sys.stderr)
        return 0
    try:
        send(mail, cfg)
    except (smtplib.SMTPException, OSError) as error:
        print(f"the email could not be sent: {type(error).__name__}: {error}", file=sys.stderr)
        return 1
    readers = len(cfg["to"]) - (1 if cfg["list"] else 0)
    who = " and ".join(part for part in ("the mailing list" if cfg["list"] else "", f"{readers} reader{'' if readers == 1 else 's'}" if readers else "") if part)
    print(f"emailed {who}: {mail['Subject']}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
