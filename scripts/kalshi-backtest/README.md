# Kalshi 15-minute crypto backtest (2026-12-14)

Run in this folder: `python3 fetch.py` (Kalshi 1-min candlesticks for ~30h of settled KX*15M markets → data.json),
`python3 spot.py` (Coinbase 1-min BTC/ETH → spot.json), then `python3 bt.py` (dip/trend swing rules) and `python3 fv2.py`
(fair-value model with a 1-minute fill delay, split halves). data.json/spot.json are not committed.

Results on 840 markets (Dec 13–14): dip-buying −20…−32% per $; trend-following −18…−32%; fair-value BTC+ETH with
edge ≥5¢ after fee, entering 3–13 min before close and selling when bid reaches fair: +6.0¢/contract (H1 +3.4¢, H2 +8.6¢),
41% of trips positive. Limits: 1-minute bars, Coinbase spot instead of CF Benchmarks BRTI, fills assumed at the quoted ask/bid.

## Exit rules (fv3.py, same data)
| exit | avg/trade | ends ≤3¢ | held to result |
|---|---|---|---|
| sell at fair + fixed protector (−15¢ model / −40%) | −0.2¢ | 6% | 2% |
| sell at fair, out 90s before close | +4.0¢ | 33% | 28% |
| expected value only (hold unless bid−fee ≥ fair+2¢) | +3.4¢ | 48% | 63% |
| **risk-adjusted: sell when bid−fee ≥ fair − λ·fair·(1−fair), λ=0.7** | **+4.1¢** (H1 +3.1, H2 +5.1) | **19%** | 23% |
| same, λ=1.0 | +3.3¢ | 10% | 13% |
The fixed protector cut positions that later recovered; the risk-adjusted rule cuts losers only when the bid beats their risk-weighted value.
