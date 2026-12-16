"""Post the news of a build to chat channels, through their incoming webhooks.

    python -m rates.chat NEW.json --previous OLD.json [--site URL] [--shared CHECK.json]
    python -m rates.chat NEW.json --previous OLD.json --dry-run    # print the post, send nothing

The post is a short form of the message of rates/notify.py: which lenders moved their
variable rates together since the build before, a line each. With no such move nothing is
posted.

CHAT_WEBHOOKS (a repository secret, in the refresh workflow) holds the webhook addresses,
separated by spaces, commas or new lines. What is sent depends on whose address it is:

    hooks.slack.com         Slack
    qyapi.weixin.qq.com     WeCom (enterprise WeChat) group robot
    discord.com             Discord
    anything else           {"text": ...}, which Mattermost, Rocket.Chat and Google Chat take

Without CHAT_WEBHOOKS nothing is posted and that is not an error. A webhook address lets
anyone post to the channel, so it is never printed: a failure names the host only.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from .moves import KINDS
from .notify import LABELS, _change, _name, _read, new_moves, title

# WeCom takes 2048 bytes of text and Discord 2000 characters: stay under both.
MAX_BYTES = 1800


class ChatError(Exception):
    pass


def _line(brand: str, entry: dict) -> str:
    changes = {kind: entry.get(kind) for kind in KINDS if isinstance(entry.get(kind), (int, float)) and entry.get(kind) != 0}
    if len(changes) == len(KINDS) and len(set(changes.values())) == 1:
        what = f"{_change(next(iter(changes.values())))} on all four kinds of loan"
    else:
        what = ", ".join(f"{LABELS[kind]} {_change(value)}" for kind, value in changes.items())
    since = entry.get("since")
    between = f"{since} to {entry['on']}" if isinstance(since, str) and since != entry["on"] else f"by {entry['on']}"
    return f"{_name(brand)}: {what} ({between})"


def text(found: list[tuple[str, dict]], site: str | None = None, shared: list | None = None, limit: int = MAX_BYTES) -> str:
    """The post, in plain text. Lenders that do not fit under `limit` bytes are counted, not listed."""
    tail = []
    moved = {brand for brand, _ in found}
    listed = sorted(
        {_name(e["brand"]) for e in shared or [] if isinstance(e, dict) and e.get("brand") in moved and e.get("kinds")},
        key=str.lower,
    )
    if listed:
        tail.append(f"Shared reference rates to check: {', '.join(listed)}.")
    tail.append("Changes are in percentage points. A reason to look the reference rate up again, not the new rate itself." + (f" {site}" if site else ""))
    size = lambda lines: len("\n".join(lines).encode("utf-8"))
    head, rest = [title(found)], [_line(brand, entry) for brand, entry in found]
    more = lambda n: f"and {n} more lender{'' if n == 1 else 's'}: see the page"
    while rest and size(head + [rest[0]] + ([more(len(rest) - 1)] if len(rest) > 1 else []) + tail) <= limit:
        head.append(rest.pop(0))
    return "\n".join(head + ([more(len(rest))] if rest else []) + tail) + "\n"


def hooks(env) -> list[str]:
    """The webhook addresses in CHAT_WEBHOOKS that can be used: https, with a host."""
    out = []
    for address in re.split(r"[,\s]+", (env.get("CHAT_WEBHOOKS") or "").strip()):
        parts = urllib.parse.urlsplit(address)
        if parts.scheme == "https" and parts.hostname and address not in out:
            out.append(address)
    return out


def kind(url: str) -> str:
    host = (urllib.parse.urlsplit(url).hostname or "").lower()
    if host == "hooks.slack.com" or host.endswith(".slack.com"):
        return "slack"
    if host == "qyapi.weixin.qq.com":
        return "wecom"
    if host in ("discord.com", "discordapp.com") or host.endswith(".discord.com"):
        return "discord"
    return "text"


def payload(url: str, post: str) -> dict:
    """What to send to `url` for the post `post`."""
    which = kind(url)
    if which == "slack":
        # Slack reads &, < and > as markup.
        return {"text": post.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")}
    if which == "wecom":
        return {"msgtype": "text", "text": {"content": post}}
    if which == "discord":
        return {"content": post, "allowed_mentions": {"parse": []}}  # nobody is pinged by a lender's name
    return {"text": post}


def send(url: str, body: dict) -> None:
    """POST `body` as JSON to `url`. Raises ChatError, which never carries the address."""
    host = urllib.parse.urlsplit(url).hostname or "?"
    request = urllib.request.Request(
        url, data=json.dumps(body).encode("utf-8"), headers={"Content-Type": "application/json"}, method="POST"
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            answer = response.read(2000).decode("utf-8", errors="replace")
    except urllib.error.HTTPError as error:
        error.close()
        raise ChatError(f"{host}: HTTP {error.code}") from None
    except (urllib.error.URLError, OSError) as error:
        raise ChatError(f"{host}: {type(error).__name__}") from None
    if kind(url) == "wecom":
        # WeCom answers 200 with the result inside: {"errcode": 0, "errmsg": "ok"}.
        try:
            code = json.loads(answer).get("errcode")
        except (ValueError, AttributeError):
            code = None
        if code != 0:
            raise ChatError(f"{host}: errcode {code}")


def main(argv: list[str] | None = None, env=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("new", type=Path)
    parser.add_argument("--previous", type=Path, help="the build before; without it every recorded move counts as new")
    parser.add_argument("--site", help="address of the page, for the post")
    parser.add_argument("--shared", type=Path, help="output of tools/shared-to-check.mjs; a file that cannot be read is left out")
    parser.add_argument("--dry-run", action="store_true", help="print the post and send nothing")
    args = parser.parse_args(argv)
    env = os.environ if env is None else env

    new = _read(args.new)
    if new is None:
        print(f"{args.new} could not be read", file=sys.stderr)
        return 1
    found = new_moves(new, _read(args.previous))
    if not found:
        print("no lender moved its variable rates together: nothing posted", file=sys.stderr)
        return 0
    post = text(found, args.site, _read(args.shared, list))
    where = hooks(env)
    if args.dry_run:
        sys.stdout.write(post)
        print(f"would post to {len(where)} channel{'' if len(where) == 1 else 's'}: {', '.join(kind(url) for url in where) or 'none set'}", file=sys.stderr)
        return 0
    if not where:
        print("chat is not set up (CHAT_WEBHOOKS, https addresses): nothing posted", file=sys.stderr)
        return 0
    failed = 0
    for url in where:
        try:
            send(url, payload(url, post))
            print(f"posted to a {kind(url)} channel", file=sys.stderr)
        except ChatError as error:
            failed += 1
            print(f"could not post: {error}", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
