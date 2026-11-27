#!/usr/bin/env python3
"""Install the explicitly requested local, read-only finance poller. No credentials saved."""
import argparse,pathlib,re,shutil,subprocess,sys
p=argparse.ArgumentParser();p.add_argument('--binding',required=True);a=p.parse_args()
if not re.fullmatch('[a-f0-9]{64}',a.binding):p.error('Use the account binding from get_onepay_status.')
script=pathlib.Path(__file__).resolve().with_name('sync.py');codex=shutil.which('codex')
if not codex:raise SystemExit('Codex CLI is required; complete its OnePay OAuth first.')
folder=pathlib.Path.home()/'.config/systemd/user';folder.mkdir(parents=True,exist_ok=True)
service=folder/'bossmans-onepay-sync.service';timer=folder/'bossmans-onepay-sync.timer'
if service.exists() or timer.exists():raise SystemExit('Service already exists. Inspect its current configuration before replacing it.')
# Fixed commands and binding; no shell, model invocation, provider tokens or API key.
def quote(v):return '"'+str(v).replace('\\','\\\\').replace('"','\\"').replace('%','%%')+'"'
service.write_text('[Unit]\nDescription=Bossman Desktop read-only OnePay to Firebase sync\nAfter=network-online.target\n\n[Service]\nType=oneshot\nExecStart='+quote(sys.executable)+' '+quote(script)+' --codex '+quote(codex)+' --binding '+a.binding+'\nTimeoutStartSec=720\nUMask=0077\nNoNewPrivileges=true\nPrivateTmp=true\n')
timer.write_text('[Unit]\nDescription=Check Desktop OnePay refresh requests every minute\n\n[Timer]\nOnBootSec=60\nOnUnitInactiveSec=60\nAccuracySec=5\nPersistent=false\n\n[Install]\nWantedBy=timers.target\n')
subprocess.run(['systemctl','--user','daemon-reload'],check=True)
subprocess.run(['systemctl','--user','enable','--now','bossmans-onepay-sync.timer'],check=True)
print('OnePay sync timer installed. Polls source data every15 minutes, checks owner requests every minute. Linux must be running.')
