import {RequestError} from './common.js';

// Bounded container-header checks, not a full media decoder or malware scanner.
export async function validateMediaHeader(file) {
  const b=new Uint8Array(await file.slice(0,4096).arrayBuffer());
  const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
  const ascii=(start,len)=>String.fromCharCode(...b.subarray(start,start+len));
  const u32=(offset,little=false)=>offset+4<=b.length?v.getUint32(offset,little):0;
  const u16=(offset,little=false)=>offset+2<=b.length?v.getUint16(offset,little):0;
  const boxSize=u32(0);
  const ftyp=ascii(4,4)==='ftyp'&&boxSize>=16&&boxSize<=b.length&&(boxSize-16)%4===0;
  const brands=ftyp?[ascii(8,4),...Array.from({length:(boxSize-16)/4},(_,i)=>ascii(16+i*4,4))]:[];
  const imageBrand=brands.some(s=>/^(?:heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1|avif|avis)$/.test(s));
  const heifBrand=brands.some(s=>/^(?:heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1)$/.test(s));
  const avifBrand=brands.some(s=>s==='avif'||s==='avis');
  const movieBrand=brands.some(s=>/^(?:iso[0-9m]|mp4[12]|avc1|hvc1|hev1|M4V |M4VH|MSNV|dash|cmf[cv]|qt  |3gp[456789])$/.test(s));
  const dimensions=(w,h)=>Number.isInteger(w)&&Number.isInteger(h)&&w>0&&h>0&&w<=32768&&h<=32768&&w*h<=120000000;
  let valid=false;
  switch(file.type){
    case 'image/jpeg': valid=b.length>=6&&b[0]===255&&b[1]===216&&b[2]===255&&b[3]>=0xc0&&b[3]<0xff&&b[3]!==0xd8&&b[3]!==0xd9&&u16(4)>=2&&u16(4)+4<=file.size;break;
    case 'image/png': valid=b.length>=33&&b[0]===137&&ascii(1,7)==='PNG\r\n\x1a\n'&&u32(8)===13&&ascii(12,4)==='IHDR'&&dimensions(u32(16),u32(20));break;
    case 'image/gif': valid=b.length>=13&&/^GIF8[79]a$/.test(ascii(0,6))&&dimensions(u16(6,true),u16(8,true));break;
    case 'image/webp': valid=b.length>=20&&ascii(0,4)==='RIFF'&&ascii(8,4)==='WEBP'&&['VP8 ','VP8L','VP8X'].includes(ascii(12,4))&&u32(4,true)+8===file.size&&u32(16,true)>0&&u32(16,true)+20<=file.size;
      if(valid&&ascii(12,4)==='VP8X')valid=b.length>=30&&dimensions(1+b[24]+256*b[25]+65536*b[26],1+b[27]+256*b[28]+65536*b[29]);
      break;
    case 'image/heic': case 'image/heif': valid=ftyp&&heifBrand&&!avifBrand;break;
    case 'audio/mpeg':
    case 'audio/aac': {
      const frame=ascii(0,3)==='ID3'&&b.length>=10&&b[3]>=2&&b[3]<=4&&b.subarray(6,10).every(n=>n<128)
        ?10+b.subarray(6,10).reduce((size,n)=>size*128+n,0)+(b[3]===4&&(b[5]&16)?10:0):0;
      const isAac=file.type==='audio/aac';
      const headerSize=isAac?7:4;
      if(frame+headerSize<=file.size){
        const header=new Uint8Array(await file.slice(frame,frame+headerSize).arrayBuffer());
        if(isAac){
          const frameSize=((header[3]&3)<<11)|(header[4]<<3)|(header[5]>>5);
          valid=header[0]===255&&(header[1]&246)===240&&((header[2]>>2)&15)<13&&
            frameSize>=((header[1]&1)?7:9)&&frame+frameSize<=file.size;
        }else{
          valid=header[0]===255&&(header[1]&224)===224&&(header[1]&24)!==8&&(header[1]&6)===2
            &&(header[2]&240)!==240&&(header[2]&12)!==12;
        }
      }
      break;
    }
    case 'audio/mp4':
      valid=ftyp&&!imageBrand&&(movieBrand||brands.some(brand=>brand==='M4A '||brand==='M4B '));
      break;
    case 'audio/wav':
      valid=b.length>=24&&ascii(0,4)==='RIFF'&&ascii(8,4)==='WAVE'&&u32(4,true)+8<=file.size;
      break;
    case 'audio/flac':
      valid=b.length>=42&&ascii(0,4)==='fLaC'&&(b[4]&127)===0&&(u32(4)&0xffffff)===34;
      break;
    case 'audio/ogg': {
      const packet=27+b[26];
      valid=b.length>=28&&ascii(0,4)==='OggS'&&b[4]===0&&(b[5]&2)!==0&&b[26]>0&&
        (ascii(packet,8)==='OpusHead'||ascii(packet,7)==='\x01vorbis'||ascii(packet,5)==='\x7fFLAC'||ascii(packet,8)==='Speex   ');
      break;
    }
    case 'video/mp4': valid=ftyp&&movieBrand&&!imageBrand;break;
    case 'video/quicktime': valid=(ftyp&&movieBrand&&!imageBrand)||(['moov','mdat','wide','free'].includes(ascii(4,4))&&boxSize>=8&&boxSize<=file.size);break;
    case 'audio/webm': case 'video/webm': valid=b.length>=8&&ascii(0,4)==='\x1a\x45\xdf\xa3'&&ascii(0,b.length).includes('\x42\x82\x84webm');break;
  }
  if(!valid)throw new RequestError('The file header does not match a supported media format.');
  return file.type;
}

export function validateUploadFields(form){
  const allowed=new Set(['media','caption','soundtrackMedia','soundtrackUrl','expire','tags']);
  const seen=new Set();
  for(const [key,value] of form){
    if(!allowed.has(key)||seen.has(key)||(key==='media'?typeof value==='string':typeof value!=='string'))throw new RequestError('This upload contains invalid or repeated fields.');
    seen.add(key);
  }
}

export async function readImageData(value){
  if(value===undefined||value===null)return value;
  const m=typeof value==='string'&&/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if(!m)throw new RequestError('Choose a JPEG, PNG or WebP photo.');
  let bytes;try{bytes=Uint8Array.from(atob(m[2]),c=>c.charCodeAt(0));}catch{throw new RequestError('Photo could not be read.');}
  if(bytes.length>256*1024)throw new RequestError('Prepared photo must be under 256 KB.',413);
  await validateMediaHeader(new Blob([bytes],{type:m[1]}));return {mime:m[1],encoded:m[2]};
}
