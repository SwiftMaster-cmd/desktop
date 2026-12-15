# Exit-rule comparison for the fair-value trader: entries as in fv2 (edge ≥5¢ after fee, 1-minute fill delay),
# exits: A = current (sell at fair-1¢, protector, out 90s before close) vs B = expected-value rule
# (sell only when bid - fee ≥ fair + margin, otherwise hold to settlement).
import json, math, statistics, collections
exec(open('fv.py').read().split('def sim(')[0])
def run(exitRule, margin=0.0, edgeMin=0.05, shrink=1.0):
    trips=[]
    for tk in sorted(D, key=lambda k: D[k]['close']):
        m=D[tk]; coin=tk.split('-')[0][2:].replace('15M','')
        if coin not in ('BTC','ETH'): continue
        prod=coin+'-USD'; close=m['close']; s0=px(prod,close-900)
        if not s0: continue
        pos=None; pend=None
        for k in m['c']:
            yb=f(k['yes_bid'].get('close_dollars')); ya=f(k['yes_ask'].get('close_dollars')); t=k['end_period_ts']
            if yb is None or ya is None or ya<=0: continue
            left=(close-t)/60; s=px(prod,t); sig=vol(prod,t)
            if not s or not sig: continue
            pf=Phi(math.log(s/s0)/(sig*math.sqrt(max(left,0.25))))
            pf=0.5+(pf-0.5)*shrink
            if pend:
                ask= ya if pend['side']=='yes' else 1-yb
                if ask<=pend['lim']: pos=dict(side=pend['side'],e=ask)
                pend=None; continue
            if pos:
                bid= yb if pos['side']=='yes' else 1-ya; fair= pf if pos['side']=='yes' else 1-pf
                sell=None
                if exitRule=='A':
                    if left<=1.5: sell=bid if bid>=0.03 else None
                    elif bid>=fair-0.01 and bid-pos['e']-fee(pos['e'])-fee(bid)>0: sell=bid
                    elif bid<=pos['e']*0.6 or fair<=pos['e']-0.15: sell=bid
                    if left<=1.5 and sell is None: pos['hold']=True
                else:
                    if bid-fee(bid)>=fair+margin and bid>0: sell=bid
                if sell is not None:
                    trips.append(dict(e=pos['e'],x=sell,pnl=sell-pos['e']-fee(pos['e'])-fee(sell),settled=False)); pos=None
                continue
            if left<3 or left>13: continue
            for side,ask,fair in (('yes',ya,pf),('no',1-yb,1-pf)):
                if 0.15<=ask<=0.85 and fair-ask-fee(ask)>=edgeMin: pend=dict(side=side,lim=ask+0.03); break
        if pos:
            v=1.0 if (m['result']=='yes')==(pos['side']=='yes') else 0.0
            trips.append(dict(e=pos['e'],x=v,pnl=v-pos['e']-fee(pos['e']),settled=True))
    n=len(trips); p=[t['pnl'] for t in trips]
    wipe=sum(1 for t in trips if t['x']<=0.03)
    return f"n {n:3d} avg {sum(p)/n*100:5.1f}¢ sd {statistics.pstdev(p)*100:4.1f}¢ win {sum(1 for x in p if x>0)/n*100:3.0f}% held-to-result {sum(t['settled'] for t in trips)/n*100:3.0f}% wiped(≤3¢) {wipe/n*100:3.0f}% worst {min(p)*100:5.1f}¢"
print('A current exits          ', run('A'))
for mg in (0.0,0.01,0.02,0.04): print(f'B EV rule margin {int(mg*100)}¢     ', run('B',mg))
for sh in (0.8,0.9): print(f'B EV margin 2¢ shrink {sh}', run('B',0.02,shrink=sh))
