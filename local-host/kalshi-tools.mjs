import { createHash } from 'node:crypto';
import { codexAccessError } from './codex-tools.mjs';
import { createKalshiConnection } from './kalshi/connection.mjs';

const CSS = `*{box-sizing:border-box}body{font:16px/1.5 system-ui;background:#121820;color:#edf3f8;margin:auto;padding:22px;max-width:880px}h1{font-size:1.65rem}h2{font-size:1.15rem}a{color:#a7d8ff}section{background:#1c2733;border:1px solid #344757;border-radius:15px;padding:18px;margin:18px 0}nav,.actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}button,select,input,textarea{font:inherit;color:inherit;background:#14202c;border:1px solid #587086;border-radius:9px;padding:10px;max-width:100%}button{cursor:pointer}button:disabled{opacity:.5;cursor:default}label{display:block;margin:12px 0}input,textarea{display:block;width:100%;margin-top:5px}textarea{min-height:140px;font:13px/1.5 monospace}input[type=file]{font-size:.85rem}.muted{color:#bac9d5}.badge{display:inline-block;background:#234a3b;color:#baf1d2;border-radius:15px;padding:3px 10px}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:13px}.card span,.card strong{display:block}.card span{color:#bac9d5;font-size:.9rem}.card strong{font-size:1.3rem}details{margin:14px 0}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:340px;overflow:auto;font-size:.8rem}#msg,#setup-msg{min-height:1.5em}[hidden]{display:none!important}@media(max-width:480px){body{padding:13px}section{padding:14px}.cards{grid-template-columns:repeat(2,1fr)}}`;
const CSP = `default-src 'none'; script-src 'self'; style-src 'sha256-${createHash('sha256').update(CSS).digest('base64')}'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
const HEADERS = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': CSP };

function sameOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  if (req.method === 'GET' && !req.headers.origin) return true;
  try {
    const host = req.headers['x-forwarded-host'] ?? req.headers.host;
    const proto = req.headers['x-forwarded-proto'] ?? (req.socket.encrypted || (req.headers['x-forwarded-for'] && String(host).endsWith('.ts.net')) ? 'https' : 'http');
    const origin = new URL(req.headers.origin);
    return ['http', 'https'].includes(proto) && origin.origin === new URL(`${proto}://${host}`).origin && !origin.username && !origin.password && origin.pathname === '/' && !origin.search && !origin.hash;
  } catch { return false; }
}

// Credential material is never part of any public status response.
function statusView(value = {}) {
  const fields = ['provider','mode','state','configured','connected','readOnly','permissions','version','checkedAt','account','accountScope','message','notice'];
  return Object.fromEntries(fields.filter(key => Object.hasOwn(value, key)).map(key => [key, redact(value[key])]));
}
function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => !/^(?:privateKeyPem|privateKey|keyId|secret|secretKey|authorization|token|signature|apiKey)$/i.test(key)).map(([key, item]) => [key, redact(item)]));
  if (typeof value === 'string' && /-----BEGIN (?:RSA |EC |ENCRYPTED )?PRIVATE KEY-----/.test(value)) return '[private key redacted]';
  return value;
}

export function createKalshiTools(env, { connection = createKalshiConnection() } = {}) {
  const send = (res, status, type, value) => { res.writeHead(status, { ...HEADERS, 'content-type': type }); res.end(value); return true; };
  const json = (res, status, value) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(value));
  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost'), path = url.pathname;
    if (path !== '/local/kalshi' && !path.startsWith('/local/kalshi/')) return false;
    const denied = codexAccessError(req, env.TAILSCALE_OWNER ?? '');
    if (denied || !sameOrigin(req)) return json(res, 403, { error: denied || 'Cross-site request rejected.' });
    if (url.searchParams.getAll('mode').length > 1 || (url.searchParams.has('mode') && !['live','demo'].includes(url.searchParams.get('mode'))) || [...url.searchParams.keys()].some(key => key !== 'mode')) return json(res, 400, { error: 'Choose exactly one live or demo account mode.' });
    const mode = url.searchParams.get('mode') ?? 'live';
    try {
      if (path === '/local/kalshi' && req.method === 'GET') return send(res, 200, 'text/html; charset=utf-8', PAGE);
      if (path === '/local/kalshi/app.js' && req.method === 'GET') return send(res, 200, 'text/javascript; charset=utf-8', APP);
      if (path === '/local/kalshi/api/status' && req.method === 'GET') return json(res, 200, statusView(await connection.status(mode)));
      if (path === '/local/kalshi/api/snapshot' && req.method === 'GET') return json(res, 200, redact(await connection.snapshot(mode)));
      if (path === '/local/kalshi/api/setup') {
        if (req.method !== 'POST') return json(res, 405, { error: 'Use POST for private connection setup.' });
        if (url.searchParams.size) return json(res, 400, { error: 'Send the account mode only in the private setup body.' });
        if (!/^application\/json(?:;|$)/i.test(String(req.headers['content-type'] ?? ''))) return json(res, 415, { error: 'Send private connection setup as JSON.' });
        let body = '', bytes = 0;
        for await (const chunk of req) { bytes += Buffer.byteLength(chunk); if (bytes > 32768) return json(res, 413, { error: 'Private setup request is too large.' }); body += chunk; }
        let input;
        try { input = JSON.parse(body); } catch { return json(res, 400, { error: 'Send valid JSON for private connection setup.' }); }
        body = '';
        const fields = ['mode','keyId','privateKeyPem','version'];
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !fields.includes(key)) || fields.some(key => !Object.hasOwn(input, key)) || !['live','demo'].includes(input.mode) || typeof input.keyId !== 'string' || !input.keyId.trim() || input.keyId.length > 200 || typeof input.privateKeyPem !== 'string' || !input.privateKeyPem.trim() || input.privateKeyPem.length > 28000 || typeof input.version !== 'string' || !input.version || input.version.length > 512) return json(res, 400, { error: 'Send only live or demo mode, key ID, private PEM and current version.' });
        return json(res, 200, statusView(await connection.save(input)));
      }
      if (['/local/kalshi','/local/kalshi/app.js','/local/kalshi/api/status','/local/kalshi/api/snapshot'].includes(path)) return json(res, 405, { error: 'This account view accepts GET only.' });
      return json(res, 404, { error: 'Unknown Kalshi account view.' });
    } catch (error) {
      const conflict = error.status === 409 || error.code === 'version_conflict';
      const status = conflict ? 409 : [400,413,422,503].includes(error.status) ? error.status : 502;
      return json(res, status, { error: conflict ? 'The connection changed. Check its status before saving again.' : status === 400 || status === 422 ? 'Check the account mode, key ID and private key, then try again.' : 'Kalshi could not be read. Check the private connection and try again.' });
    }
  };
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>Desktop Kalshi account</title><style>${CSS}</style></head><body><h1>Desktop Kalshi account</h1><span class="badge">App access: read only</span><p class="muted">Balance, holdings and account history for your shared Desktop connection.</p><nav><label>Account <select id="mode"><option value="live">Live</option><option value="demo">Demo</option></select></label><button id="refresh" type="button">Refresh account</button><button id="check" type="button">Check connection</button></nav><p id="msg" role="status" aria-live="polite"></p><section><h2>Connection</h2><p id="connection">Checking private connection…</p><p id="permissions" class="muted"></p><details id="credentials"><summary>Connect or replace private key</summary><p class="muted">Open your <a href="https://kalshi.com/account/profile" target="_blank" rel="noopener noreferrer">Kalshi profile</a> to manage API keys. Enter credentials only on this private page. This app reads account data; the provider key's permissions are shown separately.</p><form id="setup" method="post" action="/local/kalshi/api/setup" autocomplete="off"><label>API key ID<input id="key-id" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" required></label><label>Private key PEM<textarea id="pem" autocomplete="off" autocapitalize="off" spellcheck="false" required></textarea></label><label>Or choose your private PEM file<input id="pem-file" type="file" accept=".pem,.key,text/plain"></label><button id="save" type="submit" disabled>Verify and save connection</button></form></details><p id="setup-msg" role="status" aria-live="polite"></p></section><section><h2>Account</h2><div id="cards" class="cards"></div><p id="observed" class="muted"></p></section><section><h2>Source coverage</h2><p id="history" class="muted"></p><ul id="coverage"></ul><details><summary>Read account payload</summary><pre id="raw"></pre></details></section><script src="/local/kalshi/app.js"></script></body></html>`;

const APP = `const $=id=>document.getElementById(id);let generation=0,version=null,busy=false;const mode=()=>$('mode').value;const suffix=()=>'?mode='+mode();const clearKeys=()=>{$('key-id').value='';$('pem').value='';$('pem-file').value='';};const money=value=>value===null||value===undefined||value===''||!Number.isFinite(Number(value))?'Unavailable':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:4}).format(Number(value));const count=value=>Array.isArray(value?.rows)&&(value.complete===true||value.pages>0)?String(value.rows.length):'Unavailable';const list=(id,values)=>{$(id).replaceChildren(...values.map(value=>{const li=document.createElement('li');li.textContent=value;return li;}));};const date=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString():'Unavailable';
$('mode').value=new URL(location.href).searchParams.get('mode')==='demo'?'demo':'live';
function showStatus(data){version=typeof data.version==='string'?data.version:null;$('save').disabled=busy||version===null;$('connection').textContent=(data.connected?'Connected':data.configured?'Connection needs checking':'Private key needed')+' · '+data.mode+' account'+(data.checkedAt?' · checked '+date(data.checkedAt):'');const permissions=data.permissions??{};$('permissions').textContent='App: account reads only. Provider key: '+(permissions.scopesVerified?(permissions.providerReadOnly?'Read only':Array.isArray(permissions.scopes)?permissions.scopes.join(', '):'Read and write enabled'):'permissions not verified')+'.';$('credentials').open=!data.configured;}
function showSnapshot(data){showStatus(data);const values=[['Cash balance',money(data.account?.balanceUSD)],['Portfolio value',money(data.account?.portfolioValueUSD)],['Holdings read',count(data.positions)],['Fills read',count(data.fills)],['Settlements read',count(data.settlements)],['Orders read',count(data.orders)]];$('cards').replaceChildren(...values.map(([label,value])=>{const div=document.createElement('div'),span=document.createElement('span'),strong=document.createElement('strong');div.className='card';span.textContent=label;strong.textContent=value;div.append(span,strong);return div;}));$('observed').textContent='Read '+date(data.checkedAt??data.source?.fetchedAt)+' · provider updated '+date(data.account?.providerUpdatedAt??data.source?.providerUpdatedAt);$('history').textContent=data.historyNotice??data.source?.note??'Counts cover the records retrieved, and may not represent all account history.';list('coverage',['positions','fills','settlements','orders'].map(key=>{const source=data[key];return key+': '+(source===null||source===undefined?'unavailable':source.complete===true?'retrieved':'partial')+(Number.isInteger(source?.pages)?' · '+source.pages+' page(s)':'');}));$('raw').textContent=JSON.stringify(data,null,2);}
function clearAccount(){$('cards').replaceChildren();$('observed').textContent='';$('history').textContent='';$('coverage').replaceChildren();$('raw').textContent='';}
async function read(path){const response=await fetch('/local/kalshi/api/'+path+suffix(),{cache:'no-store'}),data=await response.json();if(!response.ok)throw Error(data.error||'Account unavailable.');return data;}
async function load(snapshot=false){const turn=++generation;version=null;clearKeys();clearAccount();$('save').disabled=true;$('refresh').disabled=true;$('check').disabled=true;$('msg').textContent=snapshot?'Reading Kalshi…':'Checking connection…';try{const data=await read(snapshot?'snapshot':'status');if(turn!==generation)return;snapshot?showSnapshot(data):showStatus(data);$('msg').textContent=data.connected?'Private account read complete.':data.message||data.notice||'Connect a private key to read the selected account.';}catch(error){if(turn===generation){$('msg').textContent=error.message;$('connection').textContent='Connection unavailable';$('permissions').textContent='App: account reads only.';}}finally{if(turn===generation){$('refresh').disabled=false;$('check').disabled=false;}}}
$('pem-file').onchange=async()=>{const turn=generation,file=$('pem-file').files?.[0];if(!file)return;if(file.size>28000){clearKeys();$('setup-msg').textContent='Choose a PEM file smaller than 28 KB.';return;}try{const text=await file.text();if(turn===generation)$('pem').value=text;}catch{$('setup-msg').textContent='The private file could not be read.';}finally{$('pem-file').value='';}};
$('setup').onsubmit=async event=>{event.preventDefault();if(busy)return;if(version===null){clearKeys();$('setup-msg').textContent='Check connection status before saving.';return;}const turn=generation;let body=JSON.stringify({mode:mode(),keyId:$('key-id').value,privateKeyPem:$('pem').value,version});clearKeys();busy=true;$('save').disabled=true;$('mode').disabled=true;$('check').disabled=true;$('refresh').disabled=true;$('setup-msg').textContent='Verifying private connection…';try{const pending=fetch('/local/kalshi/api/setup',{method:'POST',headers:{'content-type':'application/json'},body,cache:'no-store'});body='';const response=await pending,data=await response.json();if(turn!==generation)return;if(!response.ok){if(response.status===409)version=null;throw Error(data.error||'Connection could not be saved.');}showStatus(data);$('credentials').open=false;$('setup-msg').textContent='Desktop connection verified and saved.';}catch(error){if(turn===generation)$('setup-msg').textContent=error.message;}finally{body='';clearKeys();busy=false;$('save').disabled=version===null;$('mode').disabled=false;$('check').disabled=false;$('refresh').disabled=false;}};
$('mode').onchange=()=>{clearKeys();$('setup-msg').textContent='';load(true);};$('check').onclick=()=>load();$('refresh').onclick=()=>load(true);addEventListener('pagehide',()=>{generation++;clearKeys();});load(true);`;
