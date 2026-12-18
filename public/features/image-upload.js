export async function thumbnailData(file,maxDimension=800) {
  if (file.size>20*1024*1024) throw new Error('Choose an image under 20 MB.');
  if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('Choose a JPEG, PNG or WebP image.');
  const bitmap=await createImageBitmap(file);
  try {
    const canvas=document.createElement('canvas'),scale=Math.min(1,maxDimension/Math.max(bitmap.width,bitmap.height));
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(bitmap,0,0,canvas.width,canvas.height);
    for (const quality of [.85,.7,.55,.4]) {
      const value=canvas.toDataURL('image/jpeg',quality);
      if (value.length<345000) return value;
    }
    throw new Error('Choose a smaller image.');
  } finally {bitmap.close();}
}

export function homePhotoPreview(image) {
  const scale=Math.min(1,128/Math.max(image.naturalWidth,image.naturalHeight));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
  canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
  const context=canvas.getContext('2d');
  context.fillStyle='#fff';
  context.fillRect(0,0,canvas.width,canvas.height);
  context.drawImage(image,0,0,canvas.width,canvas.height);
  return canvas.toDataURL('image/jpeg',.55);
}

// Center the chosen line in a cover crop, without exposing empty space.
export function homePhotoPosition(centerLine,width,height,imageWidth,imageHeight){
  if(centerLine==null||!width||!height||!imageWidth||!imageHeight)return 54;
  const scaledHeight=imageHeight*Math.max(width/imageWidth,height/imageHeight);
  const overflow=scaledHeight-height;
  if(overflow<=0)return 50;
  return Math.max(0,Math.min(100,(scaledHeight*centerLine/100-height/2)/overflow*100));
}
