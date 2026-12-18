// Reads ZIP archives (including ZIP64, as in large Google Takeout exports) one entry at a time,
// straight from a File or Blob, so a large archive is never held in memory at once.
const utf8=new TextDecoder();
export async function openZip(source){
  const blob=source instanceof Blob?source:new Blob([source]);
  const bytes=async(start,end)=>new Uint8Array(await blob.slice(start,end).arrayBuffer());
  // The end record sits in the last 64 KB plus its own 22 bytes.
  const tailStart=Math.max(0,blob.size-65557),tail=await bytes(tailStart,blob.size);
  const view=new DataView(tail.buffer);
  let end=-1;
  for(let i=tail.length-22;i>=0;i--)if(view.getUint32(i,true)===0x06054b50){end=i;break;}
  if(end<0)throw new Error('This file is not a ZIP archive, or it is damaged.');
  let count=view.getUint16(end+10,true),size=view.getUint32(end+12,true),offset=view.getUint32(end+16,true);
  // ZIP64 keeps the real numbers in a second end record.
  if(end>=20&&view.getUint32(end-20,true)===0x07064b50){
    const at=Number(view.getBigUint64(end-12,true)),record=new DataView((await bytes(at,at+56)).buffer);
    if(record.getUint32(0,true)===0x06064b50){
      count=Number(record.getBigUint64(32,true));size=Number(record.getBigUint64(40,true));offset=Number(record.getBigUint64(48,true));
    }
  }
  if(offset+size>blob.size)throw new Error('This ZIP archive is incomplete.');
  const directory=await bytes(offset,offset+size),list=new DataView(directory.buffer),entries=[];
  for(let at=0,i=0;i<count&&at+46<=directory.length;i++){
    if(list.getUint32(at,true)!==0x02014b50)throw new Error('This ZIP archive is damaged.');
    const flags=list.getUint16(at+8,true),method=list.getUint16(at+10,true);
    let compressed=list.getUint32(at+20,true),length=list.getUint32(at+24,true),local=list.getUint32(at+42,true);
    const nameLength=list.getUint16(at+28,true),extraLength=list.getUint16(at+30,true),commentLength=list.getUint16(at+32,true);
    const name=utf8.decode(directory.subarray(at+46,at+46+nameLength));
    // ZIP64 sizes and offsets, in the order of the fields that overflowed.
    for(let e=at+46+nameLength;e+4<=at+46+nameLength+extraLength;){
      const id=list.getUint16(e,true),len=list.getUint16(e+2,true);
      if(id===1){
        let p=e+4;
        if(length===0xffffffff){length=Number(list.getBigUint64(p,true));p+=8;}
        if(compressed===0xffffffff){compressed=Number(list.getBigUint64(p,true));p+=8;}
        if(local===0xffffffff)local=Number(list.getBigUint64(p,true));
      }
      e+=4+len;
    }
    entries.push({name:name.replace(/\\/g,'/'),dir:name.endsWith('/'),method,encrypted:Boolean(flags&1),compressed,size:length,local});
    at+=46+nameLength+extraLength+commentLength;
  }
  async function read(entry){
    if(entry.encrypted)throw new Error('Password-protected ZIP entries cannot be imported.');
    const head=new DataView((await bytes(entry.local,entry.local+30)).buffer);
    if(head.getUint32(0,true)!==0x04034b50)throw new Error('This ZIP archive is damaged.');
    const start=entry.local+30+head.getUint16(26,true)+head.getUint16(28,true);
    const data=blob.slice(start,start+entry.compressed);
    if(entry.method===0)return new Uint8Array(await data.arrayBuffer());
    if(entry.method!==8)throw new Error('This ZIP archive uses a compression method that cannot be read here.');
    const stream=data.stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return {entries,read};
}
// Every file in a small archive, as {path: bytes}. Office files are small archives.
export async function unzipAll(source){
  const zip=await openZip(source),files={};
  for(const entry of zip.entries)if(!entry.dir)files[entry.name]=await zip.read(entry);
  return files;
}
