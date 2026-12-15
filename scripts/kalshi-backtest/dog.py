# Owner's follow-up (2026-12-14): favor cheap sides (~30c): lose more often, win ~3x. Same harness as fav.py.
exec(open('fav.py').read().split("for coins,name in")[0])
for coins,name in ((('BTC','ETH'),'BTC+ETH'),(None,'all 7 coins')):
    print('==',name)
    for at in (5,8,10):
        for lo,hi in ((0.25,0.35),(0.15,0.25),(0.35,0.45)):
            print(f' {at}m {int(lo*100)}-{int(hi*100)}¢ hold     ', run(coins,lo,hi,at=at))
            for s in (0.05,0.10): print(f' {at}m {int(lo*100)}-{int(hi*100)}¢ stop -{int(s*100)}¢', run(coins,lo,hi,at=at,stop=s))
