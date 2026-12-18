const pushEncoder=new TextEncoder();

function decodeKey(value,length) {
  if (typeof value!=='string'||!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const encoded=value.replaceAll('-','+').replaceAll('_','/');
  const bytes=Uint8Array.from(atob(encoded.padEnd(Math.ceil(encoded.length/4)*4,'=')),char=>char.charCodeAt(0));
  return bytes.length===length?bytes:null;
}
export function validatePushKeys(publicKey,authSecret) {
  try {return decodeKey(publicKey,65)?.[0]===4&&Boolean(decodeKey(authSecret,16));}
  catch {return false;}
}
function bytesTogether(...parts) {
  const output=new Uint8Array(parts.reduce((length,part)=>length+part.byteLength,0));
  let position=0;
  for (const part of parts) {
    output.set(new Uint8Array(part),position);
    position+=part.byteLength;
  }
  return output;
}
function expandPushKey(key,salt,info,length) {
  return crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},key,length);
}

export async function encryptPush(message,recipient) {
  const receiverBytes=decodeKey(recipient.p256dh,65);
  const authBytes=decodeKey(recipient.auth_secret,16);
  const sender=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
  const receiver=await crypto.subtle.importKey('raw',receiverBytes,{name:'ECDH',namedCurve:'P-256'},false,[]);
  const senderBytes=new Uint8Array(await crypto.subtle.exportKey('raw',sender.publicKey));
  const shared=await crypto.subtle.deriveBits({name:'ECDH',public:receiver},sender.privateKey,256);
  const sharedKey=await crypto.subtle.importKey('raw',shared,'HKDF',false,['deriveBits']);
  const info=bytesTogether(pushEncoder.encode('WebPush: info\0'),receiverBytes,senderBytes);
  const input=await expandPushKey(sharedKey,authBytes,info,256);
  const key=await crypto.subtle.importKey('raw',input,'HKDF',false,['deriveBits']);
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const [contentKey,iv]=await Promise.all([
    expandPushKey(key,salt,pushEncoder.encode('Content-Encoding: aes128gcm\0'),128),
    expandPushKey(key,salt,pushEncoder.encode('Content-Encoding: nonce\0'),96)
  ]);
  const aes=await crypto.subtle.importKey('raw',contentKey,'AES-GCM',false,['encrypt']);
  const plaintext=bytesTogether(pushEncoder.encode(JSON.stringify(message)),Uint8Array.of(2));
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv},aes,plaintext);

  // RFC 8188 aes128gcm header for one final record.
  const header=new Uint8Array(21);
  header.set(salt);
  new DataView(header.buffer).setUint32(16,4096);
  header[20]=senderBytes.byteLength;
  return bytesTogether(header,senderBytes,ciphertext);
}
