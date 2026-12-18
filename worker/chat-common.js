import {RequestError} from './common.js';
import {groupId,payload} from './http.js';
import {readUploadForm} from './media-files.js';
import {validateMediaHeader} from './upload-validation.js';
import {isCustomEmoji} from '../public/chat-mentions.js';

export const reactions=new Set(['heart','up','down','laugh','emphasis','question']);
export function reactionFields(value){
  if(reactions.has(value))return [value,null];
  if(isCustomEmoji(value))return ['heart',value];
  throw new RequestError('Choose a supported reaction.');
}
const removed='Message deleted';
async function attachmentType(file){
  const mime=file.type===''||file.type==='application/octet-stream'?
    (/\.pdf$/i.test(file.name)?'application/pdf':/\.txt$/i.test(file.name)?'text/plain':file.type):file.type;
  if(mime==='application/pdf'){
    if(!/^%PDF-[12]\.\d\b/.test(await file.slice(0,12).text()))throw new RequestError('Choose a valid PDF file.');
    return mime;
  }
  if(mime==='text/plain'){
    try{
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      if(text.includes('\0'))throw new Error();
    }catch{throw new RequestError('Choose a UTF-8 text file.');}
    return mime;
  }
  if(!/^(image\/(jpeg|png|webp|gif)|video\/(mp4|quicktime|webm)|audio\/(mp4|webm|ogg|mpeg|wav))$/.test(mime)){
    throw new RequestError('Choose a supported photo, video, audio, PDF, or text file.');
  }
  return validateMediaHeader(file);
}

export function presentMessage({body,deleted_at,reply_id,reply_body,reply_deleted,reply_mine,reaction_data,mentions,...item}) {
  return {...item,body:deleted_at===null?body:removed,deleted_at,
    mentions:deleted_at===null&&mentions?JSON.parse(mentions):[],
    reply:reply_id===null?null:{id:reply_id,body:reply_deleted===null?reply_body:removed,mine:Boolean(reply_mine),deleted:reply_deleted!==null},
    reactions:JSON.parse(reaction_data)};
}

export const mentionRanges=matches=>JSON.stringify(matches.map(({start,end})=>({start,end})));
export const publicMentions=choices=>choices.map(({label,token})=>({label,token}));

export function positiveId(value) {
  return Number.isSafeInteger(value)&&value>0;
}
export function messageCursor(request,key='before',allowZero=false) {
  const raw=new URL(request.url).searchParams.get(key);
  if (raw===null) return null;
  if (allowZero&&raw==='0') return 0;
  if (!/^[1-9][0-9]*$/.test(raw)||!positiveId(Number(raw))) throw new RequestError('Invalid page cursor.');
  return Number(raw);
}
function sendToken(data) {
  if(data.clientToken===undefined)return null;
  if(typeof data.clientToken!=='string'||!groupId.test(data.clientToken))throw new RequestError('Invalid message retry token.');
  return data.clientToken;
}

export async function readChatMessage(request,env,{prefix,allowReply=true,extraFields=[]}) {
  const allowedFields=['body','attachment','replyTo','clientToken','attachmentDuration',...extraFields];
  const multipart=request.headers.get('content-type')?.startsWith('multipart/form-data;');
  const form=multipart?await readUploadForm(request,10*1024*1024+8192,'Attachments must be under 10 MB.','Choose an attachment.'):null;
  if(form){const seen=new Set();for(const [key,value] of form){if(!allowedFields.includes(key)||seen.has(key)||(key==='attachment'?typeof value==='string':typeof value!=='string'))throw new RequestError('Invalid or repeated message fields.');seen.add(key);}}
  const data=form?Object.fromEntries(form):await payload(request);
  const clientToken=sendToken(data);
  const replyTo=data.replyTo==null?null:typeof data.replyTo==='string'&&form?Number(data.replyTo):data.replyTo;
  if(replyTo!==null&&(!allowReply||!positiveId(replyTo)))throw new RequestError('Invalid original message.');
  const file=form?.get('attachment');
  let attachment=null;
  if(file&&typeof file!=='string'){
    if(!file.size||file.size>10*1024*1024||!env.MEDIA_BUCKET)throw new RequestError('Choose a nonempty attachment under 10 MB.');
    attachment={key:prefix+crypto.randomUUID(),mime:await attachmentType(file),size:file.size};
  }
  const duration=data.attachmentDuration===undefined?null:Number(data.attachmentDuration);
  if(duration!==null&&(!attachment?.mime.startsWith('audio/')||!positiveId(duration)||duration>600000))throw new RequestError('Invalid voice memo duration.');
  let text=typeof data.body==='string'?data.body:'';
  // Multipart form encoding turns textarea line breaks into CRLF.
  if(form)text=text.replace(/\r\n/g,'\n');
  const body=text.trim()?text:(attachment?(attachment.mime==='application/pdf'?'PDF':attachment.mime==='text/plain'?'Text file':
    attachment.mime.startsWith('image/')?'Photo':attachment.mime.startsWith('video/')?'Video':'Voice message'):'');
  if (!body||body.length>1000) throw new RequestError('Enter a message of 1–1000 characters.');
  return {data,clientToken,replyTo,file,attachment,duration,body};
}
