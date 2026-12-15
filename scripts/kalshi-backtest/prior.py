# Per-coin, per-minutes-left results for the cheap-side rule (25-35c, 5c stop, else hold) -> priors for the live learner.
import json
exec(open('fav.py').read().split("for coins,name in")[0])
import re
out={}
for coin in ('BTC','ETH','SOL','XRP','DOGE','HYPE','BNB'):
    row=[]
    for at in range(2,14):
        r=run((coin,),0.25,0.35,at=at,stop=0.05)
        m=re.search(r'n +(\d+).*avg +(-?[\d.]+)',r); n,a=(int(m.group(1)),float(m.group(2))) if m else (0,0)
        row.append((at,n,a)); out.setdefault(coin,{})[at]=[n,a]
    print(coin.ljust(5),' '.join(f'{at}m:{n}/{a:+.0f}' for at,n,a in row))
tot={at:[sum(out[c][at][0] for c in out), sum(out[c][at][0]*out[c][at][1] for c in out)] for at in range(2,14)}
print('ALL  ',' '.join(f'{at}m:{n}/{(s/n if n else 0):+.1f}' for at,(n,s) in tot.items()))
json.dump(out,open('prior.json','w'))
