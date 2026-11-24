#!/usr/bin/env python3
"""Aggregate machine statistics only. No files, processes, or network details are sent."""
import argparse, json, os, pathlib, shutil, sys, time, urllib.request, urllib.error

def cpu():
    values=[int(v) for v in pathlib.Path('/proc/stat').read_text().splitlines()[0].split()[1:9]]
    return sum(values),values[3]+values[4]

def collect(previous=None):
    current=cpu()
    if previous is None:
        time.sleep(0.3);previous=current;current=cpu()
    total=current[0]-previous[0];idle=current[1]-previous[1]
    memory={line.split(':')[0]:int(line.split()[1])*1024 for line in pathlib.Path('/proc/meminfo').read_text().splitlines()}
    disk=shutil.disk_usage('/')
    report=dict(cpuPercent=round(max(0,min(100,100*(1-idle/total))),1) if total>0 else 0,
                memoryUsed=memory['MemTotal']-memory['MemAvailable'],memoryTotal=memory['MemTotal'],
                diskUsed=disk.used,diskTotal=disk.total,uptimeSeconds=float(pathlib.Path('/proc/uptime').read_text().split()[0]),
                batteryPercent=None,charging=False,powerOnline=None)
    online=[]
    for supply in pathlib.Path('/sys/class/power_supply').glob('*'):
        try:
            if (supply/'type').read_text().strip()!='Battery' and (supply/'online').exists():online.append((supply/'online').read_text().strip()=='1')
        except OSError:continue
    if online:report['powerOnline']=any(online)
    for supply in pathlib.Path('/sys/class/power_supply').glob('*'):
        try:
            if (supply/'type').read_text().strip()=='Battery':
                report['batteryPercent']=int((supply/'capacity').read_text().strip())
                report['charging']=(supply/'status').read_text().strip() in ('Charging','Full');break
        except (OSError,ValueError):continue
    return report,current

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):raise RuntimeError('Refusing redirected report request')

def send(config,report):
    request=urllib.request.Request(config['url']+'/api/system-report',data=json.dumps(report).encode(),method='POST',headers={
        'Content-Type':'application/json','OAI-Sites-Authorization':'Bearer '+config['siteToken'],'X-Device-Token':config['deviceToken']})
    with urllib.request.build_opener(NoRedirect).open(request,timeout=20) as response:
        receipt=json.load(response)
        if receipt.get('accepted') is not True:raise RuntimeError('No report receipt')
    return receipt

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config',required=True);parser.add_argument('--configure',action='store_true');parser.add_argument('--once',action='store_true');args=parser.parse_args()
    path=pathlib.Path(args.config)
    if args.configure:
        if sys.stdin.isatty():
            import termios
            settings=termios.tcgetattr(sys.stdin.fileno());hidden=settings.copy();hidden[3] &= ~termios.ECHO;termios.tcsetattr(sys.stdin.fileno(),termios.TCSANOW,hidden)
            print('Ready for reporter configuration (input hidden).',flush=True)
        config=json.loads(sys.stdin.readline())
        if sys.stdin.isatty():termios.tcsetattr(sys.stdin.fileno(),termios.TCSANOW,settings)
        if config['url']!='https://bossmans-desktop-v2-swift.violetpetal2.chatgpt.site':raise SystemExit('Unexpected reporting destination')
        path.parent.mkdir(parents=True,exist_ok=True)
        fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
        os.fchmod(fd,0o600)
        with os.fdopen(fd,'w') as stream:json.dump(config,stream)
        print('Reporter configured.');return
    config=json.loads(path.read_text());previous=None;backoff=20;last_error=None
    while True:
        try:
            report,previous=collect(previous);send(config,report)
            if args.once:print('Report accepted by the private site.');return
            if last_error:print('Reporting restored.',flush=True)
            last_error=None;backoff=20
        except Exception as error:
            message='Authorization unavailable' if isinstance(error,urllib.error.HTTPError) and error.code in (401,403) else 'Report delivery unavailable'
            if args.once:raise SystemExit(message)
            if message!=last_error:print(message+'; will retry.',flush=True)
            last_error=message;backoff=min(300,backoff*2)
        time.sleep(backoff)
if __name__=='__main__':main()
