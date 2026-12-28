"""Gmail doorbell: hold one IMAP IDLE connection to INBOX and print "new" when mail arrives.
Prints "ready" once idling. Re-idles every 25 min (Gmail drops IDLE near 30). Exits on any error; the server restarts it.
Only signals that something arrived: no addresses, subjects or bodies leave this process. Credentials stay in ~/Vault/gmail-imap.env."""
import os, socket, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from email_helper_shim import load_env, connect_imap  # noqa: E402

def say(word):
    sys.stdout.write(word + "\n"); sys.stdout.flush()

def main():
    cfg = load_env(os.path.expanduser(sys.argv[1] if len(sys.argv) > 1 else "~/Vault/gmail-imap.env"))
    M = connect_imap(cfg)
    M.select("INBOX", readonly=True)
    sock = M.sock
    while True:
        tag = M._new_tag()
        M.send(tag + b" IDLE\r\n")
        if not M.readline().startswith(b"+"):
            raise SystemExit("IDLE refused")
        say("ready")
        sock.settimeout(60)
        until, hit = time.time() + 25 * 60, False
        while time.time() < until and not hit:
            try:
                line = M.readline()
            except (socket.timeout, TimeoutError):
                continue
            if not line:
                raise SystemExit("connection closed")
            if b"EXISTS" in line:
                hit = True
        sock.settimeout(30)
        M.send(b"DONE\r\n")
        while True:
            line = M.readline()
            if not line or line.startswith(tag):
                break
        if hit:
            say("new")

if __name__ == "__main__":
    main()
