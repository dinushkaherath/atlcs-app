import {Formio} from '@formio/js/form';
Formio.Evaluator.noeval=true;
// Only ACS-defined components and declarative comparisons reach Form.io.
export async function mount(root,questions,changed){
  const escape=text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
  const components=questions.map((q,i)=>{
    const choice=q.type==='choice';
    const component={type:choice?'select':q.type==='long'?'textarea':q.type==='email'?'email':'textfield',
      key:'a'+i,label:escape(q.title),input:true,validate:{required:q.required,maxLength:4000},clearOnHide:true};
    if(q.type==='date')component.inputType='date';
    if(choice)Object.assign(component,{widget:'html5',placeholder:'Choose…',dataSrc:'values',data:{values:q.options.split('\n').map(s=>s.trim()).filter(Boolean).map((s,n)=>({label:escape(s),value:'v'+n}))}});
    if(q.when)component.conditional={show:true,when:'a'+q.when.index,eq:'v'+q.when.choice};
    return component;
  });
  const form=await Formio.createForm(root,{display:'form',components},{noAlerts:true,noSubmit:true,readOnly:false});
  function values(){
    return questions.map((q,i)=>{
      const component=form.getComponent('a'+i);
      if(!component.visible)return '';
      const v=component.getValue()??'';
      return q.type==='choice'?q.options.split('\n').map(s=>s.trim()).filter(Boolean)[Number(String(v).slice(1)||-1)]||'':String(v);
    });
  }
  form.on('change',()=>changed(values()));
  return {destroy:()=>form.destroy(),values,validate:()=>form.checkValidity(form.data,true)};
}
