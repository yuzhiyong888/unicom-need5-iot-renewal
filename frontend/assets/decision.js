// Customer operations are independent of the three alert lifecycles.
(() => {
  const root = document.getElementById('decision'), modal = document.getElementById('dcModal');
  const {esc,num,money,icon,btn}=window.pcFormat;
  const pct = n => n == null ? '—' : n + '%';
  const change = n => n == null ? '—' : (n>0?'+':'')+n+'%';
  const refresh = () => window.lucide?.createIcons();
  const names = ['活跃连接','流量','账单'], units = ['张','GB','元'];
  const colors = ['#2465f0','#f04360','#7753da'];
  let manager='', overview, data, current, segment='open', page=1, search='', requestId=0, version='', order='priority';
  const taskName = r => esc(r.name).replace(/^郑州某(.+)企业_(\d+)$/, '郑州某$1企业 · $2');
  const tag = r => '<span class="dc-tag '+r.segment+'">'+esc(r.segment==='repair'?'待排障':data.segments[r.segment])+'</span>';
  async function api(path,opts) {
    if(opts?.method)groups.clear();
    const response = await fetch('/api/retention'+path,opts || {cache:'no-store'});
    const d = await response.json();
    if (!response.ok) throw new Error(typeof d.detail==='string'?d.detail:'请核对跟进信息');
    return d;
  }
  // Only keep a few synthetic groups in this tab. No customer records in web storage.
  const groups = new Map();
  const seedNode = document.getElementById('pcSeed');
  let first = seedNode ? null : api('?segment=open').catch(()=>null);
  let loading = false;
  async function load(focus='', seed=null, useGroup=false, fromOverview=false) {
    loading=true;
    const id=++requestId;
    try {
      const params=new URLSearchParams({manager,segment,search,page,focus,order});
      const key=params.toString();
      const cached=useGroup ? groups.get(key) : null;
      let result=seed || (cached && cached.version===version && cached.until>Date.now() ? cached.result : await api('?'+key));
      if (id!==requestId) return;
      // Keep the completed task visible when an H5 receipt removes it from the open list.
      if(focus && segment!=='all' && segment!=='done' && !result.items.some(x=>x.task===focus)
          && (result.focus_closed || result.recent.some(x=>x.task===focus && ['renewed','lost','upgraded','false_alarm'].includes(x.outcome)))){
        params.set('segment','done');
        params.set('search','');
        result=await api('?'+params);
        if(id!==requestId)return;
        segment='done';search='';
      }
      const last=data?.recent[0]?.seq||0, prevManager=data?.scopeManager;
      if(result.version!==version){
        groups.clear();
        if(version && !fromOverview)needsSync=true;
      }
      if(result.demo && !search && !focus && page===1 && !manager && result!==cached?.result) {
        if(groups.size>=8)groups.delete(groups.keys().next().value);
        groups.set(key,{result,version:result.version,until:Date.now()+15000});
      }
      // An already-running local server may predate server-side sorting.
      if(!result.order && order!=='priority'){
        const key={value:'fee',risk:'score',due:'due'}[order];
        result={...result,items:result.items.slice().sort((a,b)=>order==='due'?(a.due??Infinity)-(b.due??Infinity):b[key]-a[key])};
      }
      data=result; page=data.page; version=data.version;
      data.scopeManager=manager;
      if(prevManager===manager){
        const updated=data.recent.filter(r=>r.seq>last && r.channel==='H5');
        const receipt=updated.find(r=>r.task===selected?.task)||updated[0];
        if(receipt){
          if(modal.open && modal.querySelector('#dcQr') && receipt.task===selected?.task)modal.close();
          const notice=document.createElement('div');
          notice.className='dc-notice';
          notice.textContent='手机回执已同步 · '+receipt.name+' · '+data.outcomes[receipt.outcome];
          document.body.append(notice);setTimeout(()=>notice.remove(),5500);
        }
      }
      requestedTask=null;
      current=data.items.find(x=>x.task===focus)||data.items[0];
      if(!focus)pane='needs';
      if(!data.summary.groups)loadLegacyGroups(result);
      draw();
    } catch(e) {
      if(id===requestId) {review.disabled=true;root.innerHTML='<div class="dc-loading">经营数据暂不可用 '+btn('retry','重新加载','dc-alt')+'</div>';}
    } finally { if(id===requestId)loading=false; }
  }
  // Existing local PC instances can continue serving their current H5 sessions until restart.
  let groupCache;
  async function loadLegacyGroups(result){
    const key=manager+'|'+result.version;
    if(groupCache?.key===key){result.summary.groups=groupCache.groups;return;}
    const counts={};
    try{
      await Promise.all(Object.keys(result.segments).map(async segment=>{
        const r=await api('?'+new URLSearchParams({manager,segment,size:1}));
        if(r.version===result.version)counts[segment]=r.total;
      }));
      if(data!==result||Object.keys(counts).length!==Object.keys(result.segments).length)return;
      groupCache={key,groups:counts};result.summary.groups=counts;
      const bar=root.querySelector('.pt-groups');
      if(bar){bar.outerHTML=portrait.filters(data,segment);refresh();}
    }catch{}
  }
  window.addEventListener('focusCustomer',async e=>{
     page=1;segment='all';search='';
    requestedTask=e.detail;
    window.App.switchNav('overview');
    await load(e.detail);window.scrollTo(0,0);
  });
  window.addEventListener('portfolio', e=>{
    if (manager!==e.detail.manager) {page=1;search='';segment='open';current=null;}
    manager=e.detail.manager; overview=e.detail.data;
    // The initial portrait was rendered as soon as its script arrived. Never
    // reset a selection or an open follow-up dialog while finishing the page.
    if(e.detail.retention && data)return;
    const focus=requestedTask||current?.task;
    if(first && !manager && !focus && !data && !requestId){
      const ticket=requestId;
      first.then(result=>{if(ticket===requestId)load('',result,false,true);});
    } else load(focus,e.detail.retention,false,true);
    first=null;
  });

  function lines(r) {
    if (!r.series.length) return '<div class="dc-missing">已导入当前卡表 · 缺少历史连接、账单和工单记录，未生成模拟趋势。<br>本期活跃 '+num(r.active)+' 张 · 已用 '+num(r.usage)+' GB · 沉默率 '+pct(r.silent)+'</div>';
    const curves=r.series.map(v=>v.map(x=>v[0] ? x/v[0]*100 : 0));
    const low=Math.floor(Math.min(90,...curves.flat())/10)*10;
    const high=Math.ceil(Math.max(110,...curves.flat())/10)*10;
    const y=v=>13+101*(high-v)/(high-low), x=i=>42+i*112;
    const months=r.series[0].map((_,i)=>((Number(data.ref.slice(5,7))+i+6)%12+1)+'月');
    return `<div class="dc-legend">${names.map((n,i)=>`<span><i style="background:${colors[i]}"></i>${n} <b>${change(r.changes[i])}</b></span>`).join('')}<small>近 3 个月变化</small></div>
      <svg class="dc-plot" viewBox="0 0 632 140" role="img" aria-label="六个月相对趋势，首月为100，查看原始数据请点评分依据">
      <defs><linearGradient id="dcFill" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#f4617a" stop-opacity=".13"/><stop offset="1" stop-color="#f4617a" stop-opacity="0"/></linearGradient></defs>
      ${[high,(low+high)/2,low].map(v=>`<text x="0" y="${y(v)+4}">${v}</text><path stroke="#dce3ef" stroke-dasharray="3 4" d="M36 ${y(v)}H620"/>`).join('')}
      ${curves.map((a,j)=>{
        const points=a.map((v,i)=>[x(i),y(v)].join(',')).join(' ');
        return `${j===1?`<polygon fill="url(#dcFill)" points="42,115 ${points} 602,115"/>`:''}
          <polyline class="dc-line" stroke="${colors[j]}" fill="none" stroke-width="2.8" stroke-linejoin="round" points="${points}"/>
          ${a.map((v,i)=>`<circle cx="${x(i)}" cy="${y(v)}" r="${i===5?5:3.2}" fill="white" stroke="${colors[j]}" stroke-width="2"/>`).join('')}`;
      }).join('')}
      ${months.map((m,i)=>`<text x="${x(i)}" y="136" text-anchor="middle">${m}</text><rect x="${x(i)-30}" y="0" width="60" height="120" fill="transparent"><title>${m} · ${names.map((n,j)=>n+' '+num(r.series[j][i])+units[j]).join(' ｜ ')}</title></rect>`).join('')}
      </svg>`;
  }


  const portrait=window.createPortraitView({esc,num,pct,money,icon,btn,taskName,tag,lines});
  let requestedTask;
  let pane='needs', wide=false;
  const detail=r=>portrait.detail(r,data,pane,wide);
  window.activeCustomer=scope=>current && scope===manager ? {task:current.task,name:current.name} : {};
  function updateCustomer(){
    const box=document.getElementById('dcDetail');
    if(!box)return;
    box.innerHTML=detail(current);
    document.getElementById('ptReport').innerHTML=wide?portrait.report(current,data):'';
    refresh();
  }
  window.addEventListener('pcView',e=>{
    wide=e.detail==='portrait';
    if(data && (wide||e.detail==='overview'))draw();
  });
  const review=document.getElementById('reviewNav');
  review.disabled=true;
  review.onclick=()=>{if(data)impact();};
  function draw(){
    review.disabled=false;
    const k=data.summary, guest=root.hasAttribute('data-guest');
    const sortLabels={priority:'跟进优先',risk:'流失分最高',value:'月费最高',due:'最早停用'};
    const orderMenu=`<select aria-label="跟进清单排序" id="xpOrder" title="${data.order?'全部匹配客户':'当前页排序'}">
        ${Object.entries(sortLabels).map(([key,v])=>`<option value="${key}" ${order===key?'selected':''}>${data.order?'':'本页 · '}${v}</option>`).join('')}</select>`;
    const queue=`<section class="dc-queue">
      <div class="dc-row"><h2>今日跟进 <small>${num(data.total)} 户</small></h2>
        <div class="xp-tools">${orderMenu}<button data-do="search" aria-label="搜索客户" title="搜索客户">${icon('search')}</button></div></div>
      <form id="dcSearch" ${search?'':'hidden'}><input type="search" maxlength="100" placeholder="客户、行业、经理或账户" value="${esc(search)}"><button>搜索</button>${btn('reset','清空')}</form>
      <div class="dc-tabs">${[['open','待办'],['high','高风险'],['expand','扩容'],['assigned','跟进中'],['done','已办结'],['all','全部']].map(([v,label])=>btn('tab-'+v,label,segment===v?'on':'')).join('')}</div>
      <div class="dc-list">${data.items.map((r,i)=>{
        const x=portrait.profile(r,data);
        return `<button data-do="row-${i}" class="dc-item ${current?.task===r.task?'picked':''}" aria-pressed="${current?.task===r.task}" title="${esc(r.manager)} · ${esc(x.move)} · ${esc(x.when)}">
        <i class="xp-level ${r.done?'finished':x.priority}">${r.done?'✓':x.priority}</i>
        <div><b>${taskName(r)}</b><small>${esc(x.when)} · ${esc(x.move)} · ${esc(r.manager)}</small></div>
        <span class="${r.score>=70&&!r.done?'hot':''}">${order==='value'?'¥'+num(r.fee):order==='due'?(r.due==null?'—':r.due+'天'):r.score+'<small> 分</small>'}</span></button>`;
      }).join('')||'<div class="dc-loading">暂无匹配客户</div>'}</div>
      ${data.items.length<4 && segment==='done'?`<div class="pt-summary"><b>本批跟进成果</b>已办结 ${num(k.completed)} 户，其中 ${num(k.renewed)} 户续约。<br>登记合同金额 ¥${num(k.revenue)}${btn('impact','查看跟进结果 ›')}</div>`:''}
      <div class="dc-page">${segment==='done'?btn('tab-open','返回待办','dc-batch'):btn('dispatch','派发本页待办','dc-batch')}<span><button data-do="prev" aria-label="上一页" ${page<=1?'disabled':''}>‹</button> ${page} / ${Math.max(1,Math.ceil(data.total/6))} <button data-do="next" aria-label="下一页" ${page*6>=data.total?'disabled':''}>›</button></span></div>
      </section>`;
    root.innerHTML=window.pcHeadline(data,overview,wide,guest)+
      (wide?'':portrait.filters(data,segment))+`<div class="dc-columns">${wide?'':queue}
      <section id="dcDetail" aria-label="选中客户的续约画像">${detail(current)}</section></div>
      <div id="ptReport">${wide?portrait.report(current,data):''}</div>
      <div class="dc-stream">${icon('radio')} <b>跟进动态</b> ${data.recent.slice(0,2).map(x=>btn('recent-'+x.task,esc(x.name)+' · '+esc(data.outcomes[x.outcome])+' · '+esc(x.channel)+(x.amount?' ¥'+num(x.amount):''))).join('')||'<span>派给经理后，手机回执会同步到这里。</span>'}${btn('impact','全部回执 ›')}</div>
      ${guest?'<p class="pt-note">公开体验共享派单和回执，重启后清空。60 秒演示独立运行。</p>':''}`;
    refresh();
  }
  root.addEventListener('change',e=>{
    if(e.target.id!=='xpOrder')return;
    order=e.target.value;
    if(data.order)page=1;
    load();
  });
  let selected;
  function show(title,html) {
    modal.innerHTML=`<header><h2 id="dcTitle">${esc(title)}</h2>${btn('close','关闭 ×')}</header><div class="dc-body">${html}<p class="dc-error" role="alert"></p></div>`;
    if(!modal.open) modal.showModal();
    modal.scrollTop=0;
    refresh();
  }
  function log(r) {
    return r.history.map(e=>`<p class="dc-log">${esc(e.created_at)} · ${esc(e.channel)} · ${esc(data.plans[e.strategy])} <b>${data.outcomes[e.outcome]}</b>${e.amount?' '+money(e.amount):''}${e.next_date?' · 回访 '+esc(e.next_date):''}${e.alert_id?' · 已消警':''}</p>`).join('');
  }
  function playbook(r) {
    const expand=r.segment==='expand';
    const objections=[
      ['别家更便宜','先比较同口径的用量、覆盖、响应时效和迁移成本。方便先一起确认不能中断的设备和预算范围吗？'],
      ['最近一直掉线','请告诉我受影响的区域和时间段，我先安排技术排查并和您确定回访节点，再讨论续约安排。'],
      ['用量只是临时波动','我们先核实波动持续多久及原因，区分临时高耗和长期增长，再比较保持现状与调整资费的成本。']
    ];
    show('方案试算 · '+r.name,`
      <div class="dc-row">${tag(r)}<small>仅试算 · 不写入客户档案</small></div>
      <h3>${expand?'保持现状，还是考虑扩容？':'如果风险原因解除，评分会怎样变化？'}</h3>
      ${expand?`<p>按当前关联共享池的预计超套费用试算，请输入已核实的同账期增量报价。</p>
      <label>本期扩容增量费用（元）<input id="dcPrice" type="number" min="0" step="0.01" placeholder="请输入报价"></label>
      <blockquote id="dcScenario">预计超套费用 ${num(r.pool_cost)} 元，未计调档生效时间或其他费用。</blockquote>`:`
      <div class="dc-simulation"><b>${r.score} 分</b> → <strong id="dcEstimate">${r.score} 分</strong></div>
      ${r.assumptions.map(([i,label])=>`<label><input type="checkbox" value="${i}"> ${esc(label)}　<span>−${r.factors[i][1]} 分</span></label>`).join('')||'<p>暂无可移除的风险因素。</p>'}
      <p>使用同一套规则重新加总，保留 90 天内投诉记录。结果只反映假设变化，不承诺实际挽回。</p>`}
      <h3>外呼演练 · 先问一个行业问题</h3>
      <p>${esc(r.discovery)}</p>
      <div class="dc-rehearsal">${objections.map(([q],i)=>`<button data-choice="${i}">${q}</button>`).join('')}</div>
      <blockquote id="dcReply"></blockquote>
      <div class="dc-actions">${btn('facts','核对依据','dc-alt')}${r.done?'':btn('assign','交给客户经理','dc-main')}</div>`);
    const answer=i=>{
      modal.querySelectorAll('[data-choice]').forEach((b,j)=>b.classList.toggle('on',i===j));
      modal.querySelector('#dcReply').textContent=objections[i][1];
    };
    answer(expand?2:r.segment==='repair'?1:0);
    modal.querySelectorAll('[data-choice]').forEach((b,i)=>b.onclick=()=>answer(i));
    if(expand){
      const price=modal.querySelector('#dcPrice');
      price.oninput=()=>{
        const diff=r.pool_cost-price.valueAsNumber;
        modal.querySelector('#dcScenario').textContent=price.value && price.validity.valid?
          '若本期生效且覆盖全部超量，'+(diff>0?'预计少支出 '+num(diff)+' 元。':diff<0?'预计多支出 '+num(-diff)+' 元，建议先复核。':'两种方案费用相同。'):
          '预计超套费用 '+num(r.pool_cost)+' 元，请输入有效报价。';
      };
    }else{
      modal.querySelectorAll('[type=checkbox]').forEach(b=>b.onchange=()=>{
        const removed=new Set([...modal.querySelectorAll('input:checked')].map(x=>Number(x.value)));
        const value=r.factors.reduce((sum,x,i)=>sum+(removed.has(i)?0:x[1]),0);
        modal.querySelector('#dcEstimate').textContent=Math.min(100,value)+' 分';
      });
    }
  }
  function facts(r) {
    show('跟进方案 · '+r.name,`
      <div class="dc-row">${tag(r)}<small>${data.demo?'模拟记录':'当前卡表'} · ${esc(r.manager)}</small></div>
      ${portrait.plan(r,data)}
      <h3>流失风险 ${r.score} / 100</h3>
      <div class="dc-factors">${r.factors.map(([text,pts])=>`<span>${esc(text)} <b>+${pts}</b></span>`).join('')||'没有触发流失加分项'}</div>
      <p>规则加分上限 100，达到 70 进入高风险。分数用于排序，不代表流失概率。共享池触线不直接加分。跟进排序另计临期、月费和未结预警。</p>
      ${r.series.length?`<h3>六个月经营明细 · 模拟</h3><table><thead><tr><th>月份</th><th>活跃连接</th><th>用量 GB</th><th>账单 元</th></tr></thead><tbody>${r.series[0].map((_,i)=>`<tr><td>${(Number(data.ref.slice(5,7))+i+6)%12+1}月</td>${r.series.map(v=>'<td>'+num(v[i])+'</td>').join('')}</tr>`).join('')}</tbody></table>
      <h3>近 90 天投诉与工单</h3>${r.tickets.map(t=>`<p>${esc(t.day)}　${esc(t.subject)}　<b>${t.open?'处理中':'已结单'}</b></p>`).join('')||'暂无投诉记录'}`:'<p>缺少历史账单和工单，不推断其变化。</p>'}
      <h3>建议开场</h3><blockquote>${esc(data.scripts[r.segment])}</blockquote>
      ${r.alert_id?btn('alert',esc(r.account)+' · '+esc(r.stage)+' ↗','dc-alt'):''}
      ${log(r)}<div class="dc-actions">${btn('record',r.done?'查看回执':'登记结果','dc-alt')}${r.done?'':btn('assign','手机跟进','dc-main')}</div>`);
  }
  const options = (dict,v) => Object.entries(dict).map(([k,t])=>`<option value="${k}" ${v===k?'selected':''}>${esc(t)}</option>`).join('');
  function record(r) {
    if(r.done) return show('已办结 · '+r.name,log(r));
    const plan=r.history[0]?.strategy||r.segment;
    show('跟进回执 · '+r.name,`<form id="dcVisit">
      <label>核实后的策略<select name="strategy">${options(data.plans,plan)}</select></label>
      <label>本次结果<select name="outcome" required><option value="">请选择跟进结果</option>${options(Object.fromEntries(Object.entries(data.outcomes).filter(([k])=>k!=='assigned')))}</select></label>
      <label hidden>本次确认的续约合同金额（元）<input name="amount" type="number" min="0" max="1000000000" step="1" placeholder="未核实可留空，不计入金额"></label>
      <label hidden>下次回访日期<input name="next_date" type="date" min="${data.today}"></label>
      <label hidden><input type="checkbox" name="resolve"> 同时确认本单已处理并消警 · ${esc(r.account)} ${esc(r.stage)}</label>
      <p>经营回执独立记录，只有勾选对应预警才会消警。</p>
      <button class="dc-main">保存跟进结果</button></form>${log(r)}`);
    const f=modal.querySelector('form'), fields=f.elements;
    fields.outcome.onchange=()=>{
      const v=fields.outcome.value;
      const later=['promised','later','complaint','competitor'].includes(v);
      fields.amount.parentElement.hidden=v!=='renewed';
      fields.next_date.required=later; fields.next_date.parentElement.hidden=!later;
      fields.resolve.checked=false;
      fields.resolve.parentElement.hidden=!(r.alert_id && ((v==='renewed' && r.risk==='prepaid_expire')||(v==='upgraded' && r.risk==='postpaid_overage')));
    };
    f.onsubmit=e=>{
      e.preventDefault();
      const v=fields.outcome.value;
      save(r,{strategy:fields.strategy.value,outcome:v,amount:v==='renewed'?Number(fields.amount.value):0,
        next_date:fields.next_date.required?fields.next_date.value:null,resolve_id:fields.resolve.checked?r.alert_id:''});
    };
  }
  async function assign(r) {
    const prep=!r.seq;
    show((prep?'派发跟进任务':'手机跟进')+' · '+r.name,`
      <p>归属经理　<b>${esc(r.manager)}</b>　·　${esc(r.urgency)}</p>
      ${prep?`<label>确认策略<select id="dcPlan">${options(data.plans,r.segment)}</select></label>
      <blockquote id="dcScript">${esc(data.scripts[r.segment])}</blockquote><p>确认后进入该经理的 H5 跟进清单，生成直达此客户的二维码。不会发送外部消息。</p>
      ${btn('send','确认派单并生成二维码','dc-main')}`:'<div id="dcQr">正在获取手机入口…</div>'}`);
    if(prep) {
      const field=modal.querySelector('select');
      field.onchange=()=>modal.querySelector('blockquote').textContent=data.scripts[field.value];
      return;
    }
    const box=modal.querySelector('#dcQr');
    box.dataset.task=r.task;
    try {
      const net=await fetch('/api/network-info',{cache:'no-store'}).then(res=>res.json());
      if (box.isConnected && !box.dataset.updated) drawTaskQr(box,net);
    } catch {if (!box.dataset.updated) box.textContent='入口暂不可用，请稍后重试';}
  }
  function drawTaskQr(box,net) {
      if(!net?.qr_url) {box.textContent='暂时无法核实地址，请稍后重试';return;}
      const uum=/^https:\/\/[a-z0-9.-]+\.uua2a\.ai\//i.test(net.qr_url);
      const url=net.qr_url+'?task='+encodeURIComponent(box.dataset.task);
      box.innerHTML=`<img width="220" height="220" src="/api/qrcode.svg?url=${encodeURIComponent(url)}" alt="跟进任务二维码">
        <b>${uum?'UUMit · 免登录扫码跟进':net.mode==='public'?'公网扫码':'手机连接同一局域网后扫码'}</b>
        <p>手机提交后，回执将同步到经营台。</p><a href="${esc(url)}" target="_blank" rel="noopener">在新窗口打开此任务 ↗</a>`;
  }
  window.addEventListener('networkQrChanged',e=>{
    const box=modal.open && modal.querySelector('#dcQr');
    if(box){box.dataset.updated='1';drawTaskQr(box,e.detail);}
  });
  async function save(r,values) {
    const form=modal.querySelector('.dc-body'), submit=form.querySelector('.dc-main');
    submit.disabled=true;
    try {
      const ack=await api('/'+r.task+'/visit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...values,seq:r.seq,channel:'PC'})});
      if(form.isConnected) {
        if(values.outcome==='assigned') assign({...r,seq:ack.seq});
        else modal.close();
      }
      if(!window.App)await new Promise(resolve => window.addEventListener('pc-ready',resolve,{once:true}));
      await window.App.refreshCurrent();
    } catch(e){form.querySelector('.dc-error').textContent=e.message;submit.disabled=false;}
  }
  function batchDialog(){
    const batch=data.items.filter(x=>!x.seq && !x.done && x.segment!=='review');
    show('批量派发 · '+batch.length+' 户',`<p>仅派发本页未联系的重点客户。按风险、临期和价值排序，自动进入对应经理的 H5 跟进清单。不会发送外部消息。</p>
    ${batch.map(r=>`<p class="dc-log">${esc(r.name)}　→　${esc(r.manager)}　<b>${data.plans[r.segment]}</b></p>`).join('')||'本页没有待派发的重点客户。'}
    ${batch.length?'<button class="dc-main">确认派发</button>':''}`);
    const node=modal.querySelector('.dc-main');
    if(node)node.onclick=async()=>{
      node.disabled=true;
      try{
        await api('/dispatch',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({tasks:batch.map(r=>r.task),version:data.version})});
        if(node.isConnected)modal.close();
        segment='assigned';order='priority';page=1;search='';await load();
      }catch(e){if(node.isConnected)modal.querySelector('.dc-error').textContent=e.message;}
    };
  }
  function impact() {
    const k=data.summary;
    show('跟进结果 · '+(manager||'全局'),`
      <h3>本批记录 <small>${data.demo?'模拟数据':'按登记值统计'}</small></h3>
      <div class="xp-wins"><small>登记续约金额</small><strong>${money(k.revenue)}</strong><span>已续约 ${num(k.renewed)} 户　已办结 ${num(k.completed)} 户</span></div>
      <div class="dc-factors"><span>跟进覆盖 ${pct(k.contact_pct)}</span><span>到期前介入 ${k.early} / ${k.expiring} 户</span><span>已表态客户续约率 ${pct(k.renewal_pct)}</span></div>
      <p>续约率按已续约和拒绝续约的客户计算。合同金额只统计已登记的续约回执。</p>
      <div class="dc-row">${btn('brief','复制经理晨会简报','dc-alt')}<a class="dc-alt" href="/api/retention/samples?manager=${encodeURIComponent(manager)}" download>导出复核样本 ↓</a></div>
      <h3>最近跟进</h3>${data.recent.map(x=>`<p class="dc-log">${esc(x.created_at)} · ${esc(x.channel)}　${esc(x.name)}　<b>${esc(data.outcomes[x.outcome])} ${x.amount?'¥'+num(x.amount):''}</b></p>`).join('')||'<p>还没有回执。请在跟进清单选择客户并派单，或直接登记结果。</p>'}
      <details><summary>策略复核与误报 · ${k.outcomes.false_alarm||0} 户误报</summary>
      ${k.strategies.map(x=>`<p>${esc(data.plans[x.plan])}　已办结 ${x.count} 户，续约 ${x.wins} 户</p>`).join('')||'<p>暂无办结记录</p>'}
      <p>保留评分、策略及结果供人工复核，不自动改写规则。</p></details>
      <h3>估算每月节省工时</h3>
      <p>业务基线 16 人时/月，假设每月仍需人工复核 <b id="dcHours">4</b> 小时</p>
      <input aria-label="剩余复核工时" type="range" min="0" max="16" value="4" style="width:100%">
      <blockquote id="dcGain">预计每月节省 12 人时</blockquote>
      <h3>试点目标（待验证）</h3>
      <p>目标是把风险识别覆盖率从不足 30% 提到 80% 以上，把每户分析时间从几小时缩短到几分钟。实际效果要用标注过的样本和计时记录核对。</p>`);
    modal.querySelector('input').oninput=e=>{
      modal.querySelector('#dcHours').textContent=e.target.value;
      modal.querySelector('#dcGain').textContent='情景估算 · 每月可节省 '+(16-e.target.value)+' 人时';
    };
  }

  let storyLoading;
  async function openStory(){
    if(!storyLoading){
      storyLoading=import('/assets/story.js?v=talk6').catch(error=>{storyLoading=null;throw error;});
    }
    const trigger=root.querySelector('[data-do=guide]');
    if(!trigger || trigger.disabled)return;
    trigger.disabled=true;
    trigger.textContent='演示准备中…';
    try{
      const story=await storyLoading;
      if(modal.open||root.closest(".hidden"))return;
      const intent=current?.task;
      story.start({
        live:current&&!current.done?current.name:'',
        handoff:()=>{
          if(!current||current.done||current.task!==intent){window.App?.switchNav('overview');return;}
          selected=current;
          assign(selected);
        },
        review:impact
      });
    } catch {
      show('演示加载失败','<p>请检查网络后重试，当前客户和回执不受影响。</p>');
    } finally {
      trigger.disabled=false;trigger.innerHTML=icon('play')+'60 秒演示';refresh();
    }
  }
  function act(e) {
    const b=e.target.closest('[data-do]');
    if(!b)return;
    const id=b.dataset.do;
    if(id==='retry'){load();return;}
    if(id==='ask-current'){window.App.openSpotlight(true);return;}
    if(id==='guide'){openStory();return;}
    if(id==='score'||id==='priority'){
      if(!current)return;
      selected=current;
      show(id==='priority'?'跟进排序依据':'流失评分依据',id==='priority'?portrait.reasoning(current,data):
        '<div class="xp-why">'+portrait.attribution(current)+'</div><p>依据当前风险事实按规则加分，合计上限 100 分。点击各画像维度可单独查看计算依据。</p>');
      return;
    }
    if(id==='close'){modal.close();return;}
    if(id==='impact'){impact();return;}
    if(id==='dispatch'){batchDialog();return;}
    if(id==='brief'){
      const k=data.summary;
      const text=`【续约晨会 · ${manager||'全局'}】${data.demo?'（模拟数据）':''}业务日 ${data.ref}。纳管 ${num(k.cards)} 张卡，${k.high} 户高风险待跟进，${k.opportunities} 户可评估扩容。已跟进 ${k.followed} 户，确认续约 ${k.renewed} 户，登记合同金额 ${num(k.revenue)} 元。建议先核实未结工单和临期续费，再评估扩容需求。`;
      modal.querySelector('textarea')?.remove();
      const field=document.createElement('textarea');field.value=text;
      b.closest('.dc-row').after(field);field.style.cssText='width:100%;height:110px;padding:10px';field.select();
      try{if(document.execCommand('copy')){b.textContent='已复制晨会简报';field.remove();}else b.textContent='请手动复制';}
      catch{b.textContent='请手动复制';}
      return;
    }

    if(id==='full'||id==='back'){
      window.App.switchNav(id==='full'?'portrait':'overview');return;
    }
    if(id==='risk'){
      if(wide)window.App.switchNav('overview');
      document.getElementById('riskAnchor').scrollIntoView({behavior:'smooth'});return;
    }
    if(id.startsWith('pane-')){
      pane=id.slice(5);updateCustomer();return;
    }
    if(id.startsWith('axis-')){
      selected=current;
      show('六维画像 · 指标依据',portrait.explain(current,id.slice(5)));
      modal.querySelector('.selected')?.scrollIntoView({block:'nearest'});return;
    }
    if(id.startsWith('group-')){
      segment=segment===id.slice(6)?'open':id.slice(6);page=1;search='';pane='needs';load('',null,true);return;
    }
    if(id==='call'){
      selected=current;
      show('电话提纲 · '+current.name,portrait.call(current,data));return;
    }
    if(id==='copy-script'){
      const node=modal.querySelector('#ptScript');
      const copy=()=>{
        const sel=window.getSelection(), range=document.createRange();
        range.selectNodeContents(node);sel.removeAllRanges();sel.addRange(range);
        try{if(document.execCommand('copy')){sel.removeAllRanges();b.textContent='已复制';return;}}catch{}
        b.textContent='已选中，请按 Ctrl+C';
      };
      if(navigator.clipboard?.writeText)navigator.clipboard.writeText(node.innerText).then(()=>b.textContent='已复制',copy);
      else copy();
      return;
    }

    if(id==='search'){const f=root.querySelector('form');f.hidden=!f.hidden;if(!f.hidden)f.querySelector('input').focus();return;}
    if(id.startsWith('row-')){
      current=data.items[Number(id.slice(4))];
      root.querySelectorAll('.dc-item').forEach(x=>{
        x.classList.toggle('picked',x===b);x.setAttribute('aria-pressed',x===b);
      });
      pane='needs';updateCustomer();return;
    }
    if(id.startsWith('recent-')){page=1;segment='all';search='';load(id.slice(7));return;}
    if(['facts','assign','record','playbook'].includes(id)){
      if(!modal.open)selected=current;
      ({facts,assign,record,playbook})[id](selected);return;
    }
    if(id==='send'){save(selected,{outcome:'assigned',strategy:modal.querySelector('#dcPlan').value});return;}
    if(id==='alert'){modal.close();window.App.openDrawer(selected.alert_id,true);return;}
    if(id==='next')page++;
    else if(id==='prev')page--;
    else{page=1;search='';if(id==='reset'||id==='tab-open')order='priority';segment=id.startsWith('tab-')?id.slice(4):id==='high'||id==='expand'?id:'open';}
    load();
  }
  root.addEventListener('keydown',e=>{
    if(['Enter',' '].includes(e.key)&&e.target.matches('g[data-do]')){e.preventDefault();act(e);}
  });
  root.addEventListener('click',act);
  modal.addEventListener('click',act);
  root.addEventListener('submit',e=>{e.preventDefault();search=e.target.querySelector('input').value.trim();page=1;segment='all';load();});
  let checking=false, needsSync=false;
  async function checkVersion() {
    if(!window.App || checking || loading || !data || document.hidden || root.querySelector('input:focus'))return;
    checking=true;
    const started=requestId;
    try {
      const {version:v}=await api('/revision');
      if(started!==requestId)return;
      if(v!==version || needsSync){
        groups.clear();
        needsSync=false;
        await window.App.refreshCurrent(true);
      }
    } catch {groups.clear();needsSync=true;} finally {checking=false;}
  }
  setInterval(checkVersion,3500);
  window.addEventListener('pageshow',e=>{
    const nav=performance.getEntriesByType('navigation')[0];
    if(e.persisted || nav?.transferSize===0)checkVersion();
  });
  document.addEventListener('visibilitychange',checkVersion);
  window.addEventListener('online',checkVersion);

  if(seedNode){
    const seed=seedNode.initial || JSON.parse(seedNode.textContent);
    seedNode.initial=seed;
    seedNode.textContent='';
    overview=seed.overview;
    load('',seed.retention,false,true);
    window.dispatchEvent(new Event('pc-portrait'));
    performance.mark('pc-portrait');
  }
})();
