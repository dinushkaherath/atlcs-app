import { generateKeyPairSync, randomBytes } from 'node:crypto';

const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const {x,y}=publicKey.export({format:'jwk'});
const publicValue=Buffer.concat([Buffer.from([4]),Buffer.from(x,'base64url'),Buffer.from(y,'base64url')]).toString('base64url');
console.log(JSON.stringify({
  ACS_SESSION_SECRET:randomBytes(32).toString('base64url'),
  ACS_PUSH_PUBLIC:publicValue,
  ACS_PUSH_PRIVATE:JSON.stringify(privateKey.export({format:'jwk'}))
},null,2));
