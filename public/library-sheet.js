export const column=index=>(index>=26?String.fromCharCode(64+Math.floor(index/26)):'')+String.fromCharCode(65+index%26);
const columnOf=letters=>[...letters].reduce((n,l)=>n*26+l.charCodeAt(0)-64,0)-1;
const split=address=>{const [,letters,row]=/^([A-Z]+)(\d+)$/.exec(address);return [columnOf(letters),Number(row)];};
export function calculate(rows){
  const cache=new Map(),active=new Set();
  function cell(address){
    if(cache.has(address))return cache.get(address);
    if(active.has(address)||active.size>200)throw new Error('#CYCLE!');
    const [at,line]=split(address);
    const value=rows[line-1]?.[at];
    if(value===undefined)throw new Error('#REF!');
    if(!value.startsWith('='))return value;
    active.add(address);
    try{
      const source=value.slice(1).toUpperCase().replace(/\s/g,'');
      let pos=0;
      const take=re=>{
        const match=source.slice(pos).match(re);
        if(!match)return '';
        pos+=match[0].length;
        return match[0];
      };
      const numeric=ref=>{
        const n=Number(cell(ref));
        if(!Number.isFinite(n))throw new Error('#VALUE!');
        return n;
      };
      function atom(){
        if(take(/^-/))return -atom();
        if(take(/^\(/)){
          const n=sum();
          if(!take(/^\)/))throw new Error();
          return n;
        }
        const fn=take(/^(SUM|AVERAGE|MIN|MAX|COUNT)\(/);
        if(fn){
          const range=take(/^[A-Z]{1,2}\d+:[A-Z]{1,2}\d+\)/);
          if(!range)throw new Error();
          const [a,b]=range.slice(0,-1).split(':'),values=[];
          const [left,start]=split(a),[right,end]=split(b);
          if(left>right||start>end||!start||end>rows.length||right>=rows[0].length)throw new Error('#REF!');
          for(let r=start;r<=end;r++)for(let c=left;c<=right;c++){
            const raw=cell(column(c)+r);
            if(String(raw).trim()&&Number.isFinite(+raw))values.push(+raw);
          }
          const total=values.reduce((x,y)=>x+y,0);
          if(fn==='COUNT(')return values.length;
          if(fn==='SUM(')return total;
          if(!values.length)return 0;
          return fn==='AVERAGE('?total/values.length:fn==='MIN('?Math.min(...values):Math.max(...values);
        }
        const ref=take(/^[A-Z]{1,2}\d+/);
        if(ref)return numeric(ref);
        const literal=take(/^(?:\d+\.?\d*|\.\d+)/);
        if(!literal)throw new Error();
        return Number(literal);
      }
      function product(){
        let n=atom(),op;
        while((op=take(/^[*/]/))){
          const next=atom();
          if(op==='/'&&next===0)throw new Error('#DIV/0!');
          n=op==='*'?n*next:n/next;
        }
        return n;
      }
      function sum(){
        let n=product(),op;
        while((op=take(/^[+-]/)))n+=op==='+'?product():-product();
        return n;
      }
      const result=sum();
      if(pos!==source.length||!Number.isFinite(result))throw new Error();
      cache.set(address,result);
      return result;
    }finally{active.delete(address);}
  }
  return rows.map((row,r)=>row.map((value,c)=>{
    if(!value.startsWith('='))return value;
    try{return String(cell(column(c)+(r+1)));}
    catch(error){return error.message.startsWith('#')?error.message:'#ERROR!';}
  }));
}
