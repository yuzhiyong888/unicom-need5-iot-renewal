// Loaded only on demand.
const styleText=`body:has(#story[open]){overflow:hidden}
#story{color:#0f2345;background:white;border:1px solid white;width:min(1110px,96vw);max-width:96vw;max-height:96dvh;border-radius:30px;box-shadow:0 32px 130px #00163a59;overflow:auto;margin:auto;padding:0;font-variant-numeric:tabular-nums;line-height:1.5;text-align:left}
#story::backdrop{background:#0c214b91;backdrop-filter:blur(6px)}
#story *{box-sizing:border-box}
#story button{cursor:pointer;border:0;font:inherit;font-weight:600;color:inherit;background:transparent;border-radius:12px;padding:8px 13px;transition:background .18s}
#story button:hover,#story button:focus-visible{background:#2562fe13}
#story button:focus-visible{outline:2px solid #2057eb}
#story .s-inner{background:radial-gradient(ellipse at 80% 35%,#c7deff82,transparent 46%),linear-gradient(110deg,#fff 28%,#f1f7ff 74%,#f1efff);padding:22px 38px 0}
#story .s-head,#story .s-end,#story .s-brand,#story .s-line{display:flex;align-items:center;gap:12px}
#story .s-head,#story .s-line{justify-content:space-between}
#story .s-brand{font-size:16px;font-weight:750;letter-spacing:-.3px}
#story .s-brand em{display:grid;place-items:center;background:linear-gradient(130deg,#147bff,#5746f7);color:white;font:bold 16px Arial;width:34px;height:34px;border-radius:11px;box-shadow:0 5px 12px #356cff2f}
#story .s-note{font-size:12px;font-weight:500;color:#536b8c;border-left:1px solid #b6c8dc;padding-left:12px}
#story [data-story=close]{font:26px/1 Arial;padding:4px 10px;border-radius:50%;background:#fff9}
#story .s-slide{display:grid;grid-template-columns:44% 56%;align-items:center;padding:20px 0 26px;min-height:clamp(390px,56vh,480px)}
#story .s-slide>div{min-width:0;animation:scene-in .48s cubic-bezier(.2,.8,.2,1) both}
#story .s-text{padding-left:8px}
#story .s-phase{display:inline-flex;align-items:center;gap:9px;color:#2254cb;font-size:14px;font-weight:650;letter-spacing:.7px}
#story .s-phase:before{content:'';display:block;width:25px;height:3px;border-radius:8px;background:#2965ff}
#story h2{font-size:clamp(31px,3.3vw,48px);letter-spacing:-1.5px;font-weight:800;line-height:1.22;margin:19px 0;color:#0d1f40}
#story h2 b{background:linear-gradient(120deg,#126df9,#6635ec);color:transparent;background-clip:text}
#story p{font-size:clamp(15px,1.27vw,18px);color:#495f7f;max-width:365px;margin:0;line-height:1.85}
#story .s-take{display:inline-block;margin-top:22px;border-radius:10px;background:#eaf2ff;color:#194cb8;padding:9px 13px;font-weight:600;font-size:14px}
#story .s-visual{position:relative;display:grid;place-items:center;min-height:340px;isolation:isolate}
#story .s-visual:before{content:'';position:absolute;inset:-10px 0;background-image:radial-gradient(#74a5f670 1px,transparent 1.4px);background-size:16px 16px;mask-image:radial-gradient(ellipse,#000b 48%,transparent 74%);z-index:-1}
#story .s-board{position:relative;background:linear-gradient(118deg,#ffffff 28%,#ffffffbf);box-shadow:0 24px 46px -12px #436ac435,inset 0 0 0 1px white;border-radius:24px;padding:26px;width:min(94%,424px);color:#1b3054;font-size:15px}
#story .s-board strong{font-weight:750;font-size:19px}
#story .s-board small{display:block;color:#587095;font-size:13px;margin:4px 0}
#story .s-board .s-blue{color:#1e5af2}
#story .s-board .s-red{color:#e33d5d}
#story .s-board .s-green{color:#058569}
#story .s-big{font:bold clamp(42px,4.7vw,66px)/1.12 Arial;letter-spacing:-2.5px;color:#1654ee}
#story .s-focus{text-align:center;position:relative;width:100%}
#story .s-focus svg{width:100%;height:156px;margin:2px auto 12px;animation:chip-float 4s ease-in-out infinite}
#story .s-focus .s-pin{width:fit-content;background:white;box-shadow:0 10px 26px #4469cd26;border-radius:18px;font-size:16px;margin:auto;padding:13px 20px;position:relative;font-weight:700}
#story .s-pin i{display:inline-block;vertical-align:2px;width:10px;height:10px;border-radius:50%;background:#fa3955;margin-right:14px;animation:pin-pulse 2s ease-out infinite}
#story .s-chart{width:100%;height:auto;margin:16px 0 10px}
#story .s-chart polyline{animation:draw-line 1.25s ease-out both;stroke-dasharray:1;stroke-width:3;stroke-linejoin:round;stroke-linecap:round}
#story .s-spacer{margin:17px 0;border-bottom:1px solid #dae5fa}
#story .s-choice{display:flex;gap:6px;padding:5px;margin:14px 0;border-radius:14px;background:#e8effc;font-size:14px}
#story .s-choice button{flex:1;padding:10px 0}
#story .s-choice [aria-pressed=true]{color:#215bfb;background:white;box-shadow:0 4px 9px #264f9421}
#story .s-board blockquote{font-size:17px;line-height:1.75;background:#eef5ff;padding:14px 18px;border-radius:16px;margin:14px auto}
#story .s-phone{width:254px;background:#f1f6ff;border:6px solid #203558;border-radius:36px;padding:13px 14px 22px;box-shadow:0 18px 48px #184cc73d,inset 0 0 0 1px white;font-size:13px}
#story .s-phone .s-line{font:bold 11px Arial;margin:0 5px 18px}
#story .s-phone i{width:68px;background:#142a4d;border-radius:18px;height:15px}
#story .s-phone .s-board{width:100%;padding:16px;border-radius:19px;margin-top:10px;font-size:14px}
#story .s-phone .s-board strong{font-size:16px}
#story .s-phone .s-board small{font-size:12px}
#story .s-confirm{background:linear-gradient(108deg,#1168fe,#5741f5);color:white;text-align:center;border-radius:12px;padding:10px 0;font-weight:bold;margin-top:15px}
#story .s-bubble{position:absolute;bottom:14%;right:4%;background:white;padding:12px 17px;border-radius:16px;box-shadow:0 12px 32px #4465ab36;animation:scene-in .5s .7s both;color:#05775e;font-weight:650;font-size:14px}
#story .s-center{text-align:center}
#story .s-tick{background:#0aaf87;color:white;margin:0 auto 12px;display:grid;place-items:center;width:52px;height:52px;border-radius:50%;font-size:30px;font-weight:bold;box-shadow:0 0 0 7px #11bb8e1a}
#story .s-end{border-top:1px solid #dde7fb;padding:15px 23px 18px;gap:12px;font-size:14px}
#story .s-stages{display:flex;gap:10px;padding:0 2px 17px}
#story .s-stages button{font-size:14px;text-align:left;flex:1;color:#667993;padding:7px 2px;border-radius:6px}
#story .s-stages button[aria-current=true]{color:#1656f0}
#story .s-stages span{display:block;height:4px;overflow:hidden;background:#d9e4f8;border-radius:4px;margin-bottom:10px}
#story .s-stages i{display:block;height:100%;background:linear-gradient(90deg,#1568ff,#7454ff);transform-origin:left}
#story [data-story=next],#story [data-story=review]{color:white;background:#215cf7;padding:10px 20px}
#story [data-story=live]{color:#1b54df;margin-left:auto;background:#eef4ff}
#story time{font-family:monospace;font-size:14px}
#story [data-story=pause]{min-width:88px}
#story [data-story=restart]{color:#526a8a}
#story .s-end small{font-size:12px;color:#5c7392}
#story[data-paused=true] .s-focus *{animation-play-state:paused}
@keyframes scene-in{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
@keyframes draw-line{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
@keyframes pin-pulse{from{box-shadow:0 0 0 0 #ff274975}to{box-shadow:0 0 0 13px #ff294900}}
@keyframes chip-float{0%,100%{transform:translateY(3px)}50%{transform:translateY(-5px)}}
@media(max-height:740px){#story .s-inner{padding-top:14px}#story .s-slide{padding:10px 0;min-height:372px}#story .s-stages{padding-bottom:6px}#story .s-end{padding:9px 20px}}
@media(max-width:1000px){#story .s-inner{padding:15px 20px 0}#story .s-end small{display:none}#story .s-slide{grid-template-columns:46% 54%}#story .s-end{gap:5px;padding:14px}}
@media(max-width:760px){#story .s-slide{grid-template-columns:1fr;gap:15px}#story h2{margin:10px 0}#story .s-stages button{font-size:12px}#story .s-end,#story .s-brand{flex-wrap:wrap}#story .s-stages{gap:4px}#story .s-board{padding:18px}#story p{max-width:none}#story .s-note{border:0;padding:0}}
@media(prefers-reduced-motion:reduce){#story *{animation:none!important;transition:none!important}}`;

// This case is a frozen fixture. The presentation never reads or writes business records.
const chapters=[
  ['筛选','50 万张卡里，<br><b>今天先找谁？</b>','从 1,500 户客户中锁定工业网关客户 1354。部分卡明天到期停用，今天就要联系。','P0 · 今日联系　王强 / 高新区'],
  ['画像','流量减半，<br><b>两件工单未结。</b>','近三个月活跃连接下降 40.9%，同时出现两件未结工单。先确认产线是否断联，再判断客户意愿。','待确认：产线是否受影响'],
  ['决策','先问设备情况，<br><b>再谈费用。</b>','先询问检修和换型计划，再约技术人员排障。核实业务恢复后，按实际用量讨论续约。','切换右侧方案，对比两种开场'],
  ['派单','确认跟进人，<br><b>手机收到任务。</b>','王强收到这户的到期清单、排障建议和沟通提词。现场核实后，手机就能登记结果。','PC 派单 → 独立 H5 接单'],
  ['回执','客户确认续约，<br><b>登记合同金额。</b>','经理登记合同金额，勾选消警。电脑端同步更新续约金额，取消这条到期停用预警的后续提醒。','本例为模拟回执 · 不会修改当前清单'],
  ['复盘','合同已续，<br><b>还有两件工单。</b>','到期提醒解除，风险分降低 15 分。还要回访两件工单，确认设备是否恢复在线。','下一步 · 约技术人员复核信号与连接']
];
function lines(){
  const series=[[508,450,358,300],[615.69,529.49,394.04,307.85]];
  return `<svg class="s-chart" viewBox="0 0 360 146" fill="none" aria-label="近三个月活跃连接从 508 降至 300，流量从 616 降至 308 GB" role="img">
    <path stroke="#d4e2f6" stroke-dasharray="4 5" d="M8 10H355M8 60H355M8 110H355"/>
    ${series.map((a,i)=>{
      const pts=a.map((v,j)=>[10+j*112,10+(1-v/a[0])*200]);
      return `<g stroke="${i?'#794bf9':'#097afa'}"><polyline pathLength="1" points="${pts.join(' ')}"/>${pts.map(([x,y])=>`<circle cx="${x}" cy="${y}" r="4" stroke-width="2.5" fill="white"/>`).join('')}</g>`;
    }).join('')}
    <g font-size="12" fill="#567397"><text x="6" y="140">三个月前</text><text x="324" y="140">本月</text></g></svg>`;
}
function strategy(low){
  return `<div class="s-board"><strong>跟进方案</strong><small>开场建议 · 需由客户经理核实</small>
    <div class="s-choice"><button data-plan="repair" aria-pressed="${!low}">先约排障</button><button data-plan="price" aria-pressed="${low}">直接降价</button></div>
    ${low?'<blockquote>“您最近的用量降了，要不要换个更便宜的套餐？”</blockquote><small class="s-red">两件工单仍未结，降价可能没有解决离线问题。</small>':'<blockquote>“最近有产线检修吗？看到网关频繁离线，今天方便一起排查信号吗？”</blockquote><small class="s-green">先核实离线原因，再确认剩余卡的续约范围。</small>'}</div>`;
}
function visual(index){
  switch(index){
    case 0:return `<div class="s-focus"><div class="s-big">500,000</div>张 SIM 卡 · 1,500 户客户${window.pcChip('stage')}<div class="s-pin"><i></i>郑州某工业网关企业 · 1354</div></div>`;
    case 1:return `<div class="s-board"><div class="s-line"><strong>1354 · 经营信号</strong><strong class="s-red">流失风险 100 分</strong></div>${lines()}
      <div class="s-line"><b class="s-blue">活跃连接 −40.9%</b><b style="color:#7346ef">流量 −50%</b></div><div class="s-spacer"></div><small>未结工单　终端频繁离线 · 区域信号弱</small></div>`;
    case 2:return strategy(false);
    case 3:return `<div class="s-phone"><div class="s-line">09:41<i></i>5G ▰</div><b>通通助手　·　我的跟进</b><div class="s-board"><small class="s-blue">新任务　/　王强</small><strong>工业网关 · 1354</strong><small class="s-red">预付费 · 距停用 1 天</small><div class="s-spacer"></div>① 核对临期卡清单<br>② 约技术支撑排障<br>③ 确认续费范围<div class="s-confirm">今日优先跟进</div></div></div><div class="s-bubble">✓　手机已接单</div>`;
    case 4:return `<div class="s-board s-center"><div class="s-tick">✓</div><strong>1354 · 已续约</strong><div class="s-big" style="margin:12px auto">¥86,000</div><small>模拟合同金额 · 经理登记</small><div class="s-spacer"></div><div class="s-line"><b>到期停用提醒</b><b class="s-green">已消警 ✓</b></div><small>H5 回执　→　PC 更新</small></div>`;
    case 5:return `<div class="s-board"><div class="s-line"><strong>1354 · 回访记录</strong><b class="s-green">已续约 ¥86,000</b></div><div class="s-spacer"></div><small>流失风险分 · 仍需关注</small><div class="s-big" style="margin:10px auto"><span style="color:#788cab">100 →</span> 85</div><div class="s-line"><b class="s-green">1 条到期预警已消除</b><b class="s-red">2 件工单待结</b></div><div class="s-spacer"></div><small>模拟回执 · 仅在本次演示中展示</small></div>`;
  }
}
const duration=60000, span=duration/chapters.length;
export function start({live,handoff,review}){
  if(document.getElementById('story'))return;
  const dialog=document.createElement('dialog');
  dialog.id='story';
  dialog.setAttribute('aria-label','60 秒演示');
  dialog.innerHTML=`<style>${styleText}</style><div class="s-inner"><div class="s-head"><div class="s-brand"><em>AI</em>客户 1354 · 续约记录<span class="s-note">模拟演示 · 不保存操作</span></div><button aria-label="关闭演示" data-story="close">×</button></div>
    <div class="s-slide" aria-live="polite"></div><div class="s-stages">${chapters.map(([title],i)=>`<button data-step="${i}"><span><i></i></span>0${i+1}　${title}</button>`).join('')}</div></div>
    <div class="s-end"><button data-story="pause"></button><time></time><button data-story="restart">重播</button><small>← → 切换　空格暂停</small>
    <button data-story="live">${live?'切换到手机实操':'返回清单'}</button><button data-story="next">下一幕 →</button><button data-story="review" hidden>查看跟进结果 →</button></div>`;
  document.body.append(dialog);
  const q=s=>dialog.querySelector(s), slides=[...dialog.querySelectorAll('[data-step]')];
  if(live){
    const button=q('[data-story=live]');
    button.title='退出模拟，打开当前清单的派单或扫码入口 · '+live;
    const demo=live.match(/^郑州某.+企业_(\d+)$/);
    if(demo)button.textContent='手机实操 · '+demo[1];
  }
  let elapsed=0,scene=-1,playing=true,last=performance.now(),frame,second=-1;
  function paint(){
    const pos=Math.min(chapters.length-1,Math.floor(elapsed/span));
    if(scene!==pos){
      scene=pos;
      const [title,h,desc,take]=chapters[pos];
      q('.s-slide').innerHTML=`<div class="s-text"><div class="s-phase">0${pos+1} / 06　${title}</div><h2>${h}</h2><p>${desc}</p><div class="s-take">${take}</div></div><div class="s-visual">${visual(pos)}</div>`;
      slides.forEach((b,i)=>b.setAttribute('aria-current',String(i===pos)));
      q('[data-story=next]').hidden=pos===5;
      q('[data-story=review]').hidden=pos!==5;
    }
    const sec=Math.floor(elapsed/1000);
    if(sec!==second){
      second=sec;
      q('time').textContent=(sec===60?'01:00':'00:'+String(sec).padStart(2,'0'))+' / 01:00';
    }
    slides[pos].querySelector('i').style.transform='scaleX('+(elapsed/span-pos)+')';
  }
  function tick(t){
    if(!dialog.open||!playing)return;
    elapsed=Math.min(duration,elapsed+Math.max(0,t-last));last=t;
    paint();
    if(elapsed===duration)play(false);
    else frame=requestAnimationFrame(tick);
  }
  function play(on){
    cancelAnimationFrame(frame);
    playing=on;
    dialog.dataset.paused=String(!on);
    q('[data-story=pause]').textContent=on?'Ⅱ　暂停':elapsed===duration?'↻　重播':'▶　继续';
    if(on){last=performance.now();frame=requestAnimationFrame(tick);}
  }
  function jump(i,on=playing){
    elapsed=Math.min(5,Math.max(0,i))*span;
    slides.forEach((b,k)=>b.querySelector('i').style.transform='scaleX('+(k<i?1:0)+')');
    paint();play(on);
  }
  function visibility(){if(document.hidden)play(false);}
  function exit(cb){
    play(false);
    document.removeEventListener('visibilitychange',visibility);
    dialog.close();dialog.remove();cb?.();
  }
  function toggle(){if(elapsed===duration)jump(0,true);else play(!playing);}
  dialog.oncancel=e=>{e.preventDefault();exit();};
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();jump(scene+(e.key==='ArrowRight'?1:-1));}
    if(e.code==='Space'){e.preventDefault();if(!e.repeat)toggle();}
  };
  dialog.onclick=e=>{
    const b=e.target.closest('button');
    if(!b)return;
    if(b.hasAttribute('data-step'))jump(+b.dataset.step);
    if(b.dataset.plan){
      play(false);
      q('.s-visual').innerHTML=strategy(b.dataset.plan==='price');
      q('[aria-pressed=true]').focus();
    }
    switch(b.dataset.story){
      case 'close':exit();break;
      case 'pause':toggle();break;
      case 'next':jump(scene+1);break;
      case 'restart':jump(0,true);break;
      case 'live':exit(handoff);break;
      case 'review':exit(review);break;
    }
  };
  document.addEventListener('visibilitychange',visibility);
  dialog.showModal();
  jump(0,true);
}
