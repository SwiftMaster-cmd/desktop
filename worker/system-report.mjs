import {AppError} from '../src/item.mjs';
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
export function validateReport(body){
 if(!body||typeof body!=='object'||Array.isArray(body))throw new AppError(400,'Invalid system report.');
 const limits={cpuPercent:100,memoryUsed:2**53-1,memoryTotal:2**53-1,diskUsed:2**53-1,diskTotal:2**53-1,uptimeSeconds:1e12};
 const report={};
 for(const [key,max] of Object.entries(limits)){
  if(typeof body[key]!=='number'||!Number.isFinite(body[key])||body[key]<0||body[key]>max)throw new AppError(400,'Invalid system measurement.');
  report[key]=body[key];
 }
 if(!report.memoryTotal||!report.diskTotal||report.memoryUsed>report.memoryTotal||report.diskUsed>report.diskTotal)throw new AppError(400,'Invalid storage totals.');
 report.batteryPercent=body.batteryPercent??null;
 if(report.batteryPercent!==null&&(!Number.isFinite(report.batteryPercent)||report.batteryPercent<0||report.batteryPercent>100))throw new AppError(400,'Invalid battery measurement.');
 report.charging=body.charging===true;
 report.powerOnline=typeof body.powerOnline==='boolean'?body.powerOnline:null;
 return report;
}
async function tokenMatches(provided,expected){
 if(!provided||!expected)return false;
 const digest=async value=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));
 const [a,b]=await Promise.all([digest(provided),digest(expected)]);let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];return diff===0;
}
export async function handleSystemReport(request,env){
 const device=await tokenMatches(request.headers.get('x-device-token'),env.TELEMETRY_WRITE_TOKEN);
 try{
  if(request.method==='GET'){
   if(!device&&!request.headers.get('oai-authenticated-user-id'))return json({error:'Sign in to view system reports.'},401);
   const saved=await env.BUCKET.get('system-reports/pop-os.json');
   return json(saved?await saved.json():{latest:null,history:[]});
  }
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);
  if(!device)return json({error:'Device authorization required.'},401);
  if(!request.headers.get('content-type')?.includes('application/json'))return json({error:'Send JSON.'},415);
  const raw=await request.text();if(raw.length>4096)throw new AppError(413,'Report too large.');
  let value;try{value=JSON.parse(raw);}catch{throw new AppError(400,'Invalid JSON.');}
  const latest={...validateReport(value),receivedAt:new Date().toISOString(),deviceName:'Pop!_OS computer'};
  const old=await env.BUCKET.get('system-reports/pop-os.json');const previous=old?await old.json():{};
  const history=[...(previous.history??[]),{cpuPercent:latest.cpuPercent,memoryPercent:latest.memoryUsed/latest.memoryTotal*100,receivedAt:latest.receivedAt}].slice(-60);
  await env.BUCKET.put('system-reports/pop-os.json',JSON.stringify({latest,history}),{httpMetadata:{contentType:'application/json'}});
  return json({accepted:true,receivedAt:latest.receivedAt});
 }catch(error){return json({error:error instanceof AppError?error.message:'Could not process the system report.'},error.status??500);}
}
