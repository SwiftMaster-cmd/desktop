import json, urllib.request, time, sys
B='https://api.elections.kalshi.com/trade-api/v2'
def get(u):
    for i in range(4):
        try: return json.load(urllib.request.urlopen(B+u, timeout=20))
        except Exception as e: time.sleep(1.5)
    return {}
now=int(time.time()); start=now-30*3600
out={}
for s in ['KXBTC15M','KXETH15M','KXSOL15M','KXXRP15M','KXDOGE15M','KXHYPE15M','KXBNB15M']:
    cur=''; ms=[]
    while True:
        d=get(f'/markets?series_ticker={s}&status=settled&min_close_ts={start}&limit=200'+(f'&cursor={cur}' if cur else ''))
        ms+=d.get('markets',[]); cur=d.get('cursor')
        if not cur: break
    for m in ms:
        ct=int(time.mktime(time.strptime(m['close_time'][:19],'%Y-%m-%dT%H:%M:%S')))-time.timezone
        c=get(f"/series/{s}/markets/{m['ticker']}/candlesticks?start_ts={ct-16*60}&end_ts={ct}&period_interval=1").get('candlesticks',[])
        out[m['ticker']]={'result':m.get('result'),'close':ct,'c':c}
        time.sleep(0.08)
    print(s,len(ms),file=sys.stderr)
json.dump(out,open('data.json','w'))
