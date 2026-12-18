import {RequestError} from './common.js';
export function normalizePhone(value){
 if(typeof value!=='string'||!/^\+?[0-9 ()-]+$/.test(value))throw new RequestError('Enter a valid phone number.');
 let digits=value.replace(/\D/g,'');
 if(!value.startsWith('+')&&digits.length===10)digits='1'+digits;
 if(digits.length<8||digits.length>15||digits[0]==='0')throw new RequestError('Use a phone number with country code.');
 return '+'+digits;
}
