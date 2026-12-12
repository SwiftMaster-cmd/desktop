#!/usr/bin/env python3
"""Install Webull's guarded CLI and report scheduler; preserve credentials and policies."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

os.umask(0o077)
p = argparse.ArgumentParser(description=__doc__)
p.add_argument('--source', type=Path, default=Path(__file__).resolve().parents[2])
p.add_argument('--enable-reports', action='store_true')
args = p.parse_args()
source, home = args.source.resolve(), Path.home()
if not (source / 'local-host/webull/cli.mjs').is_file():
    raise SystemExit('Verified Webull source is missing.')
bot, state, units, binary = home / '.local/share/webull-bot', home / '.local/state/webull-bot', home / '.config/systemd/user', home / '.local/bin'
for directory in (bot, state, units, binary):
    if directory.is_symlink():
        raise SystemExit('Refusing redirected installation directory.')
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
for directory in (bot, state):
    directory.chmod(0o700)

def replace(path, text, mode=0o600):
    before = path.read_bytes() if path.exists() else None
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + '.', delete=False) as handle:
        temp = Path(handle.name)
        handle.write(text.encode())
        handle.flush()
        os.fsync(handle.fileno())
    try:
        if (path.read_bytes() if path.exists() else None) != before:
            raise RuntimeError('Installation resource changed concurrently; preserved it.')
        temp.chmod(mode)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)

def create_json(path, value):
    if not path.exists():
        with path.open('x') as handle:
            json.dump(value, handle, indent=2)
            handle.write('\n')

for mode in ('live', 'paper'):
    prefix = '' if mode == 'live' else 'paper-'
    create_json(bot / (prefix + 'rules.json'), {'approved':False,'mode':mode,'allowedSymbols':['VTI','VOO'],'core':'VTI','buy':{'minOrderUSD':1,'maxOrderUSD':50,'maxDayUSD':50,'maxWeekUSD':100},'sell':{'allowed':False},'marketHoursOnly':True,'noMargin':True,'noShorting':True,'noOptions':True})
    create_json(bot / (prefix + 'automation.json'), {'schemaVersion':1,'version':1,'mode':mode,'enabled':False,'rules':[]})
    for name in ('rules.json','automation.json'):
        (bot / (prefix + name)).chmod(0o600)
node = shutil.which('node')
if not node:
    raise SystemExit('Node is unavailable.')
entry = bot / 'webull.mjs'
replace(entry, '#!/usr/bin/env node\nimport { main } from ' + json.dumps(str(source / 'local-host/webull/cli.mjs')) + ';\nawait main();\n')
wrapper = binary / 'webull-bot'
replace(wrapper, '#!/bin/sh\nexec ' + json.dumps(node) + ' ' + json.dumps(str(entry)) + ' "$@"\n', 0o700)
common = f'\nUMask=0077\nNoNewPrivileges=true\nPrivateTmp=true\nProtectSystem=strict\nProtectHome=read-only\nReadWritePaths={state}\nRestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\nTimeoutStartSec=300\n'
service = '[Unit]\nDescription=Read-only Webull daily report (requires private connection)\nAfter=network-online.target\n\n[Service]\nType=oneshot\nExecStart=' + node + ' ' + str(entry) + ' report --days=30' + common
timer = '[Unit]\nDescription=Weekday Webull report after regular market close\n\n[Timer]\nOnCalendar=Mon..Fri *-*-* 15:20:00 America/Chicago\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n'
auto_service = '[Unit]\nDescription=Owner-defined Webull automation (off until configured)\nAfter=network-online.target\n\n[Service]\nType=oneshot\nExecStart=' + node + ' ' + str(entry) + ' automation --execute' + common
auto_timer = '[Unit]\nDescription=Evaluate approved Webull rules every five minutes\n\n[Timer]\nOnCalendar=Mon..Fri *-*-* 08..15:00/5:00 America/Chicago\nPersistent=false\n\n[Install]\nWantedBy=timers.target\n'
for name, text in [('webull-report.service',service),('webull-report.timer',timer),('webull-automation.service',auto_service),('webull-automation.timer',auto_timer)]:
    replace(units / name, text)
subprocess.run(['systemd-analyze','--user','verify',*[str(units / name) for name in ('webull-report.service','webull-report.timer','webull-automation.service','webull-automation.timer')]],check=True)
subprocess.run(['systemctl','--user','daemon-reload'],check=True)
if args.enable_reports:
    subprocess.run(['systemctl','--user','enable','--now','webull-report.timer'],check=True)
print(json.dumps({'installed':True,'cli':str(wrapper),'reportsEnabled':args.enable_reports,'automaticTradingEnabledByInstaller':False,'credentialsCreated':False}))
