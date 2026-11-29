// Presentation gates only. Original records, source checks and history stay authoritative.
export const presenceMaxAge=6*3600000;
export function presenceSuitability({record:r,category,origin},{mode='reflect',now=Date.now()}={}){
 const reject=reason=>({eligible:false,reason});
 if(r.starter)return reject('general-starter');
 const synthesizedAt=Object.hasOwn(r,'synthesized_at')?r.synthesized_at:r.created_at;
 const at=Date.parse(synthesizedAt),age=now-at;
 if(!Number.isFinite(at)||age< -60000||age>presenceMaxAge)return reject('synthesis-not-current');
 if(r.interaction_mode&&r.interaction_mode!==mode)return reject('different-mode');
 if(mode==='entertain'&&r.interaction_mode!=='entertain')return reject('entertainment-not-established');
 if(!r.why_now?.trim())return reject('missing-contextual-relevance');
 if(category==='discovery'&&(origin!=='radar'||r.knowledge_type!=='recommendation'||!['subject','activity','skill','experience'].includes(r.radar_domain)||!r.novelty_reason?.trim()||!r.first_step?.trim()))return reject('incomplete-discovery');
 return {eligible:true,synthesizedAt,reason:'current-sourced-candidate'};
}
