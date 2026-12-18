import { encoder,encode64 } from './common.js';

export function same(a,b) {
  if (a.length!==b.length) return false;
  let diff=0;
  for (let i=0;i<a.length;i++) diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
export const digest=async value=>encode64(await crypto.subtle.digest('SHA-256',encoder.encode(value)));
