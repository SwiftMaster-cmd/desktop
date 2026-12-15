# Owner's idea (2026-12-14): ~5 min before a 15-min crypto market closes, buy the favorite (~65-85c); protect on a slight loss, else hold.
# Entry at the next minute's ask (1-min delay). Exits: hold to result, or stop when bid <= entry - S (sold at that bid).
import json, math, statistics, sys
exec(open('fv.py').read().split('def sim(')[0])
def run(coins, lo, hi, at=5.0, stop=None, fairgate=None):
    trips=[]
    for tk in sorted(D, key=lambda k: D[k]['close']):
        m=D[tk]; coin=tk.split('-')[0][2:].replace('15M','')
        if coins and coin not in coins: continue
        close=m['close']; cs=[k for k in m['c'] if f(k['yes_bid'].get('close_dollars')) is not None and f(k['yes_ask'].get('close_dollars'))]
        pos=None; pend=None
        for k in cs:
            t=k['end_period_ts']; left=(close-t)/60; yb=f(k['yes_bid']['close_dollars']); ya=f(k['yes_ask']['close_dollars'])
            if pend:
                ask= ya if pend=='yes' else 1-yb
                if lo<=ask<=hi+0.03: pos=dict(side=pend,e=ask)
                pend=None; continue
            if pos:
                bid= yb if pos['side']=='yes' else 1-ya
                if stop is not None and bid<=pos['e']-stop and left>0.5:
                    trips.append(dict(c=coin,e=pos['e'],x=bid,pnl=bid-pos['e']-fee(pos['e'])-fee(bid),st=True)); pos=None; break
                continue
            if pos is None and left<=at and left>at-2.5:
                for side,ask in (('yes',ya),('no',1-yb)):
                    if lo<=ask<=hi: pend=side; break
                if pend is None: break
        if pos:
            v=1.0 if (m['result']=='yes')==(pos['side']=='yes') else 0.0
            trips.append(dict(c=coin,e=pos['e'],x=v,pnl=v-pos['e']-fee(pos['e']),st=False))
    if len(trips)<4: return f'n {len(trips)}'
    n=len(trips); p=[t['pnl'] for t in trips]; h=n//2
    won=sum(1 for t in trips if t['x']>=0.99)
    avgE=sum(t['e'] for t in trips)/n
    return f"n {n:3d} avgPrice {avgE*100:4.1f}¢ wonResult {won/n*100:3.0f}% stopped {sum(t['st'] for t in trips)/n*100:3.0f}% avg {sum(p)/n*100:5.1f}¢/contract  per$ {sum(p)/sum(t['e'] for t in trips)*100:5.1f}%  H1 {sum(p[:h])/h*100:5.1f}¢ H2 {sum(p[h:])/(n-h)*100:5.1f}¢"
for coins,name in ((('BTC',),'BTC'),(('BTC','ETH'),'BTC+ETH'),(None,'all 7 coins')):
    print('==',name)
    for lo,hi in ((0.65,0.80),(0.70,0.76),(0.80,0.90),(0.55,0.65)):
        print(f' {int(lo*100)}-{int(hi*100)}¢ hold      ', run(coins,lo,hi))
        for s in (0.05,0.10,0.20): print(f' {int(lo*100)}-{int(hi*100)}¢ stop -{int(s*100)}¢ ', run(coins,lo,hi,stop=s))
print('== timing, BTC+ETH 65-80¢ hold')
for at in (3,5,8,10): print(f' {at} min left', run(('BTC','ETH'),0.65,0.80,at=at))
