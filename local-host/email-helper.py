#!/usr/bin/env python3
"""Owner-only Gmail/IMAP+SMTP helper for Bossman's Desktop.
Reads credentials strictly from an env file (default ~/Vault/gmail-imap.env) and never outputs secrets.
Accepts one JSON request on stdin and writes one JSON response on stdout.
"""
import datetime
import email
from email.header import decode_header
from email.message import EmailMessage
from email.utils import parsedate_to_datetime
import html
import imaplib
import json
import os
import re
import smtplib
import ssl
import sys


def load_env(path):
    cfg = {}
    with open(path, "r", encoding="utf-8") as f:
        for raw in f:
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            cfg[k.strip()] = v.strip().strip('"').strip("'")
    user = cfg.get("GMAIL_USER") or cfg.get("MAIL_USER") or ""
    pw = (cfg.get("GMAIL_APP_PASSWORD") or cfg.get("MAIL_APP_PASSWORD") or "").replace(" ", "")
    imap_host = cfg.get("IMAP_HOST") or "imap.gmail.com"
    imap_port = int(cfg.get("IMAP_PORT") or 993)
    smtp_host = cfg.get("SMTP_HOST") or "smtp.gmail.com"
    smtp_port = int(cfg.get("SMTP_PORT") or 465)
    return {
        "user": user,
        "password": pw,
        "imap_host": imap_host,
        "imap_port": imap_port,
        "smtp_host": smtp_host,
        "smtp_port": smtp_port,
    }


def dec_header(val):
    if not val:
        return ""
    parts = []
    for chunk, enc in decode_header(val):
        if isinstance(chunk, bytes):
            try:
                parts.append(chunk.decode(enc or "utf-8", errors="replace"))
            except LookupError:
                parts.append(chunk.decode("utf-8", errors="replace"))
        else:
            parts.append(str(chunk))
    return re.sub(r"\s+", " ", "".join(parts)).strip()


def iso_date(raw):
    if not raw:
        return None
    try:
        dt = parsedate_to_datetime(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt.astimezone(datetime.timezone.utc).isoformat()
    except Exception:
        return raw


def strip_html(raw):
    s = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", raw)
    s = re.sub(r"(?s)<[^>]+>", " ", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def extract_body(msg, max_chars=12000):
    plain, html_part, attachments = [], [], []
    if msg.is_multipart():
        for part in msg.walk():
            ctype = (part.get_content_type() or "").lower()
            disp = (part.get("Content-Disposition") or "").lower()
            fname = part.get_filename()
            if fname or "attachment" in disp:
                payload = part.get_payload(decode=True) or b""
                attachments.append({
                    "filename": dec_header(fname) if fname else "attachment",
                    "contentType": ctype,
                    "size": len(payload),
                })
                continue
            if ctype == "text/plain" and not plain:
                payload = part.get_payload(decode=True) or b""
                charset = part.get_content_charset() or "utf-8"
                plain.append(payload.decode(charset, errors="replace"))
            elif ctype == "text/html" and not html_part:
                payload = part.get_payload(decode=True) or b""
                charset = part.get_content_charset() or "utf-8"
                html_part.append(payload.decode(charset, errors="replace"))
    else:
        payload = msg.get_payload(decode=True) or b""
        charset = msg.get_content_charset() or "utf-8"
        text = payload.decode(charset, errors="replace")
        if (msg.get_content_type() or "").lower() == "text/html":
            html_part.append(text)
        else:
            plain.append(text)
    body = plain[0].strip() if plain else (strip_html(html_part[0]) if html_part else "")
    if plain and re.match(r"(?is)\s*(<!doctype|<html|<table|<div)", body):  # some senders (Merrill) put HTML in the text/plain part
        body = strip_html(body)
    body = re.sub(r"\r\n?", "\n", body)
    body = re.sub(r"\n{3,}", "\n\n", body).strip()
    return body[:max_chars], attachments


def parse_flags(meta_bytes):
    text = meta_bytes.decode("utf-8", errors="ignore") if isinstance(meta_bytes, bytes) else str(meta_bytes)
    return "\\Seen" in text


def safe_mailbox(name):
    m = str(name or "INBOX").strip()
    if not m or len(m) > 80 or any(c in m for c in "\r\n\"\\"):
        return "INBOX"
    return m


def connect_imap(cfg):
    ctx = ssl.create_default_context()
    M = imaplib.IMAP4_SSL(cfg["imap_host"], cfg["imap_port"], ssl_context=ctx, timeout=15)
    M.login(cfg["user"], cfg["password"])
    return M


def fetch_headers(M, uids):
    if not uids:
        return []
    seq = ",".join(uids)
    typ, data = M.uid("fetch", seq, "(FLAGS BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID)])")
    if typ != "OK" or not data:
        return []
    out = []
    for item in data:
        if not isinstance(item, tuple) or len(item) < 2:
            continue
        meta, raw_hdr = item[0], item[1]
        m_uid = re.search(rb"UID\s+(\d+)", meta)
        uid = m_uid.group(1).decode() if m_uid else ""
        msg = email.message_from_bytes(raw_hdr)
        out.append({
            "uid": uid,
            "seen": parse_flags(meta),
            "date": iso_date(msg.get("Date")),
            "from": dec_header(msg.get("From")),
            "to": dec_header(msg.get("To")),
            "subject": dec_header(msg.get("Subject")) or "(no subject)",
        })
    out.sort(key=lambda x: int(x["uid"]) if x["uid"].isdigit() else 0, reverse=True)
    return out


def imap_since(days):
    dt = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=max(1, min(365, int(days))))
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    return f"{dt.day:02d}-{months[dt.month - 1]}-{dt.year}"


def handle(req):
    env_file = os.path.expanduser(req.get("envFile") or "~/Vault/gmail-imap.env")
    if not os.path.isfile(env_file):
        return {"ok": False, "configured": False, "error": "Email credentials not configured in ~/Vault/gmail-imap.env."}
    cfg = load_env(env_file)
    if not cfg["user"] or not cfg["password"]:
        return {"ok": False, "configured": False, "error": "GMAIL_USER or GMAIL_APP_PASSWORD missing in Vault file."}
    action = req.get("action") or "status"
    mailbox = safe_mailbox(req.get("mailbox") or "INBOX")

    if action == "send":
        to = str(req.get("to") or "").strip()
        subject = str(req.get("subject") or "").strip()
        body = str(req.get("body") or "").strip()
        if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", to) or not subject or not body:
            return {"ok": False, "error": "Valid recipient email, subject, and body are required."}
        msg = EmailMessage()
        msg["From"] = cfg["user"]
        msg["To"] = to
        msg["Subject"] = subject[:200]
        msg.set_content(body[:20000])
        ctx = ssl.create_default_context()
        with smtplib.SMTP_SSL(cfg["smtp_host"], cfg["smtp_port"], context=ctx, timeout=15) as S:
            S.login(cfg["user"], cfg["password"])
            S.send_message(msg)
        return {"ok": True, "sent": True, "from": cfg["user"], "to": to, "subject": msg["Subject"]}

    M = connect_imap(cfg)
    try:
        typ, sel = M.select(mailbox, readonly=True)
        if typ != "OK":
            return {"ok": False, "error": f"Could not open mailbox {mailbox}."}
        total = int(sel[0].decode()) if sel and sel[0] else 0

        if action == "status":
            t2, udata = M.uid("search", None, "UNSEEN")
            unread = len(udata[0].split()) if t2 == "OK" and udata and udata[0] else 0
            return {
                "ok": True,
                "configured": True,
                "connected": True,
                "user": cfg["user"],
                "host": cfg["imap_host"],
                "mailbox": mailbox,
                "total": total,
                "unread": unread,
            }

        if action == "inbox":
            limit = max(1, min(50, int(req.get("limit") or 20)))
            crit = ["UNSEEN"] if req.get("unreadOnly") else ["ALL"]
            if req.get("days"):
                crit = ["SINCE", imap_since(req["days"])] + (["UNSEEN"] if req.get("unreadOnly") else [])
            typ, data = M.uid("search", None, *crit)
            uids = data[0].decode().split() if typ == "OK" and data and data[0] else []
            picked = uids[-limit:]
            return {"ok": True, "user": cfg["user"], "mailbox": mailbox, "total": total, "messages": fetch_headers(M, picked)}

        if action == "search":
            q = re.sub(r"[\r\n\"\\]+", " ", str(req.get("query") or "")).strip()[:120]
            if not q:
                return {"ok": False, "error": "Search query required."}
            limit = max(1, min(40, int(req.get("limit") or 20)))
            days = max(1, min(365, int(req.get("days") or 90)))
            # Use Gmail's X-GM-RAW when on Gmail for fast native search, else standard IMAP TEXT.
            if "gmail.com" in cfg["imap_host"]:
                gmail_q = f"{q} newer_than:{days}d"
                typ, data = M.uid("search", None, "X-GM-RAW", f'"{gmail_q}"')
            else:
                typ, data = M.uid("search", None, "SINCE", imap_since(days), "TEXT", f'"{q}"')
            uids = data[0].decode().split() if typ == "OK" and data and data[0] else []
            picked = uids[-limit:]
            return {"ok": True, "query": q, "days": days, "totalMatches": len(uids), "messages": fetch_headers(M, picked)}

        if action == "mailpieces":
            # USPS Informed Delivery digests carry scanned envelopes as images; Gmail indexes the text on them,
            # so one search per watched sender finds which digests show mail from it.
            terms = [re.sub(r"[\r\n\"\\]+", " ", str(t)).strip()[:40] for t in (req.get("terms") or [])][:20]
            days = max(1, min(30, int(req.get("days") or 2)))
            hits = {}
            if "gmail.com" in cfg["imap_host"]:
                for t in terms:
                    if not t:
                        continue
                    typ, data = M.uid("search", None, "X-GM-RAW", f'"from:informeddelivery.usps.com {t} newer_than:{days}d"')
                    for u in (data[0].decode().split() if typ == "OK" and data and data[0] else []):
                        hits.setdefault(u, []).append(t)
            return {"ok": True, "hits": hits}

        if action == "message":
            uid = str(req.get("uid") or "").strip()
            if not uid.isdigit():
                return {"ok": False, "error": "Numeric message uid required."}
            typ, data = M.uid("fetch", uid, "(FLAGS BODY.PEEK[])")
            if typ != "OK" or not data or not isinstance(data[0], tuple):
                return {"ok": False, "error": "Message not found."}
            meta, raw = data[0][0], data[0][1]
            msg = email.message_from_bytes(raw)
            body, attachments = extract_body(msg)
            return {
                "ok": True,
                "message": {
                    "uid": uid,
                    "seen": parse_flags(meta),
                    "date": iso_date(msg.get("Date")),
                    "from": dec_header(msg.get("From")),
                    "to": dec_header(msg.get("To")),
                    "subject": dec_header(msg.get("Subject")) or "(no subject)",
                    "text": body,
                    "attachments": attachments,
                },
            }

        return {"ok": False, "error": f"Unknown action: {action}"}
    finally:
        try:
            M.logout()
        except Exception:
            pass


def main():
    try:
        req = json.loads(sys.stdin.read() or "{}")
        res = handle(req)
    except Exception as e:
        msg = str(e)
        # Never leak raw auth lines if IMAP fails.
        msg = re.sub(r"LOGIN\s+\S+\s+\S+", "LOGIN [redacted]", msg, flags=re.I)
        res = {"ok": False, "error": msg[:300]}
    sys.stdout.write(json.dumps(res))


if __name__ == "__main__":
    main()
