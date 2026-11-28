#!/usr/bin/env python3
"""Install the enrolled hub as a reversible user service. No credentials or root changes."""
import argparse,json,pathlib,subprocess,sys
from hub import ROOT
parser=argparse.ArgumentParser();parser.add_argument('--config',required=True);args=parser.parse_args();config=pathlib.Path(args.config).resolve()
if not config.is_file():raise SystemExit('Enroll with hub.py --setup first.')
value=json.loads(config.read_text());unit=pathlib.Path.home()/'.config/systemd/user/bossmans-data-hub.service'
if unit.exists():raise SystemExit('An existing service was retained; review it locally before replacing.')
def quote(v):return '"'+str(v).replace('\\','\\\\').replace('"','\\"').replace('%','%%')+'"'
unit.parent.mkdir(parents=True,exist_ok=True)
unit.write_text('[Unit]\nDescription=Bossman Desktop local source hub\nAfter=network-online.target\n\n[Service]\nType=simple\nExecStart='+quote(sys.executable)+' '+quote(ROOT/'agents/data-hub/hub.py')+' --config '+quote(config)+'\nWorkingDirectory='+quote(ROOT)+'\nEnvironment=PYTHONUNBUFFERED=1\nEnvironment=PATH='+str(pathlib.Path(value['codex']).parent)+':/usr/local/bin:/usr/bin:/bin\nRestart=on-failure\nRestartSec=30\nTimeoutStopSec=10\nUMask=0077\n\n[Install]\nWantedBy=default.target\n')
subprocess.run(['systemctl','--user','daemon-reload'],check=True);subprocess.run(['systemctl','--user','enable','--now',unit.name],check=True)
print('Laptop hub service installed. Control panel: http://127.0.0.1:'+str(value['port']))
