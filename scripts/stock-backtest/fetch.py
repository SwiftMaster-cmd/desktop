# 1-minute bars from Alpaca market data (paper keys read privately from ~/Vault; never printed).
# Usage: python3 -I fetch.py START END SYM... -> data/SYM.json  [[t, o, h, l, c, v, vw], ...] regular+extended as returned
import json, os, sys, time, urllib.request, urllib.parse
env = {}
for line in open(os.path.expanduser('~/Vault/alpaca-paper.env')):
    if '=' in line and not line.strip().startswith('#'):
        k, v = line.strip().split('=', 1); env[k.strip()] = v.strip().strip('"\'')
H = {'APCA-API-KEY-ID': env['ALPACA_PAPER_KEY_ID'], 'APCA-API-SECRET-KEY': env['ALPACA_PAPER_SECRET']}
start, end, syms = sys.argv[1], sys.argv[2], sys.argv[3:]
os.makedirs('data', exist_ok=True)
for s in syms:
    rows, tok = [], None
    while True:
        q = {'timeframe': '1Min', 'start': start, 'end': end, 'limit': 10000, 'feed': 'sip', 'adjustment': 'all'}
        if tok: q['page_token'] = tok
        for attempt in range(5):
            try:
                r = json.load(urllib.request.urlopen(urllib.request.Request(f'https://data.alpaca.markets/v2/stocks/{s}/bars?' + urllib.parse.urlencode(q), headers=H), timeout=60)); break
            except Exception as e:
                if attempt == 4: raise
                time.sleep(3 * (attempt + 1))
        rows += [[b['t'], b['o'], b['h'], b['l'], b['c'], b['v'], b.get('vw')] for b in (r.get('bars') or [])]
        tok = r.get('next_page_token')
        if not tok: break
    json.dump(rows, open(f'data/{s}.json', 'w')); print(s, len(rows), rows[0][0] if rows else '-', flush=True)
