# Owner's idea (2026-12-14): a ~30c side is worth more when its 15-min market has been swinging. Split cheap-side bets
# (25-35c, entered 4-9 min left, 5c stop else hold) by how much the YES price moved earlier in the window.
import json, statistics
exec(open('fav.py').read().split('def run(')[0])
bets=[]
for tk in sorted(D, key=lambda k: D[k]['close']):
    m=D[tk]; coin=tk.split('-')[0][2:].replace('15M',''); close=m['close']
    cs=[k for k in m['c'] if f(k['yes_bid'].get('close_dollars')) is not None and f(k['yes_ask'].get('close_dollars'))]
    mids=[]; pos=None; pend=None; meta=None
    for k in cs:
        t=k['end_period_ts']; left=(close-t)/60; yb=f(k['yes_bid']['close_dollars']); ya=f(k['yes_ask']['close_dollars'])
        if pend:
            ask= ya if pend=='yes' else 1-yb
            if 0.25<=ask<=0.38: pos=dict(side=pend,e=ask)
            pend=None; continue
        if pos:
            bid= yb if pos['side']=='yes' else 1-ya
            if bid<=pos['e']-0.05 and left>0.5: bets.append(dict(meta, pnl=bid-pos['e']-fee(pos['e'])-fee(bid), won=False)); pos=None; break
            continue
        mids.append((yb+ya)/2)
        if 4<=left<=9 and len(mids)>=4:
            for side,ask in (('yes',ya),('no',1-yb)):
                if 0.25<=ask<=0.35:
                    rng=max(mids)-min(mids); cross=sum(1 for a,b in zip(mids,mids[1:]) if (a-0.5)*(b-0.5)<0)
                    flips=sum(1 for a,b,c2 in zip(mids,mids[1:],mids[2:]) if (b-a)*(c2-b)<0 and abs(c2-b)>=0.03)
                    meta=dict(coin=coin,left=round(left),rng=rng,cross=cross,flips=flips); pend=side; break
            if pend: continue
    if pos:
        v=1.0 if (m['result']=='yes')==(pos['side']=='yes') else 0.0
        bets.append(dict(meta, pnl=v-pos['e']-fee(pos['e']), won=v==1.0))
print('all bets', len(bets), 'avg', round(100*statistics.mean(b['pnl'] for b in bets),1),'¢ won',round(100*sum(b['won'] for b in bets)/len(bets)),'%')
def split(key, cuts, label):
    print('==',label)
    for lo,hi in cuts:
        g=[b for b in bets if lo<=b[key]<hi]
        if len(g)<5: print(f'  {lo}-{hi}: n {len(g)}'); continue
        h=len(g)//2; p=[b['pnl'] for b in g]
        print(f'  {lo}-{hi}: n {len(g):3d} won {100*sum(b["won"] for b in g)/len(g):3.0f}% avg {100*statistics.mean(p):+5.1f}¢  H1 {100*statistics.mean(p[:h]):+5.1f} H2 {100*statistics.mean(p[h:]):+5.1f}')
split('rng',[(0,0.2),(0.2,0.35),(0.35,0.5),(0.5,1.1)],'price range so far in the window (¢/100)')
split('cross',[(0,1),(1,2),(2,4),(4,99)],'times the price crossed 50¢')
split('flips',[(0,1),(1,3),(3,6),(6,99)],'direction reversals of 3¢+')
