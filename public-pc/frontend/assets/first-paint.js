// The HTML parser can pause between the portrait and the rest of the app.
// Only defer navigation that requires the still-downloading workspace.
// Never replay forms, receipt submissions or other mutations.
(() => {
  // Applying blur and animated shadows before first paint is expensive on
  // cold GPUs. Neither the portrait nor its controls depend on these effects.
  const html = document.documentElement;
  let pending = null, earlyAction = '', portraitReady = false;
  let observer, fallback;
  function finishPaint() {
    observer?.disconnect();
    clearTimeout(fallback);
    html.classList.remove('pc-cold');
  }
  window.addEventListener('pc-ready',()=>{
    fallback=setTimeout(finishPaint,1600);
    if(window.PerformanceObserver?.supportedEntryTypes?.includes('paint')){
      observer=new PerformanceObserver(list=>{
        if(list.getEntriesByName('first-contentful-paint').length)finishPaint();
      });
      observer.observe({type:'paint',buffered:true});
    } else requestAnimationFrame(()=>requestAnimationFrame(finishPaint));
  },{once:true});
  window.addEventListener('pc-portrait',()=>{
    portraitReady = true;
    if(earlyAction) document.querySelector('#decision [data-do="'+earlyAction+'"]')?.click();
  },{once:true});
  function waitForWorkspace(e) {
    const early = !portraitReady && e.target.closest('#decision .dc-metrics button,#decision .dc-tools button');
    if(early){
      earlyAction=early.dataset.do;
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    const target = e.target.closest('header [data-nav],header [onclick],#tongtongFab,[data-do="full"],[data-do="back"],[data-do="risk"],[data-do="alert"]');
    if (!target) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    pending = target;
  }
  document.addEventListener('click',waitForWorkspace,true);
  window.addEventListener('pc-ready',()=>{
    document.removeEventListener('click',waitForWorkspace,true);
    document.documentElement.classList.remove('pc-starting');
    if(pending?.isConnected)pending.click();
    pending=null;
  },{once:true});
})();
