import {firebaseApi,signInWithGoogle,subscribeToIdentity} from '../../client/firebase.mjs';
import {mountPresence} from './interface.mjs';
const ui=mountPresence({api:firebaseApi,google:signInWithGoogle});
subscribeToIdentity(accountId=>ui.setAccount(accountId));
if('serviceWorker' in navigator)navigator.serviceWorker.register('/presence/sw.mjs',{scope:'/presence/'}).catch(()=>ui.installUnavailable());
