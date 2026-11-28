import {emptyHeartbeat,fail} from '../src/intelligence-heartbeat.mjs';
// Shared account-scoped reader; callers never acknowledge or mutate a checkpoint by reading.
export async function readHeartbeatArchive(env,uid){
 if(typeof uid!=='string'||!uid)fail(401,'A linked account is required.');
 const object=await env.BUCKET.get('user-intelligence-heartbeat/'+encodeURIComponent(uid)+'.json');
 const root=object?await object.json():emptyHeartbeat();
 if(root.format!=='desktop-intelligence-heartbeat'||root.version!==1||!Array.isArray(root.events)||!Number.isSafeInteger(root.sequence)||root.sequence<0)fail(503,'Heartbeat archive format is unavailable; preserve it before upgrading.');
 return {root,object};
}
