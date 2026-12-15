import json, itertools, collections
D=json.load(open('data.json'))
fee=lambda p:0.07*p*(1-p)
def f(x): return None if x in (None,'') else float(x)
def bars(m):
    out=[]
    for k in m['c']:
        yb=f(k['yes_bid'].get('close_dollars')); ya=f(k['yes_ask'].get('close_dollars'))
        ybl=f(k['yes_bid'].get('low_dollars')); yah=f(k['yes_ask'].get('high_dollars'))
        if yb is None or ya is None or ya<=0 or yb<0: continue
        out.append(dict(t=k['end_period_ts'],yb=yb,ya=ya,ybl=ybl if ybl is not None else yb,yah=yah if yah is not None else ya))
    return out
def run(P):
    trips=[]
    for tk,m in D.items():
        coin=tk.split('-')[0][2:].replace('15M','')
        if P['coins'] and coin not in P['coins']: continue
        b=bars(m)
        if len(b)<8: continue
        close=m['close']; res=m['result']
        pos=None; cool=-1
        for i,x in enumerate(b):
            left=(close-x['t'])/60
            sides={'yes':(x['yb'],x['ya'],x['ybl']),'no':(1-x['ya'],1-x['yb'],1-x['yah'])}
            if pos:
                s=pos['side']; bid,ask,worst=sides[s]
                # protector checks against the worst bid inside the minute
                cut=pos['e']*(1-P['cut']) if left>P['lateMin'] else pos['e']*(1-P['lateCut'])
                net=bid-pos['e']-fee(pos['e'])-fee(bid)
                hist=[ (b[j]['yb']+b[j]['ya'])/2 if s=='yes' else 1-(b[j]['yb']+b[j]['ya'])/2 for j in range(max(0,i-2),i+1)]
                hi,lo=max(hist),min(hist); pos['peak']=max(pos['peak'],bid)
                exitp=None
                if worst<=cut: exitp=max(worst,0.0)          # gapped through: fill at the worst
                elif net>=P['minNet'] and (pos['peak']-bid>=0.01 or bid>=hi-(hi-lo)*0.25): exitp=bid
                elif left<=P['flatMin']: exitp=bid
                if exitp is not None:
                    trips.append(dict(coin=coin,side=s,e=pos['e'],x=exitp,pnl=exitp-pos['e']-fee(pos['e'])-fee(exitp),left=left)); pos=None; cool=i+1
                continue
            if left<P['enterMin'] or i<3 or i<cool: continue
            for s in ('yes','no'):
                bid,ask,_=sides[s]
                mids=[ (b[j]['yb']+b[j]['ya'])/2 if s=='yes' else 1-(b[j]['yb']+b[j]['ya'])/2 for j in range(i-3,i+1)]
                hi,lo,mid=max(mids),min(mids),mids[-1]
                rng=hi-lo
                if not (P['minAsk']<=ask<=P['maxAsk']) or rng<max(0.06,ask*0.3): continue
                if mid<=lo+rng*0.4+0.005 and mid-min(mids[-2:])>=0.0 and mid>mids[-2]:
                    pos=dict(side=s,e=ask,peak=bid); break
        if pos:  # settled
            s=pos['side']; v=1.0 if (res=='yes')==(s=='yes') else 0.0
            trips.append(dict(coin=coin,side=s,e=pos['e'],x=v,pnl=v-pos['e']-fee(pos['e']),left=0))
    n=len(trips); 
    if not n: return dict(n=0)
    roi=sum(t['pnl'] for t in trips)/sum(t['e'] for t in trips)
    w=[t for t in trips if t['pnl']>0]
    return dict(n=n,win=round(len(w)/n*100),roi=round(roi*100,1),avgW=round(sum(t['pnl'] for t in w)/max(1,len(w))*100,1),avgL=round(sum(t['pnl'] for t in trips if t['pnl']<=0)/max(1,n-len(w))*100,1),settled=sum(1 for t in trips if t['left']==0),trips=trips)
base=dict(coins=None,minAsk=0.15,maxAsk=0.40,cut=0.40,lateCut=0.20,lateMin=5,flatMin=1.5,enterMin=2,minNet=0.01)
V={'now (current rules)':base,
 'BTC+ETH only':{**base,'coins':['BTC','ETH']},
 'enter ≥8m, flat by 4m':{**base,'enterMin':8,'flatMin':4},
 'entry 20-40¢, net ≥3¢':{**base,'minAsk':0.20,'minNet':0.03},
 'all three':{**base,'coins':['BTC','ETH'],'enterMin':8,'flatMin':4,'minAsk':0.20,'minNet':0.03},
 'all + tighter cut 25%':{**base,'coins':['BTC','ETH'],'enterMin':8,'flatMin':4,'minAsk':0.20,'minNet':0.03,'cut':0.25,'lateCut':0.15},
}
R={}
for k,P in V.items():
    r=run(P); R[k]=r; print(f"{k:26s} trips {r['n']:4d} win {r.get('win')}% roi/$ {r.get('roi')}% avgW {r.get('avgW')}¢ avgL {r.get('avgL')}¢ settled {r.get('settled')}")
r=R['now (current rules)']; byc=collections.defaultdict(lambda:[0,0.0,0.0])
for t in r['trips']: byc[t['coin']][0]+=1; byc[t['coin']][1]+=t['pnl']; byc[t['coin']][2]+=t['e']
print('by coin (now):',{k:(v[0],round(v[1]/v[2]*100,1)) for k,v in byc.items()})
