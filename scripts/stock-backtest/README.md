# Stock day-trading backtest

`python3 -I fetch.py START END SYM...` pulls Alpaca 1-minute SIP bars (paper keys read privately from ~/Vault). `python3 -I bt.py [key=value ...]` replays the owner's day-trading rules over a $100k account.

Rules tested (2026-12-14, owner's spec): 15-min opening-range breakout above VWAP; trailing lock (arm +2% big / +4% small, give back 0.5% / 1.5%); smart stop (below VWAP + lower highs + down ≥ ATR/3); hard stop −1.5% / −4%; up to 25% / 10% per position, whole account in use, cash reused after sells; stop new buys at +2% day, halt at −3%; flat by 15:50 ET. Slippage 0.02% big / 0.08% small each way.

Universe: 24 names (SPY QQQ AAPL MSFT NVDA AMZN META GOOGL TSLA AMD AVGO JPM PLTR SOFI HOOD COIN MARA RIOT RIVN LCID AFRM UPST SMCI IONQ), 264 trading days 2025-11-24 → 2026-12-11. SPY buy-and-hold: +7.6%.

| Variant | Year | 1st half | 2nd half | Trades | Win % | +2% days |
|---|---|---|---|---|---|---|
| Owner rules as specified | −35.2% | −7.4% | −30.1% | 2541 | 42 | 11 |
| No smart stop | −37.1% | −6.0% | −33.1% | 2155 | 45 | 12 |
| + only "in play" (opening volume ≥2× normal) | −3.5% | +1.4% | −4.9% | 187 | 48 | 0 |
| + 5-min opening range | −1.1% | −0.8% | −0.3% | 218 | 48 | 0 |
| + re-entry allowed | +0.8% | +1.7% | −0.9% | 301 | 50 | 0 |

Findings: plain breakouts lose to costs and whipsaw, mostly on small/fast names. Trailing exits made money (+$67k, 100% wins); the smart stop sold 913 times at −1.75% avg (−$159k). Filtering to stocks in play removes most losses but leaves ~0%, below SPY hold. No variant reached a +2% day.
