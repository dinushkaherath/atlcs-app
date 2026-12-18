import {csvRows} from '../csv.js';
import {button,download,modal,option} from './staff-ui.js';
import {showDialog} from '../ui.js';

const ink='#19364a',blue='#245b76',muted='#546976',line='#d9e2e5';
const fontRoot='/assets/pdfjs/5.7.284/standard_fonts/LiberationSans-';

async function directoryPdf({labels,groups,date,scope,total,sheet}){
  const {default:pdf}=await import('../vendor/pdfmake.js');
  pdf.setFonts({Directory:{normal:new URL(fontRoot+'Regular.ttf',location.origin).href,
    bold:new URL(fontRoot+'Bold.ttf',location.origin).href}});
  // Add wrap opportunities to long unbroken addresses in narrow columns.
  const printable=value=>String(value??'').replace(/\S{18}(?=\S)/gu,'$&\u200b');
  const layout={
    hLineWidth:i=>i===0?0:.6,vLineWidth:()=>0,hLineColor:()=>line,
    paddingLeft:()=>8,paddingRight:()=>8,paddingTop:()=>6,paddingBottom:()=>6,
    fillColor:i=>i===0?'#e6eff2':i%2===0?'#f5f8f9':null
  };
  const content=[
    {text:'Student directory',fontSize:27,bold:true,color:ink,margin:[0,4,0,5]},
    {text:total+' '+(total===1?'student':'students')+'   ·   '+scope+'   ·   '+date,color:muted,margin:[0,0,0,17]}
  ];
  for(const {label,rows} of groups){
    const heading=text=>({text,bold:true,fontSize:9,color:blue});
    let headers,body,widths;
    if(sheet&&labels.length<=6){
      headers=labels.map(heading);
      widths=labels.map(()=>'*');
      body=rows.map(values=>values.map((value,i)=>({text:printable(value)||'—',bold:i===0})));
    }else if(!sheet){
      headers=[heading('Student name'),heading('Directory details')];
      widths=['32%','*'];
      body=rows.map(([name,...values])=>[{text:printable(name),bold:true},values.filter(Boolean).map(printable).join('   ·   ')||'—']);
    }else{
      headers=[heading('Student details')];
      widths=['*'];
      body=rows.map(([name,...values])=>{
        const stack=[{text:printable(name),fontSize:13,bold:true,color:ink}];
        for(let i=0;i<values.length;i+=3){
          const columns=values.slice(i,i+3).map((value,j)=>({width:'*',stack:[
            {text:labels[i+j+1],fontSize:8,color:muted,margin:[0,0,0,2]},
            {text:printable(value)||'—',fontSize:10}
          ]}));
          while(columns.length<3)columns.push({width:'*',text:''});
          stack.push({columns,columnGap:12,margin:[0,6,0,0]});
        }
        return [{stack}];
      });
    }
    const groupHeader=label?[{text:label,bold:true,fontSize:13,color:ink,colSpan:widths.length},...widths.slice(1).map(()=>({}))]:null;
    content.push({margin:[0,0,0,12],table:{widths,headerRows:groupHeader?2:1,dontBreakRows:true,keepWithHeaderRows:1,
      body:[...(groupHeader?[groupHeader]:[]),headers,...body]},layout});
  }
  return pdf.createPdf({
    info:{title:'ACS Student Directory',author:'Atlanta Christian Students'},
    pageSize:'LETTER',pageMargins:[36,54,36,42],defaultStyle:{font:'Directory',fontSize:10,color:ink},
    header:{margin:[36,24,36,0],columns:[{text:'ATLANTA CHRISTIAN STUDENTS',bold:true,fontSize:9,color:blue,characterSpacing:1},
      {text:'STAFF DIRECTORY',alignment:'right',fontSize:8,color:muted}]},
    footer:(page,pages)=>({margin:[36,10,36,0],columns:[{text:'ACS  /  Student directory',fontSize:8,color:muted},
      {text:page+' / '+pages,alignment:'right',fontSize:8,color:muted}]}),content
  }).getBlob();
}

export function studentExportDialog(host,{listing,query,report,readPage,sheet,alive}){
  const multiple=listing.totalPages>1;
  const pageLabel='Page '+listing.page+' of '+(listing.totalPages||1);
  const dialog=modal(host,'Export students',`<div class="stack">
    <label class="field">Students<select data-scope>${option('page',pageLabel+' ('+listing.students.length+' students)')}
    ${multiple?option('all','All matching students ('+listing.total+')'):''}</select></label>
    <div class="staff-row">${button('Download CSV','csv')}${button('Download PDF','pdf','','primary')}</div>
    <p role="status"></p></div>`);
  const status=dialog.querySelector('[role=status]'),scope=dialog.querySelector('[data-scope]');
  dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
  dialog.addEventListener('click',async event=>{
    const format=event.target.closest('[data-act]')?.dataset.act;
    if(!['csv','pdf'].includes(format)||scope.disabled)return;
    const controls=[scope,...dialog.querySelectorAll('[data-act]')];
    controls.forEach(control=>control.disabled=true);
    const all=scope.value==='all',rows=[];
    const current=()=>dialog.open&&alive();
    try{
      if(all){
        const seen=new Set();
        for(let page=1;page<=listing.totalPages;page++){
          status.textContent='Reading page '+page+' of '+listing.totalPages+'…';
          const result=await readPage({...query,page:String(page)});
          if(!current())return;
          if(result.page!==page||result.total!==listing.total||result.students.some(s=>seen.has(s.id)))throw new Error('The directory changed. Close Export and refresh the list.');
          for(const student of result.students){seen.add(student.id);rows.push(student);}
        }
        if(rows.length!==listing.total)throw new Error('The directory changed. Close Export and refresh the list.');
      }else rows.push(...listing.students);
      status.textContent='Preparing '+format.toUpperCase()+'…';
      const data=report(rows);
      const name='acs-students-'+listing.date+(all?'-all':'-page-'+listing.page);
      if(format==='csv'){
        const labels=data.groupColumn?[data.groupColumn,...data.labels]:data.labels;
        const records=data.groups.flatMap(group=>group.rows.map(row=>data.groupColumn?[group.label,...row]:row));
        download(name+'.csv','\uFEFF'+csvRows([labels,...records]));
      }else{
        const blob=await directoryPdf({...data,sheet,total:rows.length,scope:all?'All matching students':pageLabel,
          date:new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}).format(new Date(listing.date+'T12:00:00Z'))});
        if(!current())return;
        download(name+'.pdf',blob,'application/pdf');
      }
      dialog.close();
    }catch(error){if(current())status.textContent=error.message||'Export failed. Please try again.';}
    finally{controls.forEach(control=>control.disabled=false);}
  });
  showDialog(dialog);
}
