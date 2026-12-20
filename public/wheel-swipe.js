// Turns two-finger trackpad scrolling into swipes: one swipe per gesture, at once for the next one.
// After the fingers lift, a trackpad keeps sending a fading momentum tail for a second or so. That tail
// never counts. A new gesture starts after a short quiet spell, or as soon as the deltas rise again
// once the tail has begun to fade (a fresh push while the old tail is still arriving).
export function wheelSwipes({distance=90,quiet=180}={}){
  let sum=0,last=0,done=false,peak=0,fading=false,previous=0;
  return function step(delta){
    const now=performance.now(),size=Math.abs(delta);
    if(now-last>quiet){sum=0;done=false;}
    else if(done){
      if(!fading){peak=Math.max(peak,size);if(size<peak*.7)fading=true;}
      else if(size>previous*1.5&&size>previous+4){sum=0;done=false;}
    }
    last=now;previous=size;
    if(done)return 0;
    sum+=delta;
    if(Math.abs(sum)<=distance)return 0;
    done=true;peak=size;fading=false;
    return sum>0?1:-1;
  };
}
