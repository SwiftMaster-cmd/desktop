import {firebaseConfig} from '../firebase.config.mjs';
import {AppError} from '../src/item.mjs';
export async function verifiedFirebaseUser(request){
 const caller=request.headers.get('oai-authenticated-user-id');if(!caller)throw new AppError(401,'Sign in to the website first.');
 const idToken=request.headers.get('Authorization')?.replace(/^Bearer /,'');if(!idToken)throw new AppError(401,'Sign in to Firebase first.');
 let claims;try{claims=JSON.parse(atob(idToken.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));}catch{throw new AppError(401,'Sign in to Firebase again.');}
 if(claims.aud!==firebaseConfig.projectId||claims.iss!==`https://securetoken.google.com/${firebaseConfig.projectId}`)throw new AppError(401,'Use this desktop’s Firebase account.');
 const response=await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${firebaseConfig.apiKey}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken}),signal:AbortSignal.timeout(10000)});
 const user=(await response.json()).users?.[0];if(!response.ok||!user?.localId)throw new AppError(401,'Sign in to Firebase again.');
 return {uid:user.localId,idToken,caller};
}
