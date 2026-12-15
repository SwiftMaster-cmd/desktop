import json, math, statistics, collections
D=json.load(open('data.json')); S=json.load(open('spot.json'))
fee=lambda p:0.07*p*(1-p)
Phi=lambda z:0.5*(1+math.erf(z/math.sqrt(2)))
def f(x): return None if x in (None,'') else float(x)
spot={k:{int(t):v for t,v in d.items()} for k,d in S.items()}
def px(prod,t):  # last close at or before t
    d=spot[prod]
    for back in range(0,300,60):
        m=(t-back)//60*60
        if m in d: return d[m]
    return None
def vol(prod,t,n=60):  # per-minute stdev of log returns over last hour
    r=[]; 
    for k in range(n):
        a,b=px(prod,t-60*(k+1)),px(prod,t-60*k)
        if a and b: r.append(math.log(b/a))
    return statistics.pstdev(r) if len(r)>20 else None
def sim(edgeMin, mode):
    trips=[]
    for tk,m in D.items():
        coin=tk.split('-')[0][2:].replace('15M','')
        if coin not in ('BTC','ETH'): continue
        prod=coin+'-USD'; close=m['close']; open_t=close-900
        s0=px(prod,open_t)
        if not s0: continue
        pos=None
        for k in m['c']:
            t=k['end_period_ts']; yb=f(k['yes_bid'].get('close_dollars')); ya=f(k['yes_ask'].get('close_dollars'))
            if yb is None or ya is None or ya<=0: continue
            left=(close-t)/60
            s=px(prod,t); sig=vol(prod,t)
            if not s or not sig: continue
            pfair=Phi(math.log(s/s0)/(sig*math.sqrt(max(left,0.5)))) if left>0 else (1.0 if s>=s0 else 0.0)
            if pos:
                side=pos['side']; bid= yb if side=='yes' else 1-ya; fair= pfair if side=='yes' else 1-pfair
                if mode=='exit-at-fair' and bid>=fair-0.01 or left<=1.5:
                    trips.append(bid-pos['e']-fee(pos['e'])-fee(bid)); pos=None
                continue
            if left<3 or left>13: continue
            for side,ask,fair in (('yes',ya,pfair),('no',1-yb,1-pfair)):
                if 0.1<=ask<=0.9 and fair-ask-fee(ask)>=edgeMin:
                    if mode=='hold':  # hold to settlement
                        v=1.0 if (m['result']=='yes')==(side=='yes') else 0.0
                        trips.append(v-ask-fee(ask)); pos='done'
                    else: pos=dict(side=side,e=ask)
                    break
            if pos=='done': break
        if isinstance(pos,dict):
            v=1.0 if (m['result']=='yes')==(pos['side']=='yes') else 0.0; trips.append(v-pos['e']-fee(pos['e']))
    n=len(trips); return n, (round(sum(trips)/n*100,1) if n else None), (round(sum(1 for x in trips if x>0)/n*100) if n else None)
for e in (0.03,0.05,0.08,0.12):
    for mode in ('hold','exit-at-fair'):
        n,avg,win=sim(e,mode); print(f"fair-value edge≥{int(e*100)}¢ {mode:12s} trades {n:3d} avg {avg}¢/contract win {win}%")
# calibration: how good is the model vs Kalshi mid at predicting the result?
br=collections.defaultdict(lambda:[0,0.0,0.0])
