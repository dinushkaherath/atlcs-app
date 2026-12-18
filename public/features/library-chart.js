// A chart of the selected spreadsheet cells: the first column names the categories and each other numeric column is a series.
import {esc,showDialog} from '../ui.js';
import {modal} from './staff-ui.js';

const palette=['#2f6db5','#d9822b','#3d9970','#c0392b','#8e6bbf','#7f8c8d','#c9a227','#16a5a5'];
const number=value=>{const n=Number(String(value).replace(/[$,%\s]/g,''));return String(value).trim()!==''&&Number.isFinite(n)?n:null;};

// Which rows and columns of a range a chart uses: whether the first kept row is a header, whether
// column 0 names the categories, and which columns are series. `rows` lists the kept row offsets.
export function chartPlan(cells){
  const rows=cells.map((row,i)=>i).filter(i=>cells[i].some(cell=>String(cell).trim()));
  if(!rows.length)return null;
  // Years such as 2026 still count as header names when the row starts with a label.
  const year=cell=>/^(19|20)\d\d$/.test(String(cell).trim());
  const first=cells[rows[0]],labelled=String(first[0]??'').trim()!==''&&number(first[0])===null;
  const header=rows.length>1&&(first.every(cell=>number(cell)===null)||labelled&&first.slice(1).every(cell=>number(cell)===null||year(cell))&&first.slice(1).some(year));
  const body=header?rows.slice(1):rows;
  const width=Math.max(...body.map(r=>cells[r].length));
  const columns=[];
  for(let c=1;c<width;c++)if(body.some(r=>number(cells[r][c])!==null))columns.push(c);
  // One column of numbers with no labels charts itself.
  if(!columns.length&&body.some(r=>number(cells[r][0])!==null))return {header,labels:false,columns:[0],rows:body};
  return columns.length?{header,labels:true,columns,rows:body}:null;
}
// Rows of strings to {labels,series}.
export function chartData(cells){
  const plan=chartPlan(cells);
  if(!plan)return null;
  const head=plan.header?cells[cells.findIndex(row=>row.some(cell=>String(cell).trim()))]:null;
  return {labels:plan.rows.map((r,i)=>plan.labels?String(cells[r][0]??''):String(i+1)),
    series:plan.columns.map(c=>({name:String(head?.[c]??(plan.labels?'Series '+c:'Values')),values:plan.rows.map(r=>number(cells[r][c])??0)}))};
}

const scale=(max,min)=>{
  const span=Math.max(1e-9,max-min),step=10**Math.floor(Math.log10(span/4)),nice=[1,2,5,10].map(m=>m*step).find(s=>span/s<=6)??step*10;
  return {lo:Math.floor(min/nice)*nice,hi:Math.ceil(max/nice)*nice,step:nice};
};
const fmt=n=>Math.abs(n)>=1000?n.toLocaleString():String(Math.round(n*100)/100);

export function chartSvg(data,type,title=''){
  const W=720,H=420,left=64,right=20,top=title?48:24,bottom=data.series.length>1||type==='pie'?84:60;
  const parts=[`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Arial, sans-serif" font-size="12"><rect width="${W}" height="${H}" fill="#fff"/>`];
  if(title)parts.push(`<text x="${W/2}" y="28" text-anchor="middle" font-size="16" font-weight="bold" fill="#222">${esc(title)}</text>`);
  const legend=(names)=>{
    let x=left;
    names.forEach((name,i)=>{
      const label=esc(name.slice(0,24));
      parts.push(`<rect x="${x}" y="${H-28}" width="12" height="12" fill="${palette[i%palette.length]}"/><text x="${x+16}" y="${H-18}" fill="#333">${label}</text>`);
      x+=28+Math.min(24,name.length)*7;
    });
  };
  if(type==='pie'){
    const values=data.series[0].values.map(v=>Math.max(0,v)),total=values.reduce((a,b)=>a+b,0)||1;
    const cx=W/2,cy=top+(H-top-bottom)/2,r=Math.min(W,H-top-bottom)/2-8;
    let angle=-Math.PI/2;
    values.forEach((v,i)=>{
      const next=angle+v/total*Math.PI*2,large=next-angle>Math.PI?1:0;
      const [x1,y1,x2,y2]=[cx+r*Math.cos(angle),cy+r*Math.sin(angle),cx+r*Math.cos(next),cy+r*Math.sin(next)];
      parts.push(v>=total?`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${palette[i%palette.length]}"/>`:
        `<path d="M${cx},${cy}L${x1.toFixed(1)},${y1.toFixed(1)}A${r},${r} 0 ${large} 1 ${x2.toFixed(1)},${y2.toFixed(1)}Z" fill="${palette[i%palette.length]}" stroke="#fff"/>`);
      angle=next;
    });
    legend(data.labels.map((label,i)=>label+' ('+Math.round(values[i]/total*100)+'%)'));
    return parts.join('')+'</svg>';
  }
  const all=data.series.flatMap(s=>s.values),{lo,hi,step}=scale(Math.max(0,...all),Math.min(0,...all));
  const plotW=W-left-right,plotH=H-top-bottom,y=v=>top+plotH-(v-lo)/(hi-lo||1)*plotH;
  for(let v=lo;v<=hi+step/2;v+=step)parts.push(`<line x1="${left}" x2="${W-right}" y1="${y(v)}" y2="${y(v)}" stroke="#e3e3e3"/><text x="${left-8}" y="${y(v)+4}" text-anchor="end" fill="#555">${fmt(v)}</text>`);
  const n=data.labels.length,band=plotW/n,every=Math.ceil(n/16);
  data.labels.forEach((label,i)=>{if(i%every===0)parts.push(`<text x="${left+band*(i+.5)}" y="${top+plotH+18}" text-anchor="middle" fill="#333">${esc(label.slice(0,14))}</text>`);});
  data.series.forEach((s,k)=>{
    const color=palette[k%palette.length];
    if(type==='line'){
      parts.push(`<polyline fill="none" stroke="${color}" stroke-width="2.5" points="${s.values.map((v,i)=>(left+band*(i+.5)).toFixed(1)+','+y(v).toFixed(1)).join(' ')}"/>`);
      s.values.forEach((v,i)=>parts.push(`<circle cx="${left+band*(i+.5)}" cy="${y(v)}" r="3" fill="${color}"/>`));
    }else{
      const bar=band*.8/data.series.length;
      s.values.forEach((v,i)=>{const x=left+band*i+band*.1+bar*k,a=y(Math.max(0,v)),b=y(Math.min(0,v));parts.push(`<rect x="${x.toFixed(1)}" y="${a.toFixed(1)}" width="${Math.max(1,bar-1).toFixed(1)}" height="${Math.max(0,b-a).toFixed(1)}" fill="${color}"/>`);});
    }
  });
  parts.push(`<line x1="${left}" x2="${W-right}" y1="${y(0)}" y2="${y(0)}" stroke="#999"/>`);
  if(data.series.length>1)legend(data.series.map(s=>s.name));
  return parts.join('')+'</svg>';
}

const letters=n=>(n>=26?String.fromCharCode(64+Math.floor(n/26)):'')+String.fromCharCode(65+n%26);
export const rangeName=(c,names=[])=>(names[c.sheet]?names[c.sheet]+'!':'')+letters(c.c1)+(c.r1+1)+':'+letters(c.c2)+(c.r2+1);
const png=(svg,name)=>{
  const img=new Image(),url=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
  img.onload=()=>{
    const canvas=Object.assign(document.createElement('canvas'),{width:1440,height:840});
    canvas.getContext('2d').drawImage(img,0,0,1440,840);URL.revokeObjectURL(url);
    canvas.toBlob(blob=>{const a=Object.assign(document.createElement('a'),{href:URL.createObjectURL(blob),download:(name||'Chart')+'.png'});a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);},'image/png');
  };
  img.src=url;
};
const draw=(book,chart)=>{
  const rows=book.read(chart),data=rows&&chartData(rows);
  return data?chartSvg(data,chart.type,chart.title):'<p class="muted">No numbers in '+esc(rangeName(chart,book.sheetNames()))+' yet.</p>';
};

// A new chart of the selection, which editors can save in the spreadsheet.
export function chartDialog(host,{book,content,editable,changed,name,saved}){
  const chart={type:'bar',title:name,...book.chartRange()};
  if(!chartData(book.read(chart)??[]))throw new Error('Select cells with numbers to chart. The first column can name the categories.');
  const full=(content.charts?.length??0)>=10;
  const dialog=modal(host,'Chart',`<div class="stack library-chart">
    <div class="staff-row"><label>Type <select data-chart-type><option value="bar">Bar</option><option value="line">Line</option><option value="pie">Pie</option></select></label>
      <label class="field">Title<input data-chart-title maxlength="80" value="${esc(name)}"></label></div>
    <div class="library-chart-view" data-chart></div>
    <small class="muted">Charts ${esc(rangeName(chart,book.sheetNames()))}. Select cells first to chart others. Pie uses the first series.</small>
    <div class="staff-row staff-between"><button type="button" class="button outline" data-chart-png>Download PNG</button>
      ${editable?`<button type="button" class="button primary" data-chart-save ${full?'disabled':''}>${full?'10 charts saved':'Save in spreadsheet'}</button>`:''}</div></div>`);
  const view=dialog.querySelector('[data-chart]'),title=dialog.querySelector('[data-chart-title]');
  const paint=()=>{chart.title=title.value.trim();view.innerHTML=draw(book,chart);};
  dialog.querySelector('[data-chart-type]').onchange=event=>{chart.type=event.target.value;paint();};
  title.oninput=paint;
  dialog.querySelector('[data-chart-png]').onclick=()=>png(draw(book,chart),chart.title||name);
  const save=dialog.querySelector('[data-chart-save]');
  if(save)save.onclick=()=>{
    (content.charts??=[]).push({id:Math.random().toString(36).slice(2,10),...chart,title:chart.title});
    changed();dialog.close();saved?.();
  };
  dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
  paint();showDialog(dialog);
  return dialog;
}

// Every saved chart, drawn from the spreadsheet's current values.
export function chartsDialog(host,{book,content,editable,changed,name}){
  const dialog=modal(host,'Charts','<div class="stack library-charts" data-charts></div>');
  const list=dialog.querySelector('[data-charts]');
  const paint=()=>{
    const names=book.sheetNames();
    list.innerHTML=(content.charts??[]).map((chart,i)=>`<section class="library-chart-card" data-index="${i}">
      <div class="staff-row staff-between"><strong>${esc(chart.title||'Untitled chart')}</strong><small class="muted">${esc(rangeName(chart,names))}</small></div>
      <div class="library-chart-view">${draw(book,chart)}</div>
      <div class="staff-row"><button type="button" class="button outline" data-png>Download PNG</button>
        ${editable?'<button type="button" class="button outline danger" data-remove>Remove</button>':''}</div></section>`).join('')||
      '<p class="muted">No saved charts. Select cells and choose Chart to make one.</p>';
  };
  list.addEventListener('click',event=>{
    const card=event.target.closest('[data-index]');if(!card)return;
    const chart=content.charts[card.dataset.index];
    if(event.target.closest('[data-png]'))png(draw(book,chart),chart.title||name);
    if(event.target.closest('[data-remove]')){
      content.charts.splice(card.dataset.index,1);
      if(!content.charts.length)delete content.charts;
      changed();paint();
    }
  });
  dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
  paint();showDialog(dialog);
  return dialog;
}
