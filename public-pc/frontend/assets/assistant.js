const css=`
#spotlightMask{padding-top:clamp(18px,8vh,88px);align-items:flex-start;background:#12274343;backdrop-filter:blur(5px)}
#tcPanel{width:min(710px,96vw);max-height:86dvh;display:flex;flex-direction:column;overflow:hidden;background:white;box-shadow:0 20px 72px #0c234543;border-radius:23px;line-height:1.6;color:#152844;font-size:14px}
#tcPanel button{cursor:pointer}
#tcPanel button:focus-visible{outline:2px solid #2464df;outline-offset:-2px}
#tcPanel .tcHead,#tcPanel .tcComposer,#tcPanel .tcScope,#tcPanel .tcOption,#tcPanel .tcLine{display:flex;align-items:center;gap:10px}
#tcPanel .tcHead{padding:17px 23px;border-bottom:1px solid #e6ebf2}
#tcPanel .tcHead img{width:41px;height:41px}
#tcPanel .tcHead b{font-size:17px;display:block}
#tcPanel .tcHead small,#tcPanel .tcMeta{font-size:12px;color:#60748e}
#tcPanel .tcHead button{font-weight:500;background:#f2f5fa;border-radius:10px;padding:6px 11px;font-size:13px}
#tcPanel #tcMode{margin-left:auto;color:#2255ac;background:#ebf3ff;white-space:nowrap}
#tcPanel #tcMode[aria-pressed=false]{background:#eef1f5;color:#485973}
#tcPanel #tcClear{white-space:nowrap}
#tcPanel .tcAnswer[data-waiting]{font-size:13px;color:#35567f;padding:8px 0}
#tcPanel .tcMeta{font-weight:500;color:#365785}
#tcPanel .tcSource{white-space:pre-wrap}
#tcPanel #closeSpotlightBtn{font:22px/1 Arial;background:none}
#tcPanel #aiQueryResult{min-height:94px;max-height:none;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding:6px 14px 0 24px;background:#fbfcfe}
#tcPanel .tcIntro{display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:12px 0 19px}
#tcPanel .ai-chip{color:#253e64;background:#fff;border:1px solid #dce6f3;text-align:left;padding:12px 14px;border-radius:14px;white-space:normal;font-size:14px;line-height:1.55}
#tcPanel .ai-chip:first-child{grid-column:1/-1}
#tcPanel .ai-chip b{display:block;margin-bottom:3px;color:#1f54bb}
#tcPanel .ai-chip:hover,#tcPanel .tcLine:hover{background:#f1f6ff}
#tcPanel .tcPrompt{margin:13px 0 13px auto;border-radius:16px 16px 3px 16px;padding:8px 14px;background:#e6efff;max-width:90%;width:fit-content;overflow-wrap:anywhere}
#tcPanel article{margin-bottom:17px;overflow-wrap:anywhere}
#tcPanel .tcMain{font-weight:570;line-height:1.8;font-size:15px;margin:4px 0 8px;white-space:pre-wrap}
#tcPanel .tcSource{color:#50657f;font-size:13px;padding-left:12px;border-left:2px solid #c5d9f4;margin:5px auto}
#tcPanel .tcDraft{border:1px solid #d9e4f5;border-radius:14px;padding:12px 16px;white-space:pre-wrap;margin:10px 0;background:white}
#tcPanel .tcLine{justify-content:space-between;text-align:left;width:100%;padding:9px 1px;border-bottom:1px solid #e5ebf4;font-size:13px}
#tcPanel .tcLine span{font-size:12px;color:#4c6382}
#tcPanel .tcOption{flex-wrap:wrap;gap:6px;margin-top:11px}
#tcPanel .tcOption button,#tcPanel .tcCopy{font-size:12.5px;padding:5px 10px;border-radius:20px;color:#2056bc;background:#edf3ff}
#tcPanel .tcOption button:hover{background:#dceaff}
#tcPanel .tcComposer{padding:14px 20px 6px;border-top:1px solid #e4ebf6}
#tcPanel .tcComposer input{min-width:0;flex:1;font-size:15px;outline:none;border-radius:13px;background:#f4f6fa;border:1px solid #e1e8f3;padding:12px 15px;line-height:1.5}
#tcPanel .tcComposer input:focus{border-color:#397bea;background:#fff}
#tcPanel .tcComposer button{font-size:14px;background:#1558d7;color:white;border-radius:12px;padding:11px 20px}
#tcPanel .tcScope{padding:4px 24px 14px;font-size:12px;line-height:1.6;color:#5b708b}
#tcPanel .tcScope button{margin-left:auto;color:#2258c4}
@media(max-width:540px){#tcPanel .tcIntro{grid-template-columns:1fr}#tcPanel .tcHead,#tcPanel .tcComposer{padding:12px}#tcPanel #aiQueryResult{padding-left:12px}#tcPanel .tcScope{padding-inline:14px}}
`;
const label=s=>String(s||'').replace(/_(\d+)$/,' · $1');
export function mount({api,esc,drawer,close,getContext}){
  const panel=document.getElementById('tcPanel'),box=document.getElementById('aiQueryResult'),input=document.getElementById('aiQueryInput');
  const style=document.createElement('style');style.textContent=css;panel.append(style);
  let seq=0,ctx,origin,previous='',candidates=[],controller,conversation='';
  const mode=panel.querySelector('#tcMode');
  function online(){return mode.dataset.available!=='no'&&mode.getAttribute('aria-pressed')==='true';}
  function syncMode(){
    mode.disabled=mode.dataset.available==='no';
    mode.textContent=online()?'DeepSeek · 开':'本地查询';
    panel.querySelector('#tcPrivacy').textContent=online()?'仅发送脱敏问题和业务指标，请勿输入个人信息。':'仅使用本机数据，不调用外部模型。';
  }
  mode.onclick=()=>{
    cancel();conversation='';
    mode.setAttribute('aria-pressed',String(!online()));syncMode();if(box.querySelector('.tcIntro'))reset(ctx);input.focus();
  };
  const option=(q,name)=>`<button type="button" data-question="${esc(q)}">${esc(name||q)}</button>`;
  const describe=()=>panel.querySelector('#tcContext').textContent=ctx.name?label(ctx.name):ctx.manager||'全部客户';
  function cancel(){++seq;controller?.abort();box.querySelector('[data-waiting]')?.closest('article')?.remove();}
  function reset(source=getContext()){
    cancel();ctx={...source};origin=JSON.stringify(source);conversation='';previous='';candidates=[];input.value='';
    describe();
    const options=[
      ['跟进顺序','今天先联系谁？','今天先联系谁？'],
      ctx.alert_id?['预警详情','这条预警怎么处理？','这条预警怎么处理？']:['客户情况',ctx.name?'这户为什么排在前面？':'哪些客户有未结工单？',ctx.name?'这户为什么排在前面？':'哪些客户有未结工单？'],
      ['沟通准备',ctx.name?'客户嫌贵，怎么回？':'哪些客户有扩容机会？',ctx.name?'客户嫌贵，怎么回？':'哪些客户有扩容机会？'],
      ['到期提醒','哪些卡三天内要停用？','预付费 T-3 前 5 户'],
      ['晨会','本批续约情况怎么样？','给我一份晨会简报']
    ];
    if(ctx.name&&online()){
      options[2]=['换位思考','如果你是采购，会怎么反驳我的续约方案？','如果你是这户的采购，你会怎么反驳我的续约方案？'];
    }
    box.innerHTML='<div class="tcIntro">'+options.map(([title,text,q])=>`<button class="ai-chip" type="button" data-question="${esc(q)}"><b>${title}</b>${text}</button>`).join('')+'</div>';
  }
  function show(pin){
    syncMode();const source=getContext();
    if(origin!==JSON.stringify(source)||(pin&&ctx.task!==source.task))reset(source);
    input.focus();
  }
  function results(res){
    const people=res.customers||[],records=res.items||[];
    if(res.context_task){
      const row=people.find(x=>x.task===res.context_task);
      if(row){ctx.task=row.task;ctx.name=row.name;if(res.topic!=='预警详情')ctx.alert_id='';}
    }
    if(people.length>1||res.topic==='客户清单'||res.topic==='联系顺序'||res.topic==='月费排名')candidates=people.slice(0,10).map(x=>x.task);
    previous=res.previous||'';conversation=res.conversation||'';
    describe();
    const source=[res.topic||'预警清单',res.demo?'模拟数据':'本批记录',res.ref,res.mode==='deepseek_online'?'DeepSeek 在线回答':res.fallback==='busy'?'请求较多，已用本地查询':res.fallback?'模型暂不可用，已用本地查询':'本地查询'].filter(Boolean);
    return `<div class="tcMeta">${source.map(esc).join(' · ')}</div>
      <p class="tcMain">${esc(res.summary)}</p>
      ${res.draft?`<div class="tcDraft">${esc(res.draft)}</div>`:''}
      ${(res.evidence||[]).map(t=>`<p class="tcSource">${esc(t)}</p>`).join('')}
      ${people.map(x=>`<button type="button" class="tcLine" data-task="${esc(x.task)}"><b>${esc(label(x.name))} · ${Number(x.score)} 分</b><span>${esc(x.manager)}　查看客户 ›</span></button>`).join('')}
      ${records.map(a=>`<button type="button" class="tcLine" data-alert="${esc(a.alert_id)}"><b>${esc(label(a.customer_name))} · ${esc(a.stage_tag)}</b><span>${Number(a.card_count).toLocaleString()} 张　查看预警 ›</span></button>`).join('')}
      <div class="tcOption"><button type="button" class="tcCopy">${res.draft?'复制成稿':'复制答复'}</button>
      ${(res.suggestions||[]).map(q=>option(q)).join('')}</div>`;
  }
  async function ask(text){
    const q=text.trim();
    cancel();
    const id=seq;
    controller=new AbortController();
    if(box.querySelector('.tcIntro'))box.replaceChildren();
    box.querySelectorAll('.tcOption [data-question]').forEach(el=>el.remove());
    const record=document.createElement('article');
    record.innerHTML=`<p class="tcPrompt">${esc(q.slice(0,500))}</p><div class="tcAnswer" role="status">正在查看记录…</div>`;
    box.append(record);
    while(box.childElementCount>6)box.firstChild.remove();
    const output=record.querySelector('.tcAnswer');
    box.scrollTop=box.scrollHeight;input.focus();
    if(!q||q.length>500){output.textContent=q?'问题请控制在 500 字以内。':'请输入问题';return;}
    input.value='';
    output.dataset.waiting="";
    output.textContent=online()?'正在核对记录并生成答复…':'正在查看记录…';
    const body={question:q,conversation,online:online(),manager:ctx.manager,task:ctx.task||'',alert_id:ctx.alert_id||'',previous,candidates};
    try{
      const res=await api('/api/ai/query',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});
      if(id!==seq)return;
      output.innerHTML=results(res);
    }catch{
      if(id!==seq)return;
      output.innerHTML='<p>暂时查不到记录，请检查网络。</p><div class="tcOption">'+option(q,'重试')+'</div>';
    }
    delete output.dataset.waiting;
    box.scrollTop=Math.max(0,record.getBoundingClientRect().top-box.getBoundingClientRect().top+box.scrollTop-10);
  }
  panel.querySelector('#tcClear').onclick=()=>{reset();input.focus();};
  panel.querySelector('#tcAll').onclick=()=>{const state=getContext();reset({manager:state.manager});origin=JSON.stringify(state);input.focus();};
  panel.querySelector('#aiQueryForm').onsubmit=e=>{e.preventDefault();ask(input.value);};
  box.onclick=async e=>{
    const btn=e.target.closest('button');
    if(!btn)return;
    if(btn.dataset.question)return ask(btn.dataset.question);
    if(btn.dataset.task){
      close();window.dispatchEvent(new CustomEvent('focusCustomer',{detail:btn.dataset.task}));return;
    }
    if(btn.dataset.alert){close();drawer(btn.dataset.alert,true);return;}
    if(btn.classList.contains('tcCopy')){
      const detail=btn.closest('.tcAnswer');
      const text=detail.querySelector('.tcDraft')?.textContent||[...detail.querySelectorAll('.tcMain,.tcSource')].map(x=>x.textContent).join('\n');
      try{await navigator.clipboard.writeText(text);btn.textContent='已复制';}
      catch{
        const field=document.createElement('textarea');field.value=text;detail.append(field);field.select();
        try{if(document.execCommand('copy')){field.remove();btn.textContent='已复制';return;}}catch{}
        btn.textContent='请按 Ctrl+C 复制';
      }
    }
  };
  return {show,cancel,clear:()=>{cancel();origin=null;box.replaceChildren();input.value='';}};
}
