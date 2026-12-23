// Descriptive indicators have no effect on risk scores or the alert lifecycle.
window.createPortraitView = function({esc,num,pct,money,icon,btn,taskName,tag,lines}) {
  const groups=[
    ['retain','优先回访','#e64262'], ['repair','待排障','#ef8a2b'], ['renew','临近续约','#2974ed'],
    ['expand','可扩容','#0b9c85'], ['activate','库存激活','#6882b5'], ['review','常规观察','#8266da']
  ];
  function filters(data,segment){
    const counts=data.summary.groups;
    const chips=groups.filter(([id])=>!counts||counts[id]||id===segment||id!=='activate');
    return `<div class="pt-groups" role="group" aria-label="按待跟进客户的首要跟进策略分群">
      <span>${icon('users')} 跟进分类</span>
      ${chips.map(([id,label,color])=>`<button data-do="group-${id}" aria-pressed="${segment===id}" style="--accent:${color}" title="查看${label}清单，再点一次返回全部待办">
        <i></i>${label} <b>${counts?num(counts[id]):'›'}</b></button>`).join('')}
      <button class="pt-all" data-do="tab-open" title="清除筛选">全部待办 ${icon('chevron-right')}</button>
    </div>`;
  }
  function dimensions(r){
    const [a,b,c]=r.changes, open=r.tickets.filter(t=>t.open).length;
    const clamp=x=>Math.min(100,Math.max(0,Math.round(x)));
    const prev=x=>x>0?'增长 '+x+'%':x<0?'下降 '+Math.abs(x)+'%':'持平';
    const hasHistory=r.series.length>0;
    const penalty=({competitor:35,complaint:20,lost:45,renewed:-15})[r.outcome]||0;
    return [
      ['商业价值',clamp(r.fee/100),`月费合计 ${num(r.fee)} 元。按每月 1 万元对应 100 分作展示标尺。`],
      ['业务活跃',a==null?null:clamp(100+a),a==null?'缺少可比的历史连接数。':`当前活跃 ${num(r.active)} 张，较三个月前${prev(a)}。取当前与当时的活跃连接数之比。`],
      ['流量健康',b==null||r.silent==null?null:clamp(Math.min(100+b,100-r.silent)),b==null||r.silent==null?'缺少可比的历史用量或沉默率。':`流量较三个月前${prev(b)}，沉默率 ${pct(r.silent)}。取流量保留率和非沉默卡比例的较小值。`],
      ['服务体验',hasHistory?clamp(100-r.tickets.length*8-open*20):null,hasHistory?`近 90 天有 ${r.tickets.length} 次投诉，${open} 件未结。从 100 分起，每次投诉减 8 分，每件未结工单再减 20 分。`:'未接入工单历史。'],
      ['续约紧迫',r.due==null?null:clamp(100-r.due*5),r.due==null?'当前无待处理的预付费到期停用预警。宽限期独立计算。':`距最近一批到期停用还有 ${r.due} 天。到期日为 100 分，每提前 1 天减 5 分。`],
      ['关系稳定',c==null?null:clamp(100+Math.min(c,0)-r.tickets.length*8-penalty),c==null?'缺少历史账单，不推断客户关系。':`按账单降幅、投诉频次和最近回执估算。从 100 分扣除账单降幅百分点及每次投诉 8 分。异网意向、投诉待解决、拒绝续约分别减 35、20、45 分，已续约加 15 分。`]
    ];
  }
  function radar(r){
    const axes=dimensions(r);
    const xy=(i,t)=>[180+Math.sin(i*Math.PI/3)*t,109-Math.cos(i*Math.PI/3)*t].map(v=>+v.toFixed(1));
    const pts=t=>axes.map((_,i)=>xy(i,t).join(',')).join(' ');
    const points=axes.map(([,v],i)=>v==null?null:xy(i,v*.82));
    const complete=points.every(Boolean);
    const path=points.map((p,i)=>p&&points[(i+1)%6]?`M${p}L${points[(i+1)%6]}`:'').join(' ');
    return `<div class="pt-radar"><div class="pt-row"><h4>六维画像</h4>${btn('axis-all','指标说明 '+icon('circle-help'),'pt-link')}</div>
      <svg class="pt-web" viewBox="0 0 360 218" role="group" aria-label="六维画像，点击各维度查看依据">
       <defs><linearGradient id="ptArea" x1="0" x2=".85" y1=".1" y2=".9"><stop stop-color="#437cff" stop-opacity=".48"/><stop offset="1" stop-color="#8a69ff" stop-opacity=".16"/></linearGradient>
       <linearGradient id="ptEdge"><stop stop-color="#156fff"/><stop offset="1" stop-color="#7556ed"/></linearGradient></defs>
       ${[82,65.6,49.2,32.8,16.4].map((t,i)=>`<polygon points="${pts(t)}" stroke="#d5e1f4" fill="${i%2?'#fff':'#f3f7ff'}"/>`).join('')}
       ${axes.map((_,i)=>`<path d="M180 109L${xy(i,82)}" stroke="#d5e1f4"/>`).join('')}
       ${complete?`<polygon points="${points.join(' ')}" fill="url(#ptArea)" stroke="url(#ptEdge)" stroke-width="2.5" stroke-linejoin="round"/>`:
         `<path d="${path.replace(/L([^M]+)/g,'L$1L180,109Z')}" fill="#486fee" fill-opacity=".18"/><path d="${path}" stroke="#3870eb" stroke-width="2.5" fill="none"/>`}
       ${axes.map(([name,value,reason],i)=>{
         const [x,y]=xy(i,82), side=Math.sign(Math.round(x-180));
         const [tx,ty]=[side===0?180:180+side*126,side===0?(i===0?14:208):y];
         return `<g role="button" tabindex="0" data-do="axis-${i}" aria-label="${name} ${value??'待核实'}，查看计算依据"><title>${name} · ${esc(reason)}</title>
         ${value==null?`<circle cx="${x}" cy="${y}" r="4" stroke="#a6b3c4" fill="white" stroke-dasharray="2 1"/>`:
           `<circle cx="${points[i][0]}" cy="${points[i][1]}" r="4.6" stroke="white" stroke-width="2.2" fill="#375ff1"/>`}
         <rect x="${tx-50}" y="${ty-12}" width="100" height="25" fill="transparent" rx="8"/>
         <text x="${tx}" y="${ty+5}" text-anchor="middle">${name} <tspan>${value??'—'}</tspan></text></g>`;
       }).join('')}
      </svg></div>`;
  }
  function explain(r,axis){
    return `<p>各项为 0–100 分的经营参考指标，独立于流失风险分。续约紧迫越高，越需优先联系。缺少依据时显示「—」。</p>
      <div class="pt-explain">${dimensions(r).map(([name,value,reason],i)=>`<div class="${String(i)===axis?'selected':''}"><strong>${name}　${value==null?'待核实':value+' 分'}</strong><p>${esc(reason)}</p></div>`).join('')}</div>`;
  }
  function attribution(r){
    const factors=r.factors.slice().sort((a,b)=>b[1]-a[1]);
    const max=Math.max(25,...factors.map(x=>x[1]));
    const full=factors.reduce((t,x)=>t+x[1],0);
    return `<div class="pt-reasons">
      ${factors.map(([why,score])=>`<div class="pt-factor"><span title="${esc(why)}">${esc(why)}</span><i><b style="width:${score/max*100}%"></b></i><strong>+${score}</strong></div>`).join('')||
      `<div class="pt-quiet">${icon('circle-check')}<div>当前没有触发流失加分项<p>${esc(r.stage||'保持例行回访，核实设备计划。')}</p></div></div>`}
      <footer>规则评分${full>100?' · 累计 '+full+' 分，封顶 100 分':' · 70 分起为高风险'} · 分值不等于流失概率</footer>
      </div>`;
  }

  function timeline(r,d){
    const events=r.tickets.slice().reverse().map(t=>[t.day,t.subject,t.open?'处理中':'已结单',t.open?'warm':'']);
    if(r.alert_count)events.push([d.ref,`${r.alert_count} 条未结预警`,r.stage||'待核实','warm']);
    if(r.due!=null){
      const due=new Date(d.ref+'T00:00:00Z');
      due.setUTCDate(due.getUTCDate()+r.due);
      events.push([due.toISOString().slice(0,10),'预付费到期停用',r.due===0?'今日到期':`剩 ${r.due} 天`,'hot']);
    }
    const row=([ts,title,info,tone])=>`<li class="${tone}"><time>${esc(ts)}</time><span>${esc(title)}</span><b>${esc(info)}</b></li>`;
    const history=r.history.map(e=>[e.created_at.slice(0,16),e.channel+' · '+d.outcomes[e.outcome],
      [e.amount?'¥'+num(e.amount):'',e.alert_id?'已消警':'',e.next_date?'回访 '+e.next_date:''].filter(Boolean).join(' · ')||d.plans[e.strategy],e.outcome==='renewed'?'win':'']);
    return `<div class="pt-timeline"><ol>${history.map(row).join('')}</ol>
      ${events.length?`<h5>${d.demo?'模拟业务日':'业务日'} ${esc(d.ref)} · 工单与预警</h5><ol>${events.map(row).join('')}</ol>`:''}
      ${!history.length&&!events.length?'<p>当前没有工单、跟进记录或待处理预警。</p>':''}</div>`;
  }
  function diagnosis(r,d){
    const ticket=r.tickets.find(t=>t.open);
    const days=r.due===0?'今天停用':`${r.due} 天后停用`;
    const urgent=r.due==null?'':`部分卡${r.due===0?"今天停用":"还剩 "+r.due+" 天停用"}，请核对续费清单。`;
    let headline=r.factors.slice(0,2).map(([s])=>s).join('，')||d.segments[r.segment];
    let advice=r.action;
    if(ticket){
      headline=`${r.tickets.filter(t=>t.open).length} 件工单未结${r.changes[1]<0?'，流量下降 '+Math.abs(r.changes[1])+'%':''}`;
      advice=`先问「${ticket.subject}」是否恢复。${urgent||'确认恢复后再谈续费。'}`;
    }else if(r.segment==='expand'){
      headline=`共享池触线，近三个月流量增长 ${r.changes[1]}%`;
      advice=`先核对新增终端和异常跑流，再比较扩容报价与预计超套费用 ${money(r.pool_cost)}。`;
    }else if(r.due!=null){
      headline=`${days} · ${headline}`;
      advice=r.segment==='retain'?'先确认关键设备与续费安排，再核实用量下降原因。':r.action;
    }
    if(r.done){
      headline=`${d.outcomes[r.outcome]}${r.history[0].amount?' · 合同金额 ¥'+num(r.history[0].amount):''}`;
      advice=`${d.plans[r.history[0].strategy]}。${r.history[0].alert_id?'本次已消警。':'本次未消警。'}${r.alert_count?'还需核对 '+r.alert_count+' 条未结预警。':ticket?'仍有工单待解决，请安排回访。':'已记录本次跟进结果。'}`;
    }else if(r.next_date){
      headline=`${d.outcomes[r.outcome]} · ${r.next_date} 回访`;
      advice=d.plans[r.history[0].strategy]+'。'+advice;
    }
    return `<div class="dc-advice ${r.done?'pt-closed':''}"><img src="${esc(document.querySelector('link[rel=icon]').href)}" alt="">
      <div><b><span>${r.done?'回执已同步':'跟进建议'}</span>${esc(headline)}</b><p>${esc(advice)}</p></div>
      ${btn('ask-current','问通通','pt-call')}${btn('call',icon('phone')+'电话提纲','pt-call')}</div>`;
  }
  function call(r,d){
    const text=d.scripts[r.segment]+' '+r.discovery+(r.due!=null&&r.segment!=='renew'?' 另外，有一批卡即将到期停用，哪些设备需要保持在线？':'');
    return `<div class="dc-row">${tag(r)}<small>${esc(r.industry)} · ${esc(r.manager)}</small></div>
      <h3>30 秒外呼提词</h3><blockquote id="ptScript">${esc(text)}</blockquote>
      <p>请先核实客户现场情况与到期清单，避免将风险评分或内部标签对外转述。</p>
      <div class="dc-actions">${btn('copy-script',icon('copy')+'复制话术','dc-alt')}${r.done?'':btn('assign','派给经理','dc-main')}</div>`;
  }
  function result(r,d){
    const event=r.history[0];
    if(!event)return '';
    return `<div class="pt-result"><strong>${esc(event.channel)} · ${esc(d.outcomes[event.outcome])}</strong>
      <span>${esc(d.plans[event.strategy])}</span>
      ${event.amount?`<b>¥${num(event.amount)}</b>`:''}
      <span>登记前 ${event.score} 分 → 当前 ${r.score} 分</span>
      ${event.alert_id?'<b>已消警</b>':''}
      ${event.score!==r.score?'<small>按当前未结预警重算</small>':''}</div>`;
  }
  const industries={'工业网关':'factory','安防监控':'cctv','车联网':'car','冷链物流':'truck','智慧表计':'gauge','共享设备':'boxes'};
  const sectors={
    '工业网关':['工业产线设备联网','产线数据连续回传','关键网关备链路'],
    '冷链物流':['运输温度采集','在途温控数据完整','跨区覆盖与补传'],
    '车联网':['车辆定位与车况回传','移动中保持连接','车队新增终端'],
    '安防监控':['视频监控点位联网','重点点位全天在线','视频回传套餐'],
    '智慧表计':['远程抄表与采集','按期稳定抄读','批量投产计划'],
    '共享设备':['分散设备投放运营','高峰期交易稳定','新增点位批量开通']
  };
  function profile(r,d){
    const [scene,need,opportunity]=sectors[r.industry]||[r.industry||'行业待核实','设备联网连续性','套餐适配情况'];
    const open=r.tickets.filter(t=>t.open);
    const expansion=r.segment==='expand', silent=r.silent!=null && r.silent>=30;
    const priority=r.done?'已办结':r.priority>=115||r.due!=null&&r.due<=3?'P0':r.priority>=70||r.alert_count?'P1':'P2';
    const when=r.done?d.outcomes[r.outcome]:r.next_date?'回访 '+r.next_date:r.urgency;
    const which={repair:'协调技术排障',retain:'核实用量下降',expand:'评估流量扩容',renew:'核对续费清单',activate:'确认上线时间',review:'核实设备计划'};
    const move=r.done?'查看回执':which[r.segment]||'跟进客户';
    const demand=open.length?need+'，优先排障':expansion?'满足新增用量，控制超套费用':r.segment==='activate'?'按投产计划分批激活':r.due!=null?'关键设备续费不停机':silent?'确认闲置卡是否还要用':need;
    const preference=open.length?'先定修复时间，再谈费用':expansion?'先比较同账期费用，再定档位':r.due!=null?'优先确认不能停机的设备':'采购节奏与预算待确认';
    const chance=expansion?'共享池扩容测算':silent?'核对闲置卡和套餐':opportunity;
    const value=r.fee>=5000?'高价值':r.fee>=1000?'成长型':r.fee>0?'基础型':'月费待核';
    const cue=open.length?`${open.length} 件工单未结，${open[0].subject}`:r.factors[0]?.[0]||r.stage||'当前没有明确异常';

    return {scene,demand,preference,chance,value,move,priority,when,cue};
  }
  function insight(r,d,full=false){
    const x=profile(r,d);
    const items=[['factory','设备用途',x.scene],['target','客户关心',x.demand],['messages-square','沟通顺序',x.preference],['trending-up','可选方案',x.chance]];
    return `<section class="xp-insight">${full?'<h4>跟进要点</h4>':''}
      ${items.map(([g,k,v])=>`<div>${icon(g)}<span>${k}</span><b>${esc(v)}</b></div>`).join('')}
      <footer>${d.demo?'根据模拟记录推测':'按当前卡表推测'}，请向客户确认</footer></section>`;
  }
  function reasoning(r,d){
    const x=profile(r,d),fee=Math.min(15,r.fee/500),due=r.due!=null&&r.due<=3?16:0;
    return `<h3>为什么优先联系这户</h3><div class="xp-equation"><b>${x.priority}</b> 跟进分 ${num(r.priority)}</div>
      <p>流失风险 ${r.score} 分 ＋ 月费权重 ${num(fee)} ＋ 临期 ${due} ＋ 未结预警 ${r.alert_count?5:0}。月费每 500 元计 1 分，最高 15 分。到期停用剩余 3 天内加 16 分，有未结预警加 5 分。</p>
      <p>建议顺序按参考值从高到低排列。P0 为 115 分起或停用在 3 天内，P1 为其余 70 分起或仍有预警，P2 为例行跟进。客户价值按月费分层，5,000 元起为高价值，1,000 元起为成长型，仅用于经营参考。</p>`;
  }
  function plan(r,d){
    const x=profile(r,d);
    return `<div class="xp-plan"><h3>建议跟进方案</h3>
      <strong>${esc(x.when)} · ${esc(x.move)}　${esc(r.manager)}</strong>
      <p><b>已知信号</b>　${esc(x.cue)}</p>
      <p><b>优先核实</b>　${esc(r.discovery)}</p>
      <p><b>建议行动</b>　${esc(r.done?'核对回执与剩余预警，跟进未完结服务。':r.action)}${!r.done&&r.due!=null&&r.segment!=='renew'?'同步确认续费批次和不能停用的关键设备。':''}</p>
      <p><b>下一步</b>　${esc(r.done?'安排服务回访。':x.chance+'（待核实）')}</p></div>`;
  }
  function identity(r,d){
    const x=profile(r,d);
    const tone=r.score>=70?'#e33355':r.score>=40?'#dd790a':'#088463';
    const flag=r.due==null?'':`<span class="pt-flag">${r.due===0?'今日停用':`${r.due} 天后停用`}</span>`;
    return `<div class="dc-person">
      <span class="pt-avatar">${icon(industries[r.industry]||'building-2')}</span>
      <div><div class="dc-name"><h3 title="${esc(r.name)}">${taskName(r)}</h3>${tag(r)}${flag}${r.done?`<span class="pt-outcome">${esc(d.outcomes[r.outcome])}</span>`:''}</div>
      <div class="dc-meta"><span>${esc(r.manager)}</span><span>${num(r.cards)} 张卡</span><span>${d.demo?'月账单':'月费合计'} ¥${num(r.fee)}</span><span>敞口 ¥${num(r.exposure)}</span></div></div>
      <button data-do="score" class="dc-score" style="--score:${r.score*3.6}deg;--tone:${tone}"><strong>${r.score}</strong>
        <span>流失风险分<br><em>评分依据 ›</em></span></button></div>
      <div class="xp-tags"><button data-do="priority" title="查看跟进排序依据">${x.priority} · ${esc(x.when)} ${icon('circle-help')}</button><span>${x.value}</span><span>${esc(x.scene)} · 推断</span>
      ${r.changes[0]!=null?`<span>连接${r.changes[0]<0?'下降':'增长'} ${Math.abs(r.changes[0])}%</span>`:''}</div>`;
  }
  function evidence(r,d,tab){
    const chart=()=>`<div class="pt-trend">${lines(r)}<div class="dc-chart-note">${d.demo?'首月指数 100 · 悬停看原值':'仅展示已知数据'}</div></div>`;
    return `<div class="pt-analysis"><div class="pt-row"><div class="pt-switch" role="group" aria-label="画像依据">
      ${[['needs','跟进要点'],['why','评分明细'],['trend','用量与账单'],['events','时间轴']].map(([k,v])=>`<button data-do="pane-${k}" aria-pressed="${tab===k}">${v}</button>`).join('')}</div></div>
      ${tab==='needs'?insight(r,d):tab==='trend'?chart():tab==='events'?timeline(r,d):attribution(r)}</div>`;
  }
  function detail(r,d,tab,wide){
    if(!r)return '<div class="dc-loading">当前没有符合条件的客户 '+btn('reset','查看全部客户','dc-alt')+'</div>';
    return `${identity(r,d)}${result(r,d)}
      <div class="pt-charts">${radar(r)}${wide?insight(r,d,true)+`<div class="xp-why"><h4>评分明细</h4>${attribution(r)}</div>`:evidence(r,d,tab)}</div>
      ${!d.demo&&!r.series.length?'<small>未接入历史账单和工单，缺失项待核实。</small>':''}
      ${diagnosis(r,d)}
      <div class="dc-actions">
        ${!wide?btn('full',icon('scan-face')+'完整画像','xp-full'):''}
        ${btn('playbook',icon('git-branch')+'方案试算','dc-alt')}
        ${btn('facts','跟进方案','dc-alt')}
        ${!r.done?btn('record','登记结果','dc-alt'):''}
        ${r.done?btn('record','查看回执','dc-main'):btn('assign',icon('smartphone')+(r.seq?'手机跟进':'派给经理'),'dc-main')}
      </div>`;
  }
  function report(r,d){
    if(!r)return '';
    return `<section class="pt-dossier"><div class="pt-history">
      <div class="pt-row"><h2>${icon('chart-no-axes-combined')}用量与账单</h2><small>${d.demo?'模拟数据 · 六个月 · 首月指数 100':'当前卡表'}</small></div>
      ${lines(r)}<div class="dc-chart-note">活跃 ${num(r.active)} 张 · 当月用量 ${num(r.usage)} GB · 沉默率 ${pct(r.silent)}</div></div>
      <div class="pt-history"><div class="pt-row"><h2>${icon('history')}跟进记录</h2><small>最近 ${r.history.length} 条跟进</small></div>${timeline(r,d)}</div>
      <div class="pt-history pt-plan"><h2>${icon('messages-square')}回访时可以问</h2><div><strong>${esc(r.discovery)}</strong><p>${esc(d.scripts[r.segment])}</p></div></div></section>`;
  }
  return {filters,detail,explain,call,report,profile,plan,reasoning,attribution};
};
