import assert from 'node:assert/strict';
import { verifyStoreLineFriend } from '../api/_lib/store-line-friend.ts';
const uid='U'+'1'.repeat(32);
function fake({channel='2009156462',friend=true,expires=3600,scope='profile',ok=true}={}){
 return async url=>{const path=new URL(url).pathname;
 if(path.includes('/verify'))return Response.json({client_id:channel,expires_in:expires,scope},{status:ok?200:400});
 if(path==='/v2/profile')return Response.json({userId:uid});
 if(path==='/friendship/v1/status')return Response.json({friendFlag:friend});
 throw Error('unexpected URL');};
}
assert.equal(await verifyStoreLineFriend('fixture',fake()),uid);
for(const options of [{channel:'wrong'},{friend:false},{expires:0},{scope:'openid'},{ok:false}])assert.equal(await verifyStoreLineFriend('fixture',fake(options)),null);
assert.equal(await verifyStoreLineFriend(null,fake()),null);
console.log('LINE verification: channel, expiry, profile scope, friend status and invalid token checks passed.');
