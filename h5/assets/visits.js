// Loaded on demand by the independent mobile follow-up tab.
(() => {
  const $=id=>document.getElementById(id), box=$('mvFeed'), dialog=$('mvDialog');
  const tab=document.querySelector('[data-mtab="visits"]');
  const query=new URLSearchParams(location.search);
  const origin=window.UNICOM_MOBILE_GATEWAY ?? (query.get('api')||window.UNICOM_API_BASE||'').replace(/\/+$/,'');
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const num=n=>Number(n).toLocaleString('zh-CN');
  let queue='open', page=1, ticket=0, data, filter='', saving=false;
  const queueBtns=document.querySelectorAll('[data-queue]');
  async function api(path,options) {
    const r=await fetch(origin+'/api/retention'+path,options);
    const d=await r.json();
    if(!r.ok)throw new Error(typeof d.detail==='string'?d.detail:'操作未完成，请刷新确认');
    return d;
  }
  async function load(focus='') {
    const id=++ticket;
    queueBtns.forEach(b=>b.classList.toggle('on',b.dataset.queue===queue));
    box.textContent='正在同步跟进任务…';
    try {
      const result=await api('?'+new URLSearchParams({manager:filter,segment:focus?'all':queue,focus,page,size:8}));
      if(id!==ticket)return;
      data=result; page=data.page;
      const item=focus&&data.items.find(x=>x.task===focus);
      if(focus) {
        queue=item?.done?'done':'assigned';
        queueBtns.forEach(b=>b.classList.toggle('on',b.dataset.queue===queue));
        page=1;
        if(item) {
          show(item);
          load();
          return;
        }
        box.textContent='该任务已失效，刷新后可查看新批次。';
        return;
      }
      box.innerHTML=`<p class="mv-caption">${data.demo?'模拟经营数据':'导入卡表'} · ${num(data.total)} 户 · 已跟进 ${data.summary.followed} 户</p>
        ${data.items.map((x,i)=>`<button class="m-card mv-item" data-i="${i}">
        <div class="mv-head"><b>${esc(x.name)}</b><strong>${x.score} 分</strong></div>
        <p>${esc(x.manager)} · ${esc(data.segments[x.segment])} · ${num(x.cards)} 张</p>
        <div>${esc(x.action)}</div>
        <div class="mv-end">${esc(data.outcomes[x.outcome]||x.urgency)} ${x.next_date?' · '+esc(x.next_date):''}<span>${x.done?'查看回执':'跟进'} ›</span></div>
        </button>`).join('')||'<div class="empty-box">当前分类暂无任务</div>'}
        <div class="mv-head"><button data-step="-1" ${page===1?'disabled':''}>上一页</button>${page} / ${Math.max(1,Math.ceil(data.total/8))}<button data-step="1" ${page*8>=data.total?'disabled':''}>下一页</button></div>`;
    } catch {if(id===ticket)box.textContent='同步失败，请检查网络后刷新任务。';}
  }
  const opts=(dict,v)=>Object.entries(dict).map(([k,t])=>`<option value="${k}" ${k===v?'selected':''}>${esc(t)}</option>`).join('');
  function show(r) {
    const plan=r.history[0]?.strategy||r.segment, d=data;
    dialog.innerHTML=`<header class="mv-head"><b id="mvTitle">${esc(r.name)}</b><button id="mvClose">关闭</button></header>
      <div class="mv-scroll"><p>${esc(r.manager)} · ${esc(d.segments[r.segment])} · 流失风险 ${r.score}/100</p>
      <div class="mv-signal">${r.factors.map(f=>esc(f[0])).join(' · ')||esc(r.stage||'暂无明显风险信号')}</div>
      ${d.demo?'<p>近三个月模拟变化 · '+r.changes.map((n,i)=>['连接','流量','账单'][i]+(n==null?'—':n+'%')).join(' / ')+'</p>':''}
      <p>${esc(r.action)} ${esc(r.discovery)}</p>
      ${r.done?'':`<form id="mvForm">
        <label>核实跟进策略<select name="strategy">${opts(d.plans,plan)}</select></label>
        <div class="mv-talk"><div class="mv-head"><b>沟通建议</b><button type="button" id="mvCopy">复制</button></div><div id="mvScript">${esc(d.scripts[plan])}</div></div>
        <label>客户反馈<select name="outcome" required><option value="">请选择本次结果</option>${opts(Object.fromEntries(Object.entries(d.outcomes).filter(([k])=>k!=='assigned')))}</select></label>
        <label hidden>确认续约金额（元）<input type="number" name="amount" min="0" step="1" max="1000000000" inputmode="numeric" placeholder="未确认可留空"></label>
        <label hidden>下次回访<input type="date" name="next_date" min="${d.today}"></label>
        <label hidden><input type="checkbox" name="resolve"> 同时确认本单消警 · ${esc(r.account)} ${esc(r.stage)}</label>
        <p role="alert"></p>
        <button class="mv-submit">保存并同步到 PC</button>
      </form>`}
      ${r.history.map(e=>`<p class="mv-log">${esc(e.created_at)} · ${esc(e.channel)} · ${esc(d.outcomes[e.outcome])} ${e.amount?'¥'+num(e.amount):''} ${esc(e.next_date)}</p>`).join('')}</div>`;
    dialog.showModal();
    document.documentElement.classList.add('sheet-open');
    $('mvClose').onclick=()=>{if(!saving)dialog.close();};
    if(r.done)return;
    const f=$('mvForm'),fields=f.elements;
    fields.strategy.onchange=()=>{$('mvScript').textContent=d.scripts[fields.strategy.value];};
    $('mvCopy').onclick=async e=>{
      const b=e.currentTarget, text=$('mvScript');
      try {await navigator.clipboard.writeText(text.textContent);}
      catch {
        try {
          const selection=getSelection();selection.selectAllChildren(text);
          if(!document.execCommand('copy'))throw new Error();
          selection.removeAllRanges();
        } catch {b.textContent='请长按复制';return;}
      }
      b.textContent='已复制'; setTimeout(()=>b.textContent='复制',1600);
    };
    fields.outcome.onchange=()=>{
      const v=fields.outcome.value, later=['promised','later','competitor','complaint'].includes(v);
      fields.amount.parentElement.hidden=v!=='renewed';
      fields.next_date.required=later;fields.next_date.parentElement.hidden=!later;
      fields.resolve.checked=false;
      fields.resolve.parentElement.hidden=!(r.alert_id&&((v==='renewed'&&r.risk==='prepaid_expire')||(v==='upgraded'&&r.risk==='postpaid_overage')));
    };
    f.onsubmit=async e=>{
      e.preventDefault();
      if(saving)return;
      saving=true;
      const submit=f.querySelector('.mv-submit'), outcome=fields.outcome.value;
      submit.disabled=true;submit.textContent='正在同步…';
      const later=fields.next_date.required;
      try {
        await api('/'+r.task+'/visit',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({seq:r.seq,channel:'H5',strategy:fields.strategy.value,outcome,
            next_date:later?fields.next_date.value:null,amount:outcome==='renewed'?Number(fields.amount.value):0,
            resolve_id:fields.resolve.checked?r.alert_id:''}),signal:typeof AbortSignal.timeout==='function'?AbortSignal.timeout(25000):undefined});
        queue=later?'assigned':'done';page=1;
        dialog.close();
        window.dispatchEvent(new Event('visitSaved'));
        load();
        $('mToast').textContent='回执已保存 · '+d.outcomes[outcome];
        $('mToast').classList.remove('hidden');
        clearTimeout(window.__mt);window.__mt=setTimeout(()=>$('mToast').classList.add('hidden'),3000);
      } catch(err) {
        f.querySelector('[role="alert"]').textContent='未确认保存，请刷新核对。'+err.message;
        submit.disabled=false;submit.textContent='重试保存';
      } finally{saving=false;}
    };
  }
  dialog.oncancel=e=>{if(saving)e.preventDefault();};
  dialog.onclose=()=>document.documentElement.classList.remove('sheet-open');
  box.onclick=e=>{
    const b=e.target.closest('button');
    if(!b)return;
    if(b.dataset.i!=null)show(data.items[Number(b.dataset.i)]);
    if(b.dataset.step){page+=Number(b.dataset.step);load();window.scrollTo(0,0);}
  };
  queueBtns.forEach(b=>b.onclick=()=>{queue=b.dataset.queue;page=1;load();});
  $('mvRefresh').onclick=()=>load();
  $('mManagerSelect').addEventListener('change',e=>{filter=e.target.value;page=1;if(tab.classList.contains('active'))load();});
  let focus=query.get('task')||'';
  tab.addEventListener('click',()=>{load(focus);focus='';});
  window.addEventListener('mobileFocus',e=>{focus=e.detail;tab.click();});
  if(focus)tab.click();
  setInterval(()=>{
    if(tab.classList.contains('active') && !document.hidden && !dialog.open && !saving && data && navigator.onLine){
      const id=ticket;
      api('/revision').then(d=>{
        if(d.version!==data.version && id===ticket && !dialog.open) load();
      }).catch(()=>{});
    }
  },12000);
})();
