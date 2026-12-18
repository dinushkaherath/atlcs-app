export const encoder=new TextEncoder();
export const encode64=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=+$/,'').replaceAll('+','-').replaceAll('/','_');
export class RequestError extends Error {
  constructor(message,status=400) {super(message);this.status=status;}
}
