import Konva from 'konva';
export function mount(host,slide,editing,changed){
  const width=960,height=540,stage=new Konva.Stage({container:host,width,height});
  const layer=new Konva.Layer();stage.add(layer);
  const colors={blue:['#153251','#ffffff'],forest:['#164737','#ffffff'],paper:['#fffaf0','#342e26']};
  const [bg,fg]=colors[slide.theme];
  layer.add(new Konva.Rect({width,height,fill:bg,listening:false}));
  const nodes=new Map();
  const transformer=new Konva.Transformer({rotateEnabled:false,keepRatio:false,flipEnabled:false,anchorSize:12,boundBoxFunc:(old,n)=>n.width<8||n.height<8?old:n});
  let current=null;
  // An ellipse is placed by its centre; the rest by their top-left corner.
  const round=node=>node instanceof Konva.Ellipse;
  function save(node){
    const id=nodes.get(node),w=node.width()*node.scaleX(),h=node.height()*node.scaleY();
    const box={x:Math.round(node.x()-(round(node)?w/2:0)),y:Math.round(node.y()-(round(node)?h/2:0)),w:Math.round(w),h:Math.round(h)};
    box.w=Math.min(width,Math.max(16,box.w));box.h=Math.min(height,Math.max(16,box.h));
    box.x=Math.min(width-box.w,Math.max(0,box.x));box.y=Math.min(height-box.h,Math.max(0,box.y));
    node.setAttrs({x:box.x+(round(node)?box.w/2:0),y:box.y+(round(node)?box.h/2:0),width:box.w,height:box.h,scaleX:1,scaleY:1});
    if(id.startsWith('b:'))Object.assign(slide.boxes.find(entry=>entry.id===id.slice(2)),box);
    else (slide.layout??={})[id]=box;
    changed();
  }
  function add(id,node){
    nodes.set(node,id);layer.add(node);
    if(editing){
      node.draggable(true);
      node.on('pointerdown',()=>{current=id;transformer.nodes([node]);});
      node.on('dragend transformend',()=>save(node));
    }
  }
  const box=(id,defaults)=>{
    const {x,y,w,h}=slide.layout?.[id]||defaults;
    return {x,y,width:w,height:h};
  };
  if(slide.layout?.shape)add('shape',new Konva.Rect({...box('shape'),fill:slide.accent||'#4f8bca',cornerRadius:12}));
  // Shapes sit behind text; free text boxes come after the title and body.
  for(const entry of slide.boxes??[]){
    if(entry.type!=='shape')continue;
    const fill=entry.color||'#4f8bca';
    add('b:'+entry.id,entry.shape==='ellipse'?new Konva.Ellipse({x:entry.x+entry.w/2,y:entry.y+entry.h/2,radiusX:entry.w/2,radiusY:entry.h/2,fill}):
      new Konva.Rect({x:entry.x,y:entry.y,width:entry.w,height:entry.h,fill,cornerRadius:8}));
  }
  const pictures=[...slide.body.matchAll(/^!\[.*?\]\(acs:([a-f0-9-]{36})\)$/gm)].map(match=>match[1]).slice(0,8);
  const media=pictures.length?[null,pictures[0]]:null;
  for(const [id,size,defaults] of [['title',48,{x:56,y:54,w:850,h:122}],['body',29,{x:56,y:190,w:media?426:850,h:312}]]){
    add(id,new Konva.Text({...box(id,defaults),fontFamily:id==='title'?'Manrope, Arial':'DM Sans, Arial',fontStyle:id==='title'?'bold':'normal',fontSize:size,lineHeight:1.2,
      fill:fg,text:slide[id].replace(/^!\[.*?\]\(acs:[^)]+\)$/gm,'').trim()||(editing?'Type '+id+' in the fields':'')}));
  }
  for(const entry of slide.boxes??[]){
    if(entry.type!=='text')continue;
    add('b:'+entry.id,new Konva.Text({x:entry.x,y:entry.y,width:entry.w,height:entry.h,fontFamily:'DM Sans, Arial',fontSize:entry.size||28,lineHeight:1.2,
      fill:entry.color||fg,text:entry.text||(editing?'Text box':'')}));
  }
  // The first picture uses the original image position; others are placed in a row until moved.
  pictures.forEach((picture,i)=>{
    const key=i?'image'+(i+1):'image',fallback=i?{x:Math.min(800,60+(i-1)*150),y:360,w:140,h:105}:{x:510,y:172,w:396,h:300};
    const img=new Image(),node=new Konva.Image({...box(key,fallback)});
    add(key,node);
    img.onload=()=>{if(node.getLayer())node.image(img);};
    img.src='/api/staff/library/'+picture;
  });
  if(editing)layer.add(transformer);
  // Canvas text does not repaint by itself when a web font arrives.
  void Promise.all(['700 48px Manrope','400 29px "DM Sans"'].map(face=>document.fonts.load(face))).then(()=>{
    for(const node of layer.find('Text'))node.setText(node.text());
    layer.batchDraw();
  }).catch(()=>{});
  const resize=()=>{const scale=host.clientWidth/width;if(scale){stage.size({width:width*scale,height:height*scale});stage.scale({x:scale,y:scale});}};
  const observer=new ResizeObserver(resize);observer.observe(host);resize();
  return {destroy(){observer.disconnect();stage.destroy();},selected:()=>current};
}
