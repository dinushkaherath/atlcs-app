// Saving straight to the photo library. iPhone and iPad offer it only through the share sheet
// ("Save Image", "Save Video"), and only with the files themselves attached, shared from a tap:
// so files are fetched first and the share sheet opens on the tap that follows.
// Elsewhere an ordinary download is used (Android galleries show the Downloads folder).
export const shareLimit=400*1048576;

export function photoLibrary(){
  const apple=/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  return apple&&typeof navigator.share==='function'&&typeof navigator.canShare==='function';
}

// Reads a file with progress (0 to 1) when the size is known.
export async function fetchFile(url,name,type,{signal,progress}={}){
  const response=await fetch(url,{signal,credentials:'same-origin'});
  if(!response.ok)throw new Error('The file could not be loaded.');
  const total=Number(response.headers.get('content-length'))||0;
  let blob;
  if(response.body&&total&&progress){
    const reader=response.body.getReader(),parts=[];
    let received=0;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      parts.push(value);received+=value.byteLength;progress(Math.min(1,received/total));
    }
    blob=new Blob(parts,{type});
  }else blob=await response.blob();
  return new File([blob],name,{type:type||blob.type});
}

export const canShareFiles=files=>{try{return files.length>0&&navigator.canShare({files});}catch{return false;}};

// Opens the share sheet. Returns 'shared', 'cancelled' or 'failed'.
export async function shareFiles(files){
  try{await navigator.share({files});return 'shared';}
  catch(error){return error?.name==='AbortError'?'cancelled':'failed';}
}
