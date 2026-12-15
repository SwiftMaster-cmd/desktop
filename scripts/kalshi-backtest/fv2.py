import json, math, statistics
exec(open('fv.py').read().split('def sim(')[0])
def sim2(edgeMin, delay, half=None, exitMode='fair'):
    trips=[]; keys=sorted(D, key=lambda k: D[k]['close'])
    if half==1: keys=keys[:len(keys)//2]
    if half==2: keys=keys[len(keys)//2:]
    for tk in keys:
        m=D[tk]; coin=tk.split('-')[0][2:].replace('15M','')
        if coin not in ('BTC','ETH'): continue
        prod=coin+'-USD'; close=m['close']; s0=px(prod,close-900)
        if not s0: continue
        bars=[]
        for k in m['c']:
            yb=f(k['yes_bid'].get('close_dollars')); ya=f(k['yes_ask'].get('close_dollars'))
            if yb is None or ya is None or ya<=0: bars.append(None); continue
            bars.append((k['end_period_ts'],yb,ya))
        pos=None; pend=None
        for i,b in enumerate(bars):
            if not b: continue
            t,yb,ya=b; left=(close-t)/60; s=px(prod,t); sig=vol(prod,t)
            if not s or not sig: continue
            pf=Phi(math.log(s/s0)/(sig*math.sqrt(max(left,0.5))))
            if pend and i>=pend['at']:  # delayed fill at THIS bar's ask (worse or better than signal)
                ask= ya if pend['side']=='yes' else 1-yb
                if ask<=pend['lim']: pos=dict(side=pend['side'],e=ask)
                pend=None
            if pos:
                bid= yb if pos['side']=='yes' else 1-ya; fair= pf if pos['side']=='yes' else 1-pf
                if (exitMode=='fair' and bid>=fair-0.01) or left<=1.5:
                    trips.append(bid-pos['e']-fee(pos['e'])-fee(bid)); pos=None
                continue
            if pend or left<3 or left>13: continue
            for side,ask,fair in (('yes',ya,pf),('no',1-yb,1-pf)):
                if 0.1<=ask<=0.9 and fair-ask-fee(ask)>=edgeMin:
                    pend=dict(side=side,at=i+delay,lim=ask+0.03); break
        if pos:
            v=1.0 if (m['result']=='yes')==(pos['side']=='yes') else 0.0; trips.append(v-pos['e']-fee(pos['e']))
    n=len(trips); return f"n {n:3d} avg {round(sum(trips)/n*100,1) if n else '-'}¢ win {round(sum(1 for x in trips if x>0)/n*100) if n else '-'}%"
for e in (0.05,0.08,0.12):
    print(f"edge≥{int(e*100)}¢  no-delay {sim2(e,0)} | 1-min delay {sim2(e,1)} | delay H1 {sim2(e,1,1)} | delay H2 {sim2(e,1,2)}")
