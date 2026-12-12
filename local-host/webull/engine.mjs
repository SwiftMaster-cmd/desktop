import { mkdir, open, readFile, rename, unlink, access } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { validateRules } from '../alpaca/engine.mjs';
import { normalizeBalance, normalizePositions, flattenOrders } from './reports.mjs';

const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const finite = x => (typeof x === 'number' || typeof x === 'string' && x.trim() !== '') && Number.isFinite(Number(x));
const positive = x => finite(x) && Number(x) > 0;
const cents = x => Math.round(Number(x) * 100);
const terminal = new Set(['filled','canceled','expired','rejected']);
const date = x => new Intl.DateTimeFormat('en-CA', {timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(x));
const exists = async file => access(file).then(()=>true, e=>{if(e.code==='ENOENT')return false;throw e;});
async function write(file, value) {
  const tmp = file+'.'+randomUUID()+'.tmp', h = await open(tmp,'wx',0o600);
  try {await h.writeFile(JSON.stringify(value,null,2)+'\n');await h.sync();}finally{await h.close();}
  await rename(tmp,file);const d=await open(join(file,'..'),'r');try{await d.sync();}finally{await d.close();}
}
async function lock(dir, fn) {
  const fd=await open(join(dir,'execution.lock'),'a',0o600);
  try {await new Promise((resolve,reject)=>{const p=spawn('/usr/bin/flock',['--exclusive','--wait','30','3'],{stdio:['ignore','ignore','ignore',fd.fd]});p.once('error',()=>reject(Error('Trading lock unavailable.')));p.once('exit',c=>c===0?resolve():reject(Error('Trading busy; retry the same request identity.')));});return await fn();}finally{await fd.close();}
}
function clockIssue(c, now) {
  const at=Date.parse(c?.timestamp), close=Date.parse(c?.next_close);
  return c?.is_open!==true || !Number.isFinite(at) || !Number.isFinite(close) || at>now+5000 || now-at>60_000 || close<=at || close<=now ? 'The verified US market clock is closed, stale or unavailable.' : null;
}
function checkedOrder(raw, id, expected) {
  const orders=flattenOrders(raw), matches=orders.filter(o=>o.clientOrderId===id);
  if(raw?.combo_type!=='NORMAL'||orders.length!==1||matches.length!==1)throw Error('The broker did not return one ordinary equity order.');
  const o=matches[0];
  if(!o.id || o.assetClass!=='EQUITY' || !['buy','sell'].includes(o.side) || !o.symbol || o.status==='unknown' || !finite(o.filledQty) || o.filledQty<0 || o.filledQty>0&&!positive(o.avgFillPrice) || ['filled','partially_filled'].includes(o.status)&&!positive(o.filledQty)
    || expected && (o.side!==expected.side||o.symbol!==expected.symbol||expected.payload?.entrust_type==='QTY'&&o.qty!==Number(expected.payload.quantity)))throw Error('Broker order identity, status or fill values could not be verified.');
  return o;
}
async function pages(client, method, accountId, query={}) {
  const rows=[], keys=new Set(), ids=new Set();let key;
  for(let i=0;i<100;i++) {
    const data=await client[method](accountId,{...query,...(key?{pagination_key:key}:{})});
    if(!data || !Array.isArray(data.data))throw Error('Webull order pagination is malformed.');
    for(const o of flattenOrders(data)) {if(!o.id||ids.has(o.id)||o.status==='unknown')throw Error('Webull order history is duplicated or unrecognized.');ids.add(o.id);rows.push(o);}
    key=data.pagination_key;if(!key)return rows;
    if(typeof key!=='string'||keys.has(key))throw Error('Webull order pagination repeated.');keys.add(key);
  }
  throw Error('Webull order history exceeded its safe page bound.');
}

export async function createWebullEngine({client,accountId,loadRules,stateDir,clock,now=()=>Date.now()}={}) {
  if(!client||!['live','paper'].includes(client.mode)||typeof accountId!=='string'||!accountId||typeof loadRules!=='function'||typeof stateDir!=='string'||typeof clock!=='function')throw Error('Webull account and verified market clock are required.');
  await mkdir(stateDir,{recursive:true,mode:0o700});const file=join(stateDir,'engine.json'),marker=join(stateDir,'initialized.json'),stop=join(stateDir,'STOPPED');
  const rules=async()=>{const r=validateRules(await loadRules());if(r.mode!==client.mode)throw Error('Webull policy and connection modes disagree.');return r;};
  async function load(){let s;try{s=JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT'||await exists(marker))throw Error('Webull intent history is missing or corrupt.');s={schema:1,mode:client.mode,accountId,intents:{}};}
    if(s.schema!==1||s.mode!==client.mode||s.accountId!==accountId||!s.intents||typeof s.intents!=='object'||Array.isArray(s.intents)||Object.keys(s.intents).length>10000)throw Error('Webull state belongs to another account or is invalid.');
    for(const [id,i]of Object.entries(s.intents))if(!i||i.requestId!==id||!['prepared','unknown','submitted','terminal','rejected'].includes(i.state)||!/^wb[a-f0-9]{30}$/.test(i.clientOrderId??'')||!/^[a-f0-9]{64}$/.test(i.fingerprint??'')||!['buy','sell'].includes(i.side)||!/^[A-Z][A-Z0-9.-]{0,11}$/.test(i.symbol??'')||!Number.isFinite(Date.parse(i.createdAt))||i.payload?.client_order_id!==i.clientOrderId||i.payload?.symbol!==i.symbol||i.payload?.side!==i.side.toUpperCase())throw Error('Webull intent state is invalid.');
    const record=v=>v&&typeof v==='object'&&!Array.isArray(v),counts=v=>record(v)&&Object.values(v).every(n=>finite(n)&&n>=0);
    if(s.ledger&&(!/^\d{4}-\d{2}-\d{2}$/.test(s.ledger.day??'')||!record(s.ledger.shares)||s.ledger.cash&&(!Number.isSafeInteger(s.ledger.cash.remainingCents)||s.ledger.cash.remainingCents<0||!counts(s.ledger.cash.accounted))||Object.values(s.ledger.shares).some(x=>!x||!finite(x.remainingQty)||x.remainingQty<0||!Array.isArray(x.baselineBuyIds)||!counts(x.buys)||!counts(x.sells))))throw Error('Webull cash or share reconciliation state is invalid.');return s;}
  const save=async s=>{await write(file,s);if(!await exists(marker))await write(marker,{schema:1,accountId,mode:client.mode});};
  function applyLedger(s) {
    if(s.ledger?.day!==date(now()))return;
    for(const i of Object.values(s.intents)) {
      const o=i.order;if(!o)continue;
      const filledToday=positive(o.filledQty)&&Number.isFinite(Date.parse(o.filledAt))&&date(o.filledAt)===s.ledger.day;
      if(s.ledger.cash&&(filledToday||i.state==='submitted'||i.state==='terminal'&&date(i.createdAt)===s.ledger.day)) {
        if(i.side==='buy'&&filledToday&&!positive(o.avgFillPrice))throw Error('Local cash debit cannot be reconciled.');
        // Reserve previewed fees even for an acknowledged pending order. A later
        // rejection/cancel does not credit this conservative ceiling intraday.
        const knownFees=Math.max(Number(i.feeReserve??0),finite(o.fees)?Number(o.fees):0,0)+Math.max(finite(o.commission)?Number(o.commission):0,0);
        const cost=Math.ceil(((i.side==='buy'&&filledToday?o.filledQty*o.avgFillPrice:0)+knownFees)*100-1e-7),prior=s.ledger.cash.accounted[i.clientOrderId]??0;
        if(!Number.isSafeInteger(cost))throw Error('Local cash debit is invalid.');
        s.ledger.cash.remainingCents=Math.max(0,s.ledger.cash.remainingCents-Math.max(0,cost-prior));s.ledger.cash.accounted[i.clientOrderId]=Math.max(prior,cost);
      }
      if(!filledToday)continue;
      const sh=s.ledger.shares[i.symbol];if(!sh)continue;
      if(i.side==='sell') {const prior=sh.sells[i.clientOrderId]??0;sh.remainingQty=Math.max(0,sh.remainingQty-Math.max(0,o.filledQty-prior));sh.sells[i.clientOrderId]=Math.max(prior,o.filledQty);}
      else if(!sh.baselineBuyIds.includes(i.clientOrderId)) {const prior=sh.buys[i.clientOrderId]??0;sh.remainingQty+=Math.max(0,o.filledQty-prior);sh.buys[i.clientOrderId]=Math.max(prior,o.filledQty);}
    }
  }
  function currentLedger(s) {
    if(s.ledger?.day!==date(now()))s.ledger={day:date(now()),cash:null,shares:{}};
    return s.ledger;
  }
  function spendable(s,b,reserved) {
    if(!finite(b.settledCash)||b.settledCash<0)return -Infinity;
    const l=currentLedger(s);
    if(!l.cash)l.cash={remainingCents:Math.floor(b.settledCash*100+1e-7),accounted:{}};
    applyLedger(s);l.cash.remainingCents=Math.min(l.cash.remainingCents,Math.floor(b.settledCash*100+1e-7));
    // Intraday sales and deposits never replenish this ceiling. Fresh next-day
    // settled cash can establish a new ceiling only during a verified open session.
    return cashAvailable({...b,settledCash:Math.min(b.settledCash,l.cash.remainingCents/100)},reserved);
  }
  function saleable(s,positions,orders,symbol) {
    const ordinary=freeShares(positions,orders,symbol),p=positions.find(p=>p.symbol===symbol);
    if(!finite(ordinary)||ordinary<=0)return ordinary;
    const l=currentLedger(s);
    if(!l.shares[symbol])l.shares[symbol]={remainingQty:p.qty,baselineBuyIds:Object.values(s.intents).filter(i=>i.side==='buy'&&i.symbol===symbol).map(i=>i.clientOrderId),buys:{},sells:{}};
    applyLedger(s);const sh=l.shares[symbol];sh.remainingQty=Math.min(sh.remainingQty,p.qty);
    return Math.min(ordinary,sh.remainingQty);
  }
  async function sync(s){for(const i of Object.values(s.intents)){if(['terminal','rejected'].includes(i.state))continue;try{i.order=checkedOrder(await client.orderDetail(accountId,i.clientOrderId),i.clientOrderId,i);i.state=terminal.has(i.order.status)?'terminal':'submitted';}catch{i.state='unknown';}}applyLedger(s);await save(s);}
  async function budget(s){
    // Orders are filtered by placement time, not execution time. Query all
    // available history so an old GTC filled this week cannot escape the cap.
    // Entire cumulative fills are conservatively charged to their latest fill date.
    const today=date(now()),m=new Date(today+'T12:00:00Z');m.setUTCDate(m.getUTCDate()-((m.getUTCDay()+6)%7));const week=m.toISOString().slice(0,10);
    const [opened,recent]=await Promise.all([pages(client,'openOrders',accountId),pages(client,'orderHistory',accountId,{start_time:'2018-05-21T00:00:00.000Z',end_time:new Date(now()).toISOString()})]);
    const all=new Map();let daily=0,weekly=0,reserved=0;
    for(const o of [...Object.values(s.intents).map(i=>i.order).filter(Boolean),...recent,...opened]){
      const old=all.get(o.id);
      if(old&&(old.side!==o.side||old.symbol!==o.symbol||old.clientOrderId!==o.clientOrderId))throw Error('Conflicting Webull order identities.');
      // Concurrent history/open reads may straddle a fill. Never replace a larger
      // cumulative fill with a smaller one or discard an observed live reservation.
      const chosen=old&&Number(old.filledQty)>Number(o.filledQty)?old:o;
      all.set(o.id,{...chosen,qty:old&&finite(old.qty)&&finite(o.qty)?Math.max(old.qty,o.qty):chosen.qty,status:old&&!terminal.has(old.status)?old.status:!terminal.has(o.status)?o.status:chosen.status});
    }
    for(const o of all.values()){
      if(o.assetClass!=='EQUITY'||!['buy','sell'].includes(o.side))throw Error('Non-equity or short account exposure requires review before stock automation.');
      if(!finite(o.filledQty)||o.filledQty<0||['filled','partially_filled'].includes(o.status)&&!positive(o.filledQty))throw Error('Unverifiable order fills.');
      if(o.side==='buy'&&o.filledQty>0){if(!positive(o.avgFillPrice)||!Number.isFinite(Date.parse(o.filledAt))||Date.parse(o.filledAt)>now()+5000)throw Error('Fill costs or dates are unavailable; automated spending is blocked.');const d=date(o.filledAt),cost=Math.ceil(o.filledQty*o.avgFillPrice*100-1e-7);if(!Number.isSafeInteger(cost))throw Error('Order fill cost is outside the supported range.');if(d===today)daily+=cost;if(d>=week&&d<=today)weekly+=cost;}
      if(o.side==='buy'&&!terminal.has(o.status)){let cost;const local=Object.values(s.intents).find(i=>i.clientOrderId===o.clientOrderId);
        if(positive(o.notional))cost=cents(o.notional);else if(positive(local?.payload?.total_cash_amount))cost=cents(local.payload.total_cash_amount);else if(positive(o.qty)&&positive(o.limitPrice))cost=Math.ceil(o.qty*o.limitPrice*100-1e-7);else throw Error('An open buy has unbounded exposure.');reserved+=Math.max(0,cost-Math.floor((o.filledQty??0)*(o.avgFillPrice??0)*100+1e-7));}
    }
    return{day:(daily+reserved)/100,week:(weekly+reserved)/100,reserved:reserved/100,openOrders:[...all.values()].filter(o=>!terminal.has(o.status))};
  }
  async function submit(input={}){return lock(stateDir,async()=>{
    const r=await rules(),fingerprintPolicy=hash(r),s=await load(),reasons=[];
    const side=input.side,symbol=String(input.symbol??'').toUpperCase(),id=String(input.requestId??(input.dryRun?'preview':''));
    if(!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id))reasons.push('A stable request identity is required.');
    if(!['buy','sell'].includes(side)||!/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol)||!r.allowedSymbols.includes(symbol))reasons.push('Choose an allowed buy/sell stock or ETF.');
    if(!r.approved)reasons.push('Webull trading rules have not been approved.');if(await exists(stop))reasons.push('The Webull stop switch is on.');
    if(side==='buy'&&(!positive(input.usd)||!/^\d+(?:\.\d{1,2})?$/.test(String(input.usd))||!Number.isSafeInteger(cents(input.usd))))reasons.push('Buy budget must be a positive cent amount.');
    if(side==='sell'&&input.qty!=='all'&&(!positive(input.qty)||!/^\d+(?:\.\d{1,9})?$/.test(String(input.qty))))reasons.push('Sell quantity must be positive.');
    if(side==='sell'&&input.owner!==true&&(!r.sell.allowed||symbol===r.core))reasons.push('This sale requires an explicit owner command.');
    if(reasons.length)return{ok:false,state:'blocked',reasons};
    const fp=hash({mode:client.mode,accountId,side,symbol,usd:input.usd??null,qty:input.qty??null,owner:input.owner===true});
    if(Object.hasOwn(s.intents,id)&&s.intents[id].fingerprint!==fp)return{ok:false,state:'conflict',reasons:['Request identity already belongs to another order.']};
    await sync(s);if(Object.hasOwn(s.intents,id)){const i=s.intents[id];return{...i,ok:i.state==='submitted'||i.state==='terminal'&&i.order?.status==='filled',replayed:true};}
    if(Object.values(s.intents).some(i=>['unknown','prepared'].includes(i.state)))return{ok:false,state:'blocked',reasons:['An earlier Webull order is unconfirmed; reconcile it first.']};
    const profileQuote=async()=>{const profiles=await client.instruments([symbol]),asset=profiles?.data?.find(a=>a.symbol===symbol);return {profiles,quoted:await client.quote(symbol,asset?.sub_category==='ETF'?'US_ETF':'US_STOCK')};};
    const [accounts,rawBalance,rawPositions,pq,c,spent]=await Promise.all([client.accounts(),client.balance(accountId),client.positions(accountId),profileQuote(),clock(),budget(s)]),{profiles,quoted}=pq;
    const matches=Array.isArray(accounts)?accounts.filter(a=>a.account_id===accountId):[],account=matches.length===1?matches[0]:null,b=normalizeBalance(rawBalance),positions=normalizePositions(rawPositions);
    if(account?.account_type!=='CASH'||account?.account_class!=='INDIVIDUAL_CASH')reasons.push('A verified taxable cash account is required; borrowing and retirement accounts are disabled.');
    if(!cashAccount(b))reasons.push('USD cash-only account and absence of margin calls could not be verified.');
    if(positions.some(p=>p.assetClass!=='EQUITY'||p.currency!=='USD'||!finite(p.qty)||p.qty<0))reasons.push('Only verifiable USD long-equity holdings are supported.');
    const ci=clockIssue(c,now());if(ci)reasons.push(ci);
    const asset=profiles?.data?.find(a=>a.symbol===symbol);
    if(!asset||!(side==='sell'?['OC','CO']:['OC']).includes(asset.status)||asset.currency!=='USD'||!['COMMON_STOCK','ETF'].includes(asset.sub_category))reasons.push('The stock or ETF is unavailable for this trade.');
    const q=quoteValue(quoted,symbol,now());if(!q)reasons.push('A fresh, uncrossed bid and ask are required.');
    if(reasons.length)return{ok:false,state:'blocked',reasons};
    // Establish a ceiling before either side: selling never makes its proceeds
    // available for an intraday repurchase through this local ledger.
    const availableCash=spendable(s,b,spent.reserved);
    const clientOrderId='wb'+hash({accountId,mode:client.mode,id}).slice(0,30);let order;
    if(side==='buy'&&q){const usd=Number(input.usd);if(usd<r.buy.minOrderUSD||usd>r.buy.maxOrderUSD||cents(spent.day)+cents(usd)>cents(r.buy.maxDayUSD)||cents(spent.week)+cents(usd)>cents(r.buy.maxWeekUSD))reasons.push('The buy exceeds an order, daily or weekly budget.');
      // Cash accounts can expose unsettled proceeds in buying power. Never use them.
      if(usd>availableCash)reasons.push('Insufficient verified settled, unreserved cash.');
      if(usd<q.ask){if(asset?.fractionable!==true)reasons.push('This budget requires a fractional-enabled stock.');order={entrust_type:'AMOUNT',order_type:'MARKET',total_cash_amount:usd.toFixed(2)};}
      else{const qty=Math.floor((usd+1e-9)/q.ask);order={entrust_type:'QTY',order_type:'LIMIT',quantity:String(qty),limit_price:String(q.ask)};}
    }else if(side==='sell'){const p=positions.find(p=>p.symbol===symbol),available=saleable(s,positions,spent.openOrders,symbol),qty=input.qty==='all'?available:Number(input.qty);
      if(!p||p.assetClass!=='EQUITY'||!positive(p.qty)||!finite(p.availableQty)||!positive(qty)||qty>available)reasons.push('Insufficient verified free long shares.');
      order={entrust_type:'QTY',order_type:'MARKET',quantity:String(qty)};
    }
    await save(s);if(reasons.length)return{ok:false,state:'blocked',reasons};
    order={client_order_id:clientOrderId,combo_type:'NORMAL',instrument_type:'EQUITY',market:'US',symbol,side:side.toUpperCase(),time_in_force:'DAY',support_trading_session:'CORE',...order};
    let fee=0;
    if(order.entrust_type==='QTY'){
      const preview=await client.previewOrder(accountId,order);
      if(!finite(preview?.estimated_cost)||Number(preview.estimated_cost)<0||!finite(preview?.estimated_transaction_fee)||Number(preview.estimated_transaction_fee)<0)throw Error('The Webull preview did not verify execution costs and fees.');
      fee=Number(preview.estimated_transaction_fee);
      if(side==='buy'&&(Math.max(Number(preview.estimated_cost),Number(order.quantity)*Number(order.limit_price))+fee>spendable(s,b,spent.reserved)))return{ok:false,state:'blocked',reasons:['The preview cost and fees exceed verified settled cash.']};
    }
    const authorize=async quote=>{if(!input.beforeSubmit)return true;try{return await input.beforeSubmit({quote,payload:order})===true;}catch{return false;}};
    if(!await authorize(q))return{ok:false,state:'blocked',reasons:['Automation authorization changed.']};
    if(input.dryRun)return{ok:true,state:'dry-run',payload:order,spent};
    if(Object.keys(s.intents).length>=10000)throw Error('Webull intent archive reached its review bound.');
    const i={requestId:id,clientOrderId,fingerprint:fp,side,symbol,state:'prepared',createdAt:new Date(now()).toISOString(),payload:order,feeReserve:fee};s.intents[id]=i;await save(s);
    // Re-read spendable cash/free shares, the clock and local policy at dispatch.
    const [finalClock,finalBalance,finalPositions,finalSpent,finalAccounts,finalPQ]=await Promise.all([clock(),client.balance(accountId),side==='sell'?client.positions(accountId):null,budget(s),client.accounts(),profileQuote()]);
    const finalQ=quoteValue(finalPQ.quoted,symbol,now()),finalAsset=finalPQ.profiles?.data?.find(a=>a.symbol===symbol);
    const fb=normalizeBalance(finalBalance),fm=Array.isArray(finalAccounts)?finalAccounts.filter(a=>a.account_id===accountId):[];
    const stillCash=cashAccount(fb)&&fm.length===1&&fm[0].account_type==='CASH'&&fm[0].account_class==='INDIVIDUAL_CASH'
      &&(side!=='buy'||Number(input.usd)+fee<=spendable(s,fb,finalSpent.reserved));
    const finalFree=side!=='sell'||saleable(s,normalizePositions(finalPositions),finalSpent.openOrders,symbol)>=Number(order.quantity);
    const finalBudget=side!=='buy'||cents(finalSpent.day)+cents(input.usd)<=cents(r.buy.maxDayUSD)&&cents(finalSpent.week)+cents(input.usd)<=cents(r.buy.maxWeekUSD);
    const finalTradable=finalAsset&&finalAsset.currency==='USD'&&finalAsset.sub_category===asset.sub_category&&(side==='sell'?['OC','CO']:['OC']).includes(finalAsset.status)
      &&(order.entrust_type!=='AMOUNT'||finalAsset.fractionable===true&&finalQ&&Number(input.usd)<finalQ.ask);
    if(await exists(stop)||hash(await rules())!==fingerprintPolicy||clockIssue(finalClock,now())||!finalQ||!finalTradable||!stillCash||!finalFree||!finalBudget||!await authorize(finalQ)){i.state='rejected';await save(s);return{ok:false,state:'blocked',reasons:['Cash, shares, market hours or authorization changed before submission.']};}
    try{await client.submitOrder(accountId,order);i.order=checkedOrder(await client.orderDetail(accountId,clientOrderId),clientOrderId,i);i.state=terminal.has(i.order.status)?'terminal':'submitted';}
    catch{try{i.order=checkedOrder(await client.orderDetail(accountId,clientOrderId),clientOrderId,i);i.state=terminal.has(i.order.status)?'terminal':'submitted';}catch{i.state='unknown';}}
    applyLedger(s);await save(s);return{...i,ok:i.state==='submitted'||i.state==='terminal'&&i.order?.status==='filled'};
  });}
  return{submit,async reconcile(){return lock(stateDir,async()=>{await rules();const s=await load();await sync(s);return{ok:!Object.values(s.intents).some(i=>i.state==='unknown'),intents:Object.values(s.intents)};});},async stop(){await write(stop,{at:new Date(now()).toISOString()});return{ok:true,stopped:true};},async resume(){return lock(stateDir,async()=>{await rules();await unlink(stop).catch(e=>{if(e.code!=='ENOENT')throw e;});return{ok:true,stopped:false};});},async localStatus(){const r=await rules(),s=await load();return{mode:client.mode,rulesApproved:r.approved,stopped:await exists(stop),intents:Object.values(s.intents),buyLimits:r.buy,allowedSymbols:r.allowedSymbols,automaticSellingAllowed:r.sell.allowed};}};
}

export function quoteValue(raw,symbol,now=Date.now()) {
  // Official /market-data/stocks/depths/list is one object; quote_time is UTC
  // epoch milliseconds. A last trade, snapshot time or local time is not a quote.
  const q=raw;
  if(!q||q.symbol!==symbol||!Array.isArray(q.bids)||!Array.isArray(q.asks)||!positive(q.bids[0]?.price)||!positive(q.asks[0]?.price)||!positive(q.quote_time))return null;
  const bid=Number(q.bids[0].price),ask=Number(q.asks[0].price),at=Number(q.quote_time);
  return ask>=bid&&Number.isSafeInteger(at)&&at<=now+5000&&now-at<=60_000?{bid,ask,at}:null;
}

function cashAccount(b) {return b.currency==='USD'&&(b.usedMargin===null||b.usedMargin===0)&&Array.isArray(b.marginCalls)&&b.marginCalls.length===0;}
function cashAvailable(b,reserved=0) {
  return [b.settledCash,b.frozenCash,b.heldCash,reserved].every(v=>finite(v)&&v>=0)?Math.max(0,b.settledCash-b.heldCash-Math.max(b.frozenCash,reserved)):-Infinity;
}
function freeShares(positions,orders,symbol) {
  const matches=positions.filter(p=>p.symbol===symbol),p=matches.length===1?matches[0]:null;
  if(!p||p.assetClass!=='EQUITY'||p.currency!=='USD'||!positive(p.qty)||!finite(p.availableQty)||p.availableQty<0)return -Infinity;
  let pending=0;
  for(const o of orders.filter(o=>o.symbol===symbol&&o.side==='sell')) {
    if(!positive(o.qty)||!finite(o.filledQty)||o.filledQty<0||o.filledQty>o.qty)return -Infinity;
    pending+=o.qty-o.filledQty;
  }
  // The broker's available leg quantity can already exclude pending orders;
  // use both independent bounds without subtracting the same shares twice.
  return Math.min(p.availableQty,p.qty-pending);
}
