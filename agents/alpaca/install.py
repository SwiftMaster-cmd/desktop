#!/usr/bin/env python3
"""Install the existing owner's CLI/report service, preserving all trading approvals."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

os.umask(0o077)
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--source', type=Path, default=Path(__file__).resolve().parents[2])
parser.add_argument('--enable-reports', action='store_true')
args = parser.parse_args()
source = args.source.resolve()
if not (source / 'local-host/alpaca/cli.mjs').is_file():
    raise SystemExit('The verified trading CLI source is missing.')
home = Path.home()
bot = home / '.local/share/alpaca-bot'
state = home / '.local/state/alpaca-bot'
units = home / '.config/systemd/user'
for directory in (bot, state, units):
    if directory.is_symlink():
        raise SystemExit('Refusing a redirected installation directory.')
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
for directory in (bot, state):
    directory.chmod(0o700)
if (state / 'execution.lock').is_dir():
    raise SystemExit('An older execution lock directory needs manual review; nothing was activated.')

def replace(path, text):
    before = path.read_bytes() if path.exists() else None
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + '.', delete=False) as handle:
        temp = Path(handle.name)
        handle.write(text.encode())
        handle.flush()
        os.fsync(handle.fileno())
    try:
        current = path.read_bytes() if path.exists() else None
        if current != before:
            raise RuntimeError('Installation file changed concurrently; preserved it.')
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)

def create_json(path, value):
    if not path.exists():
        with path.open('x') as handle:
            json.dump(value, handle, indent=2)
            handle.write('\n')

rules_path = bot / 'rules.json'
rules = json.loads(rules_path.read_text())
if rules.get('mode') not in ('paper', 'live'):
    raise SystemExit('Existing rules have an invalid account mode.')
rules_path.chmod(0o600)
entry = bot / 'alpaca.mjs'
if entry.exists():
    legacy = bot / 'alpaca.before-platform.mjs'
    if not legacy.exists():
        with legacy.open('xb') as handle:
            handle.write(entry.read_bytes())
replace(entry, '#!/usr/bin/env node\nimport { main } from ' + json.dumps(str(source / 'local-host/alpaca/cli.mjs')) + ';\nawait main();\n')
create_json(bot / 'automation.json', {'schemaVersion': 1, 'version': 1, 'mode': rules['mode'], 'enabled': False, 'rules': []})
paper_rules = {**rules, 'mode': 'paper', 'approved': False}
create_json(bot / 'paper-rules.json', paper_rules)
create_json(bot / 'paper-automation.json', {'schemaVersion': 1, 'version': 1, 'mode': 'paper', 'enabled': False, 'rules': []})
for filename in ('automation.json', 'paper-rules.json', 'paper-automation.json'):
    (bot / filename).chmod(0o600)

node = shutil.which('node')
if not node:
    raise SystemExit('Node is unavailable.')
common = f'\nUMask=0077\nNoNewPrivileges=true\nPrivateTmp=true\nProtectSystem=strict\nProtectHome=read-only\nReadWritePaths={state}\nRestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\nTimeoutStartSec=300\n'
report_service = '[Unit]\nDescription=Read-only Alpaca daily trading report\nAfter=network-online.target\n\n[Service]\nType=oneshot\nExecStart=' + node + ' ' + str(entry) + ' report --days=30' + common
report_timer = '[Unit]\nDescription=Weekday Alpaca report after the regular market close\n\n[Timer]\nOnCalendar=Mon..Fri *-*-* 15:15:00 America/Chicago\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n'
auto_service = '[Unit]\nDescription=Owner-defined guarded Alpaca price rules (disabled until configured)\nAfter=network-online.target\n\n[Service]\nType=oneshot\nExecStart=' + node + ' ' + str(entry) + ' automation --execute' + common
auto_timer = '[Unit]\nDescription=Evaluate approved Alpaca rules every five minutes during weekdays\n\n[Timer]\nOnCalendar=Mon..Fri *-*-* 08..15:00/5:00 America/Chicago\nPersistent=false\n\n[Install]\nWantedBy=timers.target\n'
for name, text in [('alpaca-report.service', report_service), ('alpaca-report.timer', report_timer), ('alpaca-automation.service', auto_service), ('alpaca-automation.timer', auto_timer)]:
    replace(units / name, text)
subprocess.run(['systemd-analyze', '--user', 'verify', str(units / 'alpaca-report.service'), str(units / 'alpaca-report.timer'), str(units / 'alpaca-automation.service'), str(units / 'alpaca-automation.timer')], check=True)
subprocess.run(['systemctl', '--user', 'daemon-reload'], check=True)
if args.enable_reports:
    subprocess.run(['systemctl', '--user', 'enable', '--now', 'alpaca-report.timer'], check=True)
print(json.dumps({'installed': True, 'reportsEnabled': args.enable_reports, 'automaticTradingEnabledByInstaller': False, 'savedApprovalUnchanged': rules.get('approved'), 'legacyBackupRetained': True}))
