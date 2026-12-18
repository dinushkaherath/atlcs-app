// Suppress browser pinch gestures, including Safari's gesture events.
(() => {
  const options = { capture: true, passive: false };
  const cancel = event => { if (event.cancelable) event.preventDefault(); };
  const cancelPinch = event => { if (event.touches.length > 1) cancel(event); };
  document.addEventListener('touchstart', cancelPinch, options);
  document.addEventListener('touchmove', cancelPinch, options);
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    document.addEventListener(type, cancel, options);
  }
  document.addEventListener('wheel', event => {
    if (!event.ctrlKey) return;
    cancel(event);
    if (!event.target.closest?.('.staff-grid')) event.stopPropagation();
  }, options);
})();

// Keep keyboard adjustments inside the active shell or dialog, never the document.
(() => {
  const viewport=window.visualViewport;
  const root=document.documentElement;
  const mobile=matchMedia('(max-width: 760px)');
  const touch=matchMedia('(pointer: coarse)');
  const textField='textarea, input:is(:not([type]),[type=text],[type=search],[type=email],[type=password],[type=tel],[type=url],[type=number]), [contenteditable]:not([contenteditable=false])';
  const height=()=>viewport?.height??window.innerHeight;
  let restingHeight=Math.min(height(),window.innerHeight),width=window.innerWidth;
  let keyboardOpen=false;
  let threadPage;
  let dialogEdge,keyboardDialog,revealFrame;
  let keyboardModal=false,compactModalBackground=false,modalBackgroundHeight;
  let lastRevealField,lastRevealBoundary,lastRevealHeight,lastRevealTop;
  let restingShellHeight=window.innerHeight;
  let keyboardGeometry='',keyboardArea;
  let pendingModal;
  // Single source of viewport and shell geometry for app surfaces. Keep the
  // last valid visual viewport through transient Safari resize reports.
  let visibleArea={top:0,left:0,width:window.innerWidth,height:window.innerHeight};
  let layoutSignature='';
  function bounds({includePlayer=false}={}){
    const content=document.querySelector?.('#page-scroll')?.getBoundingClientRect();
    const lists=document.querySelector?.('.staff-list-tabs');
    const nav=lists?.getClientRects().length?lists:document.querySelector?.('#mobile-nav');
    const navBounds=nav?.getClientRects().length?nav.getBoundingClientRect():null;
    const left=Math.max(content?.left??0,visibleArea.left);
    const top=Math.max(content?.top??0,visibleArea.top);
    const right=Math.max(left,Math.min(content?.right??window.innerWidth,visibleArea.left+visibleArea.width));
    const bottom=Math.max(top,Math.min(includePlayer?(navBounds?.top??window.innerHeight):
      (content?.bottom??window.innerHeight),visibleArea.top+visibleArea.height));
    return {left,top,right,bottom,width:right-left,height:bottom-top};
  }
  window.ACSViewport=Object.freeze({bounds,get visual(){return {...visibleArea};},
    revealMemberSearch(field){
      if(keyboardOpen&&document.activeElement===field&&field.hasAttribute('data-live-member-search')){
        revealField(field,revealBoundary(field,field.closest('.messages-page')));
      }
    }
  });
  function publishLayout(){
    const shell=document.querySelector?.('.shell')?.getBoundingClientRect();
    const content=document.querySelector?.('#page-scroll')?.getBoundingClientRect();
    if(shell&&content){
      root.style.setProperty('--acs-content-top',Math.max(0,Math.round(content.top-shell.top))+'px');
      root.style.setProperty('--acs-content-bottom',Math.max(0,Math.round(shell.bottom-content.bottom))+'px');
    }
    const signature=JSON.stringify([visibleArea,bounds(),bounds({includePlayer:true}),keyboardOpen]);
    if(signature===layoutSignature)return;
    layoutSignature=signature;
    if(typeof CustomEvent!=='undefined')window.dispatchEvent(new CustomEvent('acsviewportchange'));
  }
  function syncDialogViewport(){
    if(viewport&&(!Number.isFinite(viewport.height)||viewport.height<=0))return;
    const top=Math.max(0,Number.isFinite(viewport?.offsetTop)?viewport.offsetTop:0);
    const left=Math.max(0,Number.isFinite(viewport?.offsetLeft)?viewport.offsetLeft:0);
    visibleArea={top,left,width:Number.isFinite(viewport?.width)&&viewport.width>0?viewport.width:window.innerWidth,
      height:height()};
    const edge=(mobile.matches||touch.matches)&&viewport?Math.round(top+viewport.height):null;
    if(edge===dialogEdge)return;
    dialogEdge=edge;
    if(edge===null)root.style.removeProperty('--acs-visible-bottom');
    else root.style.setProperty('--acs-visible-bottom',edge+'px');
  }

  // Keep the focused field visible by scrolling only its local form/dialog.
  // scrollIntoView can pan the whole visual viewport on iOS, including the
  // non-scrolling app chrome, so deliberately avoid it here.
  function revealField(field,boundary){
    if(!boundary||!window.requestAnimationFrame)return;
    if(revealFrame)window.cancelAnimationFrame(revealFrame);
    revealFrame=window.requestAnimationFrame(()=>{
      revealFrame=null;
      if(!keyboardOpen||document.activeElement!==field||!boundary.isConnected||!boundary.contains(field))return;
      for(let node=field.parentElement;node;node=node.parentElement){
        if(/^(auto|scroll)$/.test(getComputedStyle(node).overflowY)&&node.scrollHeight>node.clientHeight){
          const rect=field.getBoundingClientRect(),port=node.getBoundingClientRect();
          // A member picker needs room for results, not just the input.
          // Include its label but not its asynchronously growing result list.
          const memberSearch=field.hasAttribute('data-live-member-search');
          const anchorTop=memberSearch?(field.closest('label.field')?.getBoundingClientRect().top??rect.top):rect.top;
          // Intersect with the actually visible region. Do not oscillate
          // between opposite ends of a field taller than its scrollport.
          const top=Math.max(port.top+node.clientTop,keyboardArea.top)+8;
          const bottom=Math.min(port.top+node.clientTop+node.clientHeight,keyboardArea.top+keyboardArea.height)-8;
          if(bottom>top){
            if(memberSearch&&rect.bottom-anchorTop<=bottom-top){
              if(Math.abs(anchorTop-top)>1)node.scrollTop+=anchorTop-top;
            }else if(rect.height>bottom-top){
              if(rect.bottom<=top||rect.top>=bottom)node.scrollTop+=rect.top-top;
            }else if(rect.top<top-1)node.scrollTop+=rect.top-top;
            else if(rect.bottom>bottom+1)node.scrollTop+=rect.bottom-bottom;
          }
        }
        if(node===boundary)break;
      }
    });
  }
  function syncKeyboardDialog(field,wasKeyboardOpen){
    const dialog=document.activeElement?.closest?.('dialog[open]');
    // Keep the constraint while focus moves to a button and the keyboard
    // animates away. A newly focused field or closed dialog supersedes it.
    const next=keyboardOpen?(dialog?.matches?.('dialog[open]')?dialog:
      !field&&keyboardDialog?.isConnected&&keyboardDialog.open?keyboardDialog:null):null;
    if(next!==keyboardDialog){
      keyboardDialog?.removeAttribute('data-keyboard-dialog');
      keyboardDialog=next;
      keyboardDialog?.setAttribute('data-keyboard-dialog','');
    }
    // The popup owns the visible keyboard area. The app underneath retains
    // its resting geometry, including its dock and every scroll position.
    // Closing a popup can precede the keyboard's final resize. Keep the
    // background frozen until the keyboard is gone, unless another inline
    // editor actually takes focus.
    const nextModal=keyboardOpen&&(Boolean(keyboardDialog)||(!field&&keyboardModal));
    if(nextModal&&!keyboardModal){
      // A popup can be opened from a composer while the keyboard is already
      // visible. In that case freeze the existing compact shell, not a
      // different full-height one with a suddenly reappearing dock.
      compactModalBackground=wasKeyboardOpen;
      modalBackgroundHeight=compactModalBackground?
        document.querySelector?.('.shell')?.getBoundingClientRect().height||restingShellHeight:restingShellHeight;
    }else if(!nextModal){
      compactModalBackground=false;
      modalBackgroundHeight=undefined;
    }
    keyboardModal=nextModal;
  }
  function revealBoundary(field,messages){
    return keyboardDialog||field?.closest('.messages-inbox-content,.dm-sidebar')||(!messages&&field?.closest('#page-scroll'));
  }
  function syncFieldReveal(field,messages,visible){
    const boundary=revealBoundary(field,messages);
    if(!keyboardOpen||!field||!boundary){
      lastRevealField=lastRevealBoundary=null;
      lastRevealHeight=lastRevealTop=undefined;
      return;
    }
    // Identical resize/scroll notifications (or a user scrolling manually)
    // must not pull them back to the focused field. Reveal on focus and
    // genuine reductions in available height, not on keyboard dismissal.
    if(field!==lastRevealField||boundary!==lastRevealBoundary||visible<lastRevealHeight-1||Math.abs(keyboardArea.top-lastRevealTop)>1){
      revealField(field,boundary);
      lastRevealField=field;
      lastRevealBoundary=boundary;
      lastRevealHeight=visible;
      lastRevealTop=keyboardArea.top;
    }
  }

  const sync=()=>{
    syncDialogViewport();
    // The visual viewport is authoritative for the usable rectangle. On
    // Apple devices innerHeight may temporarily be smaller during a native
    // keyboard transition; taking the minimum would subtract space twice.
    const reported=height();
    const visible=reported>Math.max(restingHeight,window.innerHeight)+90?window.innerHeight:reported;
    // Brief invalid measurements during keyboard/orientation transitions must
    // not collapse the shell or a dialog. Wait for the next valid resize.
    if(!Number.isFinite(visible)||visible<=0)return;
    const field=document.activeElement?.matches(textField)&&!document.activeElement.readOnly&&!document.activeElement.disabled?document.activeElement:null;
    const messages=field?.closest('.messages-page');
    // Capture the bottom-relative position before any viewport-dependent CSS changes.
    // Both direct and group conversations use this shared thread layout.
    const activeThread=document.querySelector?.('#view > :not([hidden]) > .direct-thread')??
      messages?.closest('.direct-thread')??(threadPage?.isConnected?threadPage:null);
    threadPage=activeThread;
    const log=activeThread?.querySelector('.chat-log');
    const oldHeight=log?.clientHeight,oldScroll=log?.scrollTop;
    const bottomGap=log?Math.max(0,log.scrollHeight-log.clientHeight-log.scrollTop):0;
    const resizedWidth=window.innerWidth!==width;
    // A layout resize can precede the visual resize on rotation. Do not
    // carry the old portrait height into landscape keyboard detection.
    if(resizedWidth)restingHeight=Math.min(visible,window.innerHeight);
    else if(!field&&!keyboardOpen)restingHeight=visible;
    else restingHeight=Math.max(restingHeight,visible);
    if(resizedWidth)restingShellHeight=window.innerHeight;
    else if(!keyboardOpen&&(!field||(window.innerHeight>=restingHeight-1&&Math.max(restingHeight,window.innerHeight)-visible<=1))){
      restingShellHeight=document.querySelector?.('.shell')?.getBoundingClientRect().height||window.innerHeight;
    }
    width=window.innerWidth;
    // A layout viewport resize can arrive before the visual viewport event.
    // As soon as an editing dialog receives focus, pin the resting shell
    // height so that transient dvh changes cannot resize the background.
    const focusedDialog=document.activeElement?.closest?.('dialog[open]');
    const editingDialog=(mobile.matches||touch.matches)&&focusedDialog?.matches?.('dialog[open]')&&(field||focusedDialog===pendingModal)?focusedDialog:null;
    if(editingDialog!==pendingModal||resizedWidth){
      pendingModal=editingDialog;
      if(pendingModal)root.style.setProperty('--acs-modal-resting-height',Math.round(restingShellHeight)+'px');
      else root.style.removeProperty('--acs-modal-resting-height');
    }
    // Different open/close thresholds prevent flicker as the keyboard
    // animates or changes suggestion rows. Ignore transient offset alone.
    const top=Math.max(0,Number.isFinite(viewport?.offsetTop)?viewport.offsetTop:0);
    const deficit=Math.max(restingHeight,window.innerHeight)-visible;
    const modalPanning=deficit>1&&top>1&&Boolean(keyboardModal||field?.closest('dialog[open]')?.matches?.('dialog[open]'));
    const wasKeyboardOpen=keyboardOpen,wasKeyboardModal=keyboardModal;
    keyboardOpen=(mobile.matches||touch.matches)&&(Boolean(field)||keyboardOpen)&&(deficit>(keyboardOpen?45:90)||modalPanning);
    keyboardArea={top,height:visible};
    syncKeyboardDialog(field,wasKeyboardOpen);
    if(resizedWidth&&keyboardModal)modalBackgroundHeight=compactModalBackground?visible:restingShellHeight;
    const backgroundHeight=modalBackgroundHeight??restingShellHeight;
    const geometry=keyboardOpen?JSON.stringify([Math.round(visible),Math.round(top),Math.round(backgroundHeight),window.innerHeight]):'';
    if(geometry!==keyboardGeometry){
      keyboardGeometry=geometry;
      if(keyboardOpen){
        root.style.setProperty('--keyboard-viewport',Math.round(visible)+'px');
        root.style.setProperty('--keyboard-inset',Math.max(0,Math.round(window.innerHeight-visible-top))+'px');
        root.style.setProperty('--keyboard-top',Math.round(top)+'px');
        root.style.setProperty('--keyboard-background-height',Math.round(backgroundHeight)+'px');
      }else{
        for(const key of ['--keyboard-viewport','--keyboard-inset','--keyboard-top','--keyboard-background-height'])root.style.removeProperty(key);
      }
    }
    // Publish the dimensions before selecting their CSS layout mode. A
    // transient full-height scrollport can otherwise clamp its scrollTop.
    root.toggleAttribute('data-keyboard-modal-compact',compactModalBackground);
    root.toggleAttribute('data-keyboard-modal',keyboardModal);
    root.toggleAttribute('data-keyboard-open',keyboardOpen);
    // Rotation and keyboard transitions can both leave the document panned.
    // The actual application's scroll positions are inside its own scrollports.
    if((window.scrollX||window.scrollY)&&document.querySelector?.('.shell'))window.scrollTo(0,0);
    syncFieldReveal(field,messages,visible);

    // The shell changes its available content height; the conversation header
    // and composer stay in flow while the history absorbs the difference.

    // Reading clientHeight flushes the new layout. Preserve the bottom edge of
    // the visible history, including when the user is reading older messages.
    if(log?.isConnected&&(log.clientHeight!==oldHeight||(keyboardModal!==wasKeyboardModal&&log.scrollTop!==oldScroll))){
      log.scrollTop=Math.max(0,log.scrollHeight-log.clientHeight-bottomGap);
    }
    publishLayout();
  };
  viewport?.addEventListener('resize',sync);
  viewport?.addEventListener('scroll',sync);
  window.addEventListener('resize',sync);
  const afterRotation=()=>window.requestAnimationFrame(sync);
  if(window.screen?.orientation?.addEventListener)window.screen.orientation.addEventListener('change',afterRotation);
  else window.addEventListener('orientationchange',afterRotation);
  window.addEventListener('scroll',sync,{passive:true});
  window.addEventListener('pageshow',sync);
  syncDialogViewport();
  function observeShell(){
    if(typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(publishLayout);
    for(const selector of ['.shell','#page-scroll','.topbar','#mini','#mobile-nav']){
      const node=document.querySelector(selector);
      if(node)observer.observe(node);
    }
    if(!keyboardOpen)restingShellHeight=document.querySelector('.shell')?.getBoundingClientRect().height||window.innerHeight;
    publishLayout();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',observeShell,{once:true});
  else observeShell();
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync();});
  mobile.addEventListener?.('change',sync);
  touch.addEventListener?.('change',sync);
  document.addEventListener('focusin',sync);
  document.addEventListener('focusout',()=>queueMicrotask(sync));
  document.addEventListener('pointerdown',event=>{
    if(event.target===document.activeElement)sync();
  });
  document.addEventListener('panelhide',event=>{
    if(threadPage&&event.target.contains(threadPage)){
      threadPage=null;
    }
    if(event.target.contains(document.activeElement)){
      queueMicrotask(sync);
    }
  },true);
})();

// Mirror the rendered status surface without changing the native viewport mode.
(() => {
  if(typeof navigator==='undefined'||typeof MutationObserver==='undefined')return;
  const root=document.documentElement;
  const appleTouch=/iPhone|iPad|iPod/.test(navigator.userAgent)||
    (navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const standalone=matchMedia('(display-mode: standalone)');
  const systemTheme=matchMedia('(prefers-color-scheme: dark)');
  function syncTint(){
    const installed=appleTouch&&(navigator.standalone===true||standalone.matches);
    root.toggleAttribute('data-apple-standalone',installed);
    const meta=document.querySelector('meta[name="theme-color"]');
    if(!meta||!document.body)return;
    const color=getComputedStyle(root).getPropertyValue('--acs-status-color').trim();
    if(!color)return;
    if(meta.content!==color)meta.content=color;
  }
  syncTint();
  standalone.addEventListener?.('change',syncTint);
  // WebKit can deliver the media change before its CSS palette is repainted.
  systemTheme.addEventListener?.('change',()=>requestAnimationFrame(syncTint));
  function observe(){
    const observer=new MutationObserver(()=>{
      syncTint();
      // Recheck after the frame if a route and OS appearance changed together.
      requestAnimationFrame(syncTint);
    });
    observer.observe(root,{attributes:true,attributeFilter:['data-theme']});
    observer.observe(document.body,{attributes:true,attributeFilter:['data-page']});
    syncTint();
  }
  if(document.body)observe();
  else document.addEventListener('DOMContentLoaded',observe,{once:true});
  window.addEventListener('pageshow',syncTint);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)syncTint();});
})();
