// Volume and mute for each track of a project, by track ID. Each playback run owns its routes, including during a seek.
// A separate snapshot drives offline export so live gestures cannot affect it.
export function createTrackMix(values=new Map()){
 const routes=new Set();
 const read=id=>values.get(id)??{volume:100,muted:false};
 function level(id){
  const t=read(id);
  return t.muted?0:t.volume/100;
 }
 function set(id,patch){
  values.set(id,{...read(id),...patch});
  for(const route of routes)route.update(id);
 }
 function open(){
  const nodes=new Map();
  // Keep different effect inputs separate even when they share a track.
  function input(id,destination){
   if(id==null)return destination;
   if(!nodes.has(id))nodes.set(id,new Map());
   const targets=nodes.get(id);
   if(!targets.has(destination)){
    const node=destination.context.createGain();
    node.gain.value=level(id);
    node.connect(destination);
    targets.set(destination,node);
   }
   return targets.get(destination);
  }
  const route={input,update(id){
   for(const node of nodes.get(id)?.values()??[]){
    node.gain.setTargetAtTime(level(id),node.context.currentTime,.005);
   }
  },close(){
   // Allow scheduled release fades to finish before the graph is collected.
   routes.delete(route);
   nodes.clear();
  }};
  routes.add(route);
  return route;
 }
 return {read,set,level,open,snapshot:()=>createTrackMix(new Map(values)),
  retain(ids){for(const id of values.keys())if(!ids.has(id))values.delete(id);},
  reset(){values.clear();}};
}
