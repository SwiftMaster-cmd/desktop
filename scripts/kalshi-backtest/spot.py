import json, urllib.request, time
out={}
end=int(time.time()); start=end-31*3600
for prod in ['BTC-USD','ETH-USD']:
    rows=[]; t=start
    while t<end:
        u=f"https://api.exchange.coinbase.com/products/{prod}/candles?granularity=60&start={time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime(t))}&end={time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime(min(end,t+300*60)))}"
        try: rows+=json.load(urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'desk-backtest'}),timeout=20))
        except Exception as e: print('err',e)
        t+=300*60; time.sleep(0.4)
    out[prod]={int(r[0]):r[4] for r in rows}  # minute start -> close
    print(prod,len(out[prod]))
json.dump(out,open('spot.json','w'))
