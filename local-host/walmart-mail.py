# Read-only fetch of Walmart order mail for walmart-orders.mjs. stdin: {"days": N, "afterUid": U}. stdout: {"ok", "messages": [{uid, date, subject, html}]}.
# Mailbox is opened readonly and bodies are fetched with BODY.PEEK, so nothing is marked read. Credentials stay in ~/Vault (via email-helper.py).
import json, os, sys, email, re
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from email_helper_shim import load_env, connect_imap

def main():
    req = json.loads(sys.stdin.read() or "{}")
    days = max(1, min(365, int(req.get("days") or 120))); after = int(req.get("afterUid") or 0)
    env_file = os.path.expanduser("~/Vault/gmail-imap.env")
    if not os.path.isfile(env_file): return {"ok": False, "error": "not-configured"}
    M = connect_imap(load_env(env_file))
    try:
        if M.select("INBOX", readonly=True)[0] != "OK": return {"ok": False, "error": "mailbox"}
        typ, data = M.uid("search", None, "X-GM-RAW", f'"from:walmart.com newer_than:{days}d"')
        uids = [u for u in (data[0].decode().split() if typ == "OK" and data and data[0] else []) if int(u) > after][-80:]
        out = []
        for u in uids:
            t, d = M.uid("fetch", u, "(BODY.PEEK[])")
            if t != "OK" or not d or not isinstance(d[0], tuple): continue
            msg = email.message_from_bytes(d[0][1]); html = ""
            for p in msg.walk():
                if p.get_content_type() == "text/html":
                    html = p.get_payload(decode=True).decode(p.get_content_charset() or "utf-8", "replace"); break
            subj = str(email.header.make_header(email.header.decode_header(msg.get("Subject") or "")))
            out.append({"uid": int(u), "date": email.utils.parsedate_to_datetime(msg.get("Date")).isoformat() if msg.get("Date") else None, "subject": subj[:200], "html": html[:400000]})
        return {"ok": True, "messages": out}
    finally:
        try: M.logout()
        except Exception: pass

try: res = main()
except Exception as e: res = {"ok": False, "error": "imap"}
sys.stdout.write(json.dumps(res))
