// Another person's position is reported against the revision they had. The
// edits made here since then (typing that is not saved yet, merged changes)
// move it with the text, so it does not jump when their next report arrives.
export function changeLog(){
  const steps=[],bases=new Map();
  let dropped=0;
  const version=()=>dropped+steps.length;
  return {
    version,
    // map(position, assoc) for one change to the document.
    add(map){
      steps.push(map);
      if(steps.length>800){
        steps.splice(0,400);dropped+=400;
        for(const [revision,at] of bases)if(at<dropped)bases.delete(revision);
      }
    },
    // The document was exactly this revision at the given version.
    mark(revision,at=version()){
      bases.set(revision,at);
      if(bases.size>80)bases.delete(bases.keys().next().value);
    },
    follow(peer){
      // The same revision, otherwise the closest one after it seen here, otherwise the closest before.
      let from=bases.get(peer.revision);
      if(from==null){
        const known=[...bases.keys()].sort((a,b)=>a-b);
        const pick=known.find(r=>r>peer.revision)??known.at(-1);
        from=pick==null?null:bases.get(pick);
      }
      if(from==null||from<dropped)return peer;
      const map=(pos,assoc)=>{
        for(let i=from-dropped;i<steps.length;i++)pos=steps[i](pos,assoc);
        return pos;
      };
      // A cursor stays in front of text typed exactly where it is; a selection does not grow.
      if(peer.start===peer.end){const at=map(peer.start,-1);return {...peer,start:at,end:at};}
      const start=map(peer.start,1);
      return {...peer,start,end:Math.max(start,map(peer.end,-1))};
    }
  };
}
