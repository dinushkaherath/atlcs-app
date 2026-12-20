import {createUniver,LocaleType,mergeLocales} from '@univerjs/presets';
import {UniverSheetsCorePreset,UniverMobileUIPlugin,UniverSheetsMobileUIPlugin,UniverUIPlugin,UniverSheetsUIPlugin} from '@univerjs/preset-sheets-core';
import {UniverSheetsFilterPreset} from '@univerjs/preset-sheets-filter';
import {UniverSheetsSortPreset} from '@univerjs/preset-sheets-sort';
import core from '@univerjs/preset-sheets-core/locales/en-US';
import filter from '@univerjs/preset-sheets-filter/locales/en-US';
import sort from '@univerjs/preset-sheets-sort/locales/en-US';
import '@univerjs/preset-sheets-core/lib/index.css';
import '@univerjs/preset-sheets-filter/lib/index.css';
import '@univerjs/preset-sheets-sort/lib/index.css';
// Phones get Univer's mobile workbench: a finger drag scrolls instead of selecting, pinch zooms,
// selections have handles and the toolbar opens as a drawer. Tablets and computers keep the desktop one.
// The app window's shorter side is under 600px on a phone in either orientation; iPads are wider.
export const phone=()=>{
 let view=window;
 try{view=window.top;void view.innerWidth;}catch{view=window;}
 return matchMedia('(pointer:coarse)').matches&&Math.min(view.innerWidth,view.innerHeight)<600;
};
export function create(container){
 const mobile=phone();
 const preset=UniverSheetsCorePreset({container,footer:{sheetBar:true,statisticBar:false,menus:false,zoomSlider:false},disableAutoFocus:mobile});
 if(mobile)preset.plugins=preset.plugins.map(entry=>{
   const [plugin,config]=Array.isArray(entry)?entry:[entry];
   const swap=plugin===UniverUIPlugin?UniverMobileUIPlugin:plugin===UniverSheetsUIPlugin?UniverSheetsMobileUIPlugin:plugin;
   return config?[swap,config]:swap;
 });
 return createUniver({locale:LocaleType.EN_US,locales:{[LocaleType.EN_US]:mergeLocales(core,filter,sort)},presets:[
 preset,UniverSheetsFilterPreset(),UniverSheetsSortPreset()]});
}

// Touch on the desktop workbench (iPads, touch laptops). Univer treats every finger drag there as a selection,
// so a drag scrolls instead, two fingers zoom, a tap selects, a double tap edits, and press and hold, then drag, selects a range.
// Mouse and pen input is untouched. Events this layer replays to Univer are marked so it lets them through.
function touchGestures(root,api,book){
  const replayed=new WeakSet(),touches=new Map();
  let gesture=null,hold=0,inertia=0,lastTap=null;
  const sheetCanvas=target=>target instanceof HTMLCanvasElement&&target.id.startsWith('univer-sheet-main-canvas');
  const zoom=()=>book.getActiveSheet().getZoom?.()||1;
  const scroll=(dx,dy)=>{if(dx||dy)void api.executeCommand('sheet.command.set-scroll-relative',{offsetX:dx,offsetY:dy});};
  function replay(type,source,x,y){
    const event=new PointerEvent(type,{bubbles:true,cancelable:true,composed:true,pointerId:source.pointerId,pointerType:'touch',isPrimary:true,
      clientX:x,clientY:y,screenX:x,screenY:y,button:type==='pointermove'?-1:0,buttons:type==='pointerup'?0:1,width:1,height:1,pressure:type==='pointerup'?0:.5});
    replayed.add(event);source.target.dispatchEvent(event);
  }
  function stopInertia(){cancelAnimationFrame(inertia);inertia=0;}
  function glide(vx,vy){
    const step=()=>{
      vx*=.94;vy*=.94;
      if(Math.hypot(vx,vy)<.3){inertia=0;return;}
      scroll(vx,vy);inertia=requestAnimationFrame(step);
    };
    inertia=requestAnimationFrame(step);
  }
  const spread=()=>{const [a,b]=[...touches.values()];return Math.hypot(a.x-b.x,a.y-b.y)||1;};
  const swallow=event=>{event.stopImmediatePropagation();if(event.cancelable)event.preventDefault();};
  function down(event){
    if(event.pointerType!=='touch'||replayed.has(event)||!sheetCanvas(event.target))return;
    stopInertia();
    touches.set(event.pointerId,{x:event.clientX,y:event.clientY});
    if(touches.size===2&&gesture?.mode!=='select'){
      clearTimeout(hold);gesture={mode:'pinch',spread:spread(),zoom:zoom()};swallow(event);return;
    }
    if(touches.size>1)return;
    gesture={mode:'wait',event,x:event.clientX,y:event.clientY,lastX:event.clientX,lastY:event.clientY,time:performance.now(),vx:0,vy:0};
    swallow(event);
    // Press and hold hands the touch to Univer, so a drag then selects a range.
    hold=setTimeout(()=>{
      if(gesture?.mode!=='wait')return;
      gesture.mode='select';replay('pointerdown',gesture.event,gesture.x,gesture.y);
    },450);
  }
  function move(event){
    if(event.pointerType!=='touch'||replayed.has(event)||!touches.has(event.pointerId)||!gesture)return;
    touches.set(event.pointerId,{x:event.clientX,y:event.clientY});
    if(gesture.mode==='select')return;
    swallow(event);
    if(gesture.mode==='pinch'){
      if(touches.size<2)return;
      const next=Math.min(2,Math.max(.5,Math.round(gesture.zoom*spread()/gesture.spread*20)/20));
      if(Math.abs(next-zoom())>=.05)book.getActiveSheet().zoom(next);
      return;
    }
    if(gesture.mode==='wait'){
      if(Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)<8)return;
      clearTimeout(hold);gesture.mode='scroll';
    }
    const now=performance.now(),k=zoom(),dx=(gesture.lastX-event.clientX)/k,dy=(gesture.lastY-event.clientY)/k,dt=Math.max(1,now-gesture.time);
    scroll(dx,dy);
    gesture.vx=gesture.vx*.3+dx/dt*16*.7;gesture.vy=gesture.vy*.3+dy/dt*16*.7;
    gesture.lastX=event.clientX;gesture.lastY=event.clientY;gesture.time=now;
  }
  function up(event){
    if(event.pointerType!=='touch'||replayed.has(event)||!touches.has(event.pointerId))return;
    touches.delete(event.pointerId);
    const current=gesture;
    if(!current||current.mode==='select'){if(!touches.size)gesture=null;return;}
    swallow(event);
    if(touches.size)return;
    clearTimeout(hold);gesture=null;
    if(current.mode==='scroll'&&event.type==='pointerup'&&performance.now()-current.time<80)glide(current.vx,current.vy);
    if(current.mode!=='wait'||event.type!=='pointerup')return;
    // A tap selects the cell; a second tap there soon after opens it for typing.
    replay('pointerdown',current.event,current.x,current.y);replay('pointerup',current.event,current.x,current.y);
    const now=performance.now();
    if(lastTap&&now-lastTap.time<400&&Math.hypot(current.x-lastTap.x,current.y-lastTap.y)<24){
      const dbl=new MouseEvent('dblclick',{bubbles:true,cancelable:true,clientX:current.x,clientY:current.y,detail:2});
      current.event.target.dispatchEvent(dbl);lastTap=null;
    }else lastTap={x:current.x,y:current.y,time:now};
  }
  const options={capture:true,passive:false};
  root.addEventListener('pointerdown',down,options);
  root.addEventListener('pointermove',move,options);
  root.addEventListener('pointerup',up,options);
  root.addEventListener('pointercancel',up,options);
  // Without this the browser may take the drag for itself and cancel the touch.
  const style=document.createElement('style');
  style.textContent='#book canvas{touch-action:none}';
  document.head.append(style);
  return ()=>{
    stopInertia();clearTimeout(hold);style.remove();
    for(const [type,handler] of [['pointerdown',down],['pointermove',move],['pointerup',up],['pointercancel',up]])root.removeEventListener(type,handler,options);
  };
}

// Normalize user cells into the existing ACS row model. Keep formatting separate
// so simultaneous edits of different cells still merge by row and column.
function input(value){
  if(value.startsWith('='))return {f:value};
  if(value!==''&&Number.isFinite(Number(value))&&String(Number(value))===value)return {v:Number(value),t:2};
  return {v:value,t:1};
}
// The first sheet keeps the original `rows` and `grid`, so older readers still see it. Others are in `sheets`.
export const W=52,H=1000;
const sheetData=(id,name,rows,grid={})=>{
  const cellData={};
  rows.forEach((line,r)=>line.forEach((value,c)=>{
    const s=grid.format?.[r]?.[c];
    if(value||s!=null)(cellData[r]??={})[c]={...input(value),s};
  }));
  return {id,name,rowCount:H,columnCount:W,cellData,columnData:grid.columns||{},rowData:grid.heights||{},mergeData:grid.merges||[],freeze:grid.freeze};
};
function mount(content,editable,changed,select){
  const {univer,univerAPI:api}=create(document.querySelector('#book'));
  const ready=new Promise(resolve=>{
    const timer=setTimeout(resolve,4000);
    api.addEvent(api.Event.LifeCycleChanged,({stage})=>{
      if(stage>=2){clearTimeout(timer);requestAnimationFrame(()=>requestAnimationFrame(resolve));}
    });
  });
  const {rows,grid={}}=content,extra=content.sheets??[];
  const sheets={main:sheetData('main',content.sheet||'Sheet 1',rows,grid)};
  for(const tab of extra)sheets[tab.id]=sheetData(tab.id,tab.name,tab.rows,tab.grid);
  // Styles are shared by every sheet in a workbook.
  const styles=Object.assign({},...extra.map(tab=>tab.grid?.styles||{}),grid.styles||{});
  const book=api.createWorkbook({id:'acs',name:'Team Library',sheetOrder:['main',...extra.map(tab=>tab.id)],sheets,styles,
    resources:[...(grid.filters||[])]});
  const sheetIndex=()=>book.getSheets().findIndex(tab=>tab.getSheetId()===book.getActiveSheet().getSheetId());
  if(!editable)book.setEditable(false);
  // The phone menu opens on its Insert tab, which is empty without pictures and charts. Offer rows and columns there.
  else if(phone())for(const [id,title,icon,insert] of [
    ['row-above','Row above','InsertRowAboveDoubleIcon',(tab,cell)=>tab.insertRowBefore(cell.getRow())],
    ['row-below','Row below','InsertRowBelowDoubleIcon',(tab,cell)=>tab.insertRowAfter(cell.getLastRow())],
    ['column-left','Column left','LeftInsertColumnDoubleIcon',(tab,cell)=>tab.insertColumnBefore(cell.getColumn())],
    ['column-right','Column right','RightInsertColumnDoubleIcon',(tab,cell)=>tab.insertColumnAfter(cell.getLastColumn())]])
    api.createMenu({id:'acs.insert-'+id,title,icon,action(){
      const tab=book.getActiveSheet(),cell=tab.getSelection()?.getActiveRange();
      if(cell)insert(tab,cell);
    }}).appendTo('ribbon.insert.cell');
  const gestures=phone()?null:touchGestures(document.querySelector('#book'),api,book);
  let updating=false,marks=[],dirty=false,range,peersNow=[],leaderNow=null;
  // A new tab is named like the first one, "Sheet 2", rather than Univer's "Sheet1".
  const created=api.addEvent(api.Event.SheetCreated,({worksheet})=>{
    if(updating||!/^Sheet\d+$/.test(worksheet.getSheetName()))return;
    const names=new Set(book.getSheets().map(tab=>tab.getSheetName()));
    let n=2;while(names.has('Sheet '+n))n++;
    worksheet.setName('Sheet '+n);
  });
  const selection=api.addEvent(api.Event.SelectionChanged,event=>{
    range=event.selections[0];
    if(range)select({field:'cell',index:sheetIndex(),start:range.startRow*W+range.startColumn,end:range.endRow*W+range.endColumn});
  });
  const listener=book.onCommandExecuted(command=>{
    if(command.id==='sheet.operation.set-worksheet-active'){paint();return;}
    if(editable&&!updating&&command.type===2&&!/formula-calculation|set-formula-calculation-result|set-formula-data|set-formula-dependency/.test(command.id)){
      dirty=true;changed();
    }
  });
  function read(s){
    const format={},cells=[];
    let height=1,width=1;
    for(const [r,line] of Object.entries(s.cellData||{})){
      for(const [c,cell] of Object.entries(line)){
        if(!cell)continue;
        const value=String(cell.f??cell.v??cell.p?.body?.dataStream?.trimEnd()??'');
        if(!value&&cell.s==null)continue;
        if(+r>=H||+c>=W||value.length>4000)throw new Error('Keep data within A1:AZ1000 and 4,000 characters per cell.');
        if(cell.s!=null)(format[r]??={})[c]=cell.s;
        height=Math.max(height,+r+1);width=Math.max(width,+c+1);cells.push([r,c,value]);
      }
    }
    return {format,cells,height,width};
  }
  function snapshot(){
    const data=book.save(),order=data.sheetOrder;
    if(order.length>20)throw new Error('A spreadsheet can have up to 20 sheets.');
    const tabs=order.map((id,i)=>{
      const s=data.sheets[id],{format,cells,height,width}=read(s);
      // Keep the first sheet at least as large as it was, so a cleared cell is saved as empty.
      const h=i===0?Math.max(height,rows.length):Math.max(height,10),w=i===0?Math.max(width,rows[0].length):Math.max(width,6);
      const values=Array.from({length:h},()=>Array(w).fill(''));
      for(const [r,c,value] of cells)values[r][c]=value;
      return {id:i===0?'main':id,name:String(s.name||'Sheet '+(i+1)).slice(0,60),rows:values,grid:{format,styles:data.styles,columns:s.columnData,heights:s.rowData,merges:s.mergeData,freeze:s.freeze,
        filters:i===0?(data.resources||[]).filter(res=>res.name==='SHEET_FILTER_PLUGIN'):[]}};
    });
    dirty=false;
    const [first,...rest]=tabs;
    // Only the first sheet carries the shared styles.
    for(const tab of rest)tab.grid.styles={};
    return {rows:first.rows,grid:first.grid,...(first.name!=='Sheet 1'?{sheet:first.name}:{}),...(rest.length?{sheets:rest}:{})};
  }
  function paint(){
    marks.forEach(m=>m.dispose());marks=[];
    const current=sheetIndex(),tab=book.getActiveSheet();
    for(const peer of peersNow){
      if((peer.index??0)!==current)continue;
      const a=peer.start,b=peer.end,r=Math.floor(a/W),c=a%W,y=Math.floor(b/W),x=b%W;
      if(peer.session===leaderNow)tab.scrollToCell(y,x);
      const rect=tab.getRange(Math.min(r,y),Math.min(c,x),Math.abs(r-y)+1,Math.abs(c-x)+1);
      marks.push(rect.highlight({stroke:peer.color,fill:peer.color+'26',strokeWidth:2}));
    }
  }
  const layout=value=>JSON.stringify([value.grid,value.sheet,(value.sheets??[]).map(tab=>[tab.id,tab.name,tab.grid])]);
  return {
    ready,
    // Find and replace in cell values, across every sheet, for the editor's find bar. Formulas are found by their results
    // but never replaced, so a replacement cannot break a calculation.
    finder:(()=>{
      let query='',matches=[],at=-1;
      const fold=text=>String(text??'').toLowerCase();
      const collect=()=>{
        matches=[];
        const needle=fold(query);
        if(!needle)return;
        book.getSheets().forEach((tab,s)=>{
          const rows=tab.getLastRow()+1,cols=tab.getLastColumn()+1;
          if(rows<1||cols<1)return;
          tab.getRange(0,0,rows,cols).getValues().forEach((line,r)=>line.forEach((value,c)=>{
            if(matches.length<5000&&fold(value).includes(needle))matches.push({s,r,c});
          }));
        });
      };
      const tabOf=m=>book.getSheets()[m.s];
      const label=m=>m&&tabOf(m).getSheetName()+'!'+String.fromCharCode(65+m.c%26).replace(/^/,m.c>=26?String.fromCharCode(64+Math.floor(m.c/26)):'')+(m.r+1);
      const report=()=>({count:matches.length,index:at,cell:label(matches[at])});
      const show=()=>{
        const m=matches[at];
        if(!m)return;
        const tab=tabOf(m);
        if(book.getActiveSheet().getSheetId()!==tab.getSheetId())tab.activate();
        tab.getRange(m.r,m.c).activate();
        void api.executeCommand('sheet.command.scroll-to-cell',{range:{startRow:m.r,startColumn:m.c,endRow:m.r,endColumn:m.c}}).catch(()=>{});
      };
      const go=i=>{if(!matches.length)return report();at=(i+matches.length)%matches.length;show();return report();};
      const swap=(m,text)=>{
        const cell=tabOf(m).getRange(m.r,m.c);
        if(cell.getFormula())return false;
        const value=String(cell.getValue()??''),needle=fold(query);
        let out='',from=0;
        for(let i=fold(value).indexOf(needle);i>=0;i=fold(value).indexOf(needle,i+needle.length)){out+=value.slice(from,i)+text;from=i+needle.length;}
        cell.setValue(out+value.slice(from));
        return true;
      };
      return {
        find(value){
          query=value;collect();
          const here=book.getActiveSheet().getSheetId(),index=book.getSheets().findIndex(tab=>tab.getSheetId()===here);
          at=Math.max(0,matches.findIndex(m=>m.s>=index));
          return matches.length?go(at):report();
        },
        next:()=>go(at+1),previous:()=>go(at-1),
        replace(text){const m=matches[at];if(!m||!editable)return report();swap(m,text);collect();return go(Math.min(at,matches.length-1));},
        replaceAll(text){
          if(!editable)return {...report(),replaced:0};
          let replaced=0;for(const m of matches)if(swap(m,text))replaced++;
          collect();at=-1;return {...report(),replaced};
        },
        clear(){query='';matches=[];at=-1;}
      };
    })(),
    flush:()=>dirty?snapshot():null,
    finish:async()=>{if(book.isCellEditing())await book.endEditingAsync(true);},
    // The first sheet's calculated values, for CSV and Excel copies.
    values:(h,w)=>book.getSheets()[0].getRange(0,0,h,w).getValues().map(line=>line.map(v=>String(v??''))),
    // Every sheet's calculated values.
    allValues:()=>book.getSheets().map((tab,i)=>{
      const source=i===0?rows:(content.sheets?.[i-1]?.rows??[['']]);
      const h=Math.max(1,source.length),w=Math.max(1,source[0]?.length??1);
      return {name:tab.getSheetName(),values:tab.getRange(0,0,h,w).getValues().map(line=>line.map(v=>String(v??'')))};
    }),
    editing:()=>book.isCellEditing(),
    // The range a chart would use: the selected cells, or the sheet's filled block when one cell is selected.
    chartRange(){
      let r=range;
      if(!r||r.startRow===r.endRow&&r.startColumn===r.endColumn){
        const tab=book.getActiveSheet(),values=tab.getRange(0,0,H,W).getValues();
        let r2=0,c2=0;
        values.forEach((line,i)=>line.forEach((v,j)=>{if(v!==null&&v!==undefined&&String(v)!==''){r2=Math.max(r2,i);c2=Math.max(c2,j);}}));
        r={startRow:0,startColumn:0,endRow:r2,endColumn:c2};
      }
      return {sheet:sheetIndex(),r1:r.startRow,c1:r.startColumn,r2:Math.min(r.endRow,r.startRow+199),c2:Math.min(r.endColumn,r.startColumn+11)};
    },
    // Calculated values of a saved range, or null when that sheet is gone.
    read({sheet,r1,c1,r2,c2}){
      const tab=book.getSheets()[sheet];
      return tab?tab.getRange(r1,c1,r2-r1+1,c2-c1+1).getValues().map(line=>line.map(v=>String(v??''))):null;
    },
    sheetNames:()=>book.getSheets().map(tab=>tab.getSheetName()),
    update(previous,next){
      if(layout(previous)!==layout(next))return false;
      updating=true;
      try{
        const pairs=[[previous.rows,next.rows],...(next.sheets??[]).map((tab,i)=>[previous.sheets[i].rows,tab.rows])];
        book.getSheets().forEach((tab,i)=>{
          const [before,after]=pairs[i]??[[],[]],edits={};
          for(let r=0;r<Math.max(before.length,after.length);r++){
            for(let c=0;c<W;c++){
              const v=after[r]?.[c]??'';
              if((before[r]?.[c]??'')!==v)(edits[r]??={})[c]={v:null,f:null,...input(v)};
            }
          }
          if(Object.keys(edits).length)tab.getRange(0,0,H,W).setValues(edits);
        });
        return true;
      }finally{updating=false;}
    },
    highlight(peers,leader){peersNow=peers;leaderNow=leader;paint();},
    destroy(){gestures?.();created.dispose();selection.dispose();listener.dispose();univer.dispose();}
  };
}
window.frameElement?.startBook?.(mount);
