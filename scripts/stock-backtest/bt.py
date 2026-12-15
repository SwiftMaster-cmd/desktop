# Intraday backtest of the owner's stock day-trading rules on Alpaca 1-minute SIP bars.
# Entry: 15-min opening-range breakout above VWAP (9:45-15:00 ET), next-minute fill.
# Exits: trailing lock (arm/giveback), smart stop (below VWAP + lower highs + down >= ATR/3), hard stop, flat 15:50.
# Portfolio: whole account, per-position caps, cash reused when positions sell; day lock at +2%, halt at -3%.
import json, glob, os, sys, math
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from collections import defaultdict
ET = ZoneInfo('America/New_York')
P = dict(arm=(2.0, 4.0), gb=(0.5, 1.5), hard=(1.5, 4.0), cap=(25, 10), slip=(0.02, 0.08), small_atr=3.5,
         lock=2.0, halt=3.0, smart=True, rvol=0.0, reentry=False, orb=15)
for a in sys.argv[1:]:
    k, v = a.split('=')
    P[k] = (v not in ('False', '0')) if isinstance(P[k], bool) else tuple(map(float, v.split(','))) if isinstance(P[k], tuple) else type(P[k])(v)
cache = 'bars.pkl'
import pickle
if os.path.exists(cache): bars, daily = pickle.load(open(cache, 'rb'))
else:
    bars, daily = defaultdict(dict), defaultdict(dict)   # bars[date][sym] = list of (minute, o,h,l,c,v); daily[sym][date]=(h,l,c,vol15)
    for f in sorted(glob.glob('data/*.json')):
        s = os.path.basename(f)[:-5]; per = defaultdict(list)
        for t, o, h, l, c, v, vw in json.load(open(f)):
            d = datetime.fromisoformat(t.replace('Z', '+00:00')).astimezone(ET); m = d.hour * 60 + d.minute
            if 570 <= m < 960: per[d.date().isoformat()].append((m, o, h, l, c, v))
        for day, rows in per.items():
            if len(rows) < 300: continue
            bars[day][s] = rows
            daily[s][day] = (max(r[2] for r in rows), min(r[3] for r in rows), rows[-1][4], sum(r[5] for r in rows if r[0] < 585))
    pickle.dump((dict(bars), dict(daily)), open(cache, 'wb'))
days = sorted(bars)
def atr_pct(s, day):
    ds = [d for d in sorted(daily[s]) if d < day][-15:]
    if len(ds) < 15: return None
    trs = [max(daily[s][b][0], daily[s][a][2]) - min(daily[s][b][1], daily[s][a][2]) for a, b in zip(ds, ds[1:])]
    return 100 * sum(trs) / len(trs) / daily[s][ds[-1]][2]
def rvol(s, day):
    ds = [d for d in sorted(daily[s]) if d < day][-20:]
    if len(ds) < 10 or day not in daily[s]: return 0
    avg = sum(daily[s][d][3] for d in ds) / len(ds)
    return daily[s][day][3] / avg if avg else 0
eq = 100000.0; curve = []; trades = []
for day in days:
    if day < days[0] or not any(atr_pct(s, day) for s in bars[day]): continue
    start = eq; cash = eq; pos = {}; done = set(); locked = halted = False
    info = {}
    for s, rows in bars[day].items():
        a = atr_pct(s, day)
        if a is None: continue
        k = 1 if a >= P['small_atr'] else 0
        if P['rvol'] and rvol(s, day) < P['rvol']: continue
        orb = [r for r in rows if r[0] < 570 + P['orb']]
        if not orb: continue
        info[s] = dict(k=k, atr=a, orh=max(r[2] for r in orb), idx={r[0]: r for r in rows}, pv=0.0, vv=0.0, hist=[])
    for m in range(570, 960):
        # update VWAP + history
        for s, I in info.items():
            r = I['idx'].get(m)
            I['cur'] = r
            if r: I['pv'] += (r[2] + r[3] + r[4]) / 3 * r[5]; I['vv'] += r[5]; I['hist'].append(r)
        # exits
        for s in list(pos):
            p = pos[s]; I = info[s]; r = I['cur']
            if not r: continue
            k = I['k']; o, h, l, c = r[1:5]; ex = None; why = ''
            hard = p['px'] * (1 - P['hard'][k] / 100)
            if p['pending']:  # bought at this bar's open
                p['pending'] = False
            if l <= hard: ex, why = min(o, hard), 'hard'
            else:
                if h >= p['px'] * (1 + P['arm'][k] / 100): p['armed'] = True
                p['peak'] = max(p['peak'], h)
                tr = p['peak'] * (1 - P['gb'][k] / 100)
                if p['armed'] and l <= tr: ex, why = min(o, tr), 'trail'
                elif P['smart'] and m - p['m'] >= 10:
                    vw = I['pv'] / I['vv'] if I['vv'] else c; hs = I['hist']
                    if c < vw and len(hs) >= 10 and max(x[2] for x in hs[-5:]) < max(x[2] for x in hs[-10:-5]) and c <= p['px'] * (1 - I['atr'] / 300):
                        ex, why = c, 'smart'
                if not ex and m >= 950: ex, why = c, 'close'
            if ex:
                fill = ex * (1 - P['slip'][k] / 100); cash += p['q'] * fill
                trades.append(dict(day=day, s=s, k=k, ret=fill / p['px'] - 1, pnl=p['q'] * (fill - p['px']), why=why, held=m - p['m']))
                del pos[s]
        # day lock / halt (mark to market)
        val = cash + sum(p['q'] * (info[s]['cur'][4] if info[s]['cur'] else p['px']) for s, p in pos.items())
        dpct = 100 * (val / start - 1)
        if dpct >= P['lock']: locked = True
        if dpct <= -P['halt'] and not halted:
            halted = True
            for s, p in list(pos.items()):
                r = info[s]['cur']; c = r[4] if r else p['px']; fill = c * (1 - P['slip'][info[s]['k']] / 100); cash += p['q'] * fill
                trades.append(dict(day=day, s=s, k=info[s]['k'], ret=fill / p['px'] - 1, pnl=p['q'] * (fill - p['px']), why='halt', held=m - p['m'])); del pos[s]
        # entries (signal on this bar's close, fill next bar open)
        if locked or halted or m < 570 + P['orb'] or m >= 900: continue
        sig = []
        for s, I in info.items():
            r = I['cur']
            if not r or s in pos or (s in done and not P['reentry']): continue
            vw = I['pv'] / I['vv'] if I['vv'] else r[4]
            if r[4] > I['orh'] and r[4] > vw: sig.append((I['atr'], s))
        for _, s in sorted(sig, reverse=True):
            I = info[s]; nx = I['idx'].get(m + 1)
            if not nx: continue
            px = nx[1] * (1 + P['slip'][I['k']] / 100)
            usd = min(start * P['cap'][I['k']] / 100, cash)
            if usd < 100: break
            q = usd / px; cash -= q * px; done.add(s)
            pos[s] = dict(q=q, px=px, peak=px, armed=False, m=m + 1, pending=True)
    eq = cash; curve.append((day, 100 * (eq / start - 1)))
# report
n = len(curve); tot = 100 * (eq / 100000 - 1)
dr = [x for _, x in curve]
def stats(ts):
    if not ts: return {}
    w = [t for t in ts if t['pnl'] > 0]; l = [t for t in ts if t['pnl'] <= 0]
    return dict(n=len(ts), win=round(100 * len(w) / len(ts)), avgW=round(100 * sum(t['ret'] for t in w) / max(1, len(w)), 2), avgL=round(100 * sum(t['ret'] for t in l) / max(1, len(l)), 2), pnl=round(sum(t['pnl'] for t in ts)))
half = n // 2
def comp(xs): return round(100 * (math.prod(1 + x / 100 for x in xs) - 1), 1)
spy = bars and [d for d in days if 'SPY' in bars[d]]
out = dict(params={k: v for k, v in P.items()}, days=n, start=curve[0][0], end=curve[-1][0], total_pct=round(tot, 1), first_half=comp(dr[:half]), second_half=comp(dr[half:]),
           avg_day=round(sum(dr) / n, 3), up_days=sum(x > 0 for x in dr), down_days=sum(x < 0 for x in dr), days_ge2=sum(x >= 2 for x in dr), worst_day=round(min(dr), 2), best_day=round(max(dr), 2),
           spy_hold=round(100 * (bars[spy[-1]]['SPY'][-1][4] / bars[curve[0][0]]['SPY'][0][1] - 1), 1),
           all=stats(trades), big=stats([t for t in trades if t['k'] == 0]), small=stats([t for t in trades if t['k'] == 1]),
           exits={w: stats([t for t in trades if t['why'] == w]) for w in ('trail', 'smart', 'hard', 'close', 'halt')},
           monthly={})
for d, x in curve: out['monthly'].setdefault(d[:7], []).append(x)
out['monthly'] = {k: comp(v) for k, v in out['monthly'].items()}
print(json.dumps(out))
