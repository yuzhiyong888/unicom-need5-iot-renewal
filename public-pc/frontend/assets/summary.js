// Paint actual portfolio numbers before the larger detail components arrive.
(() => {
  const esc = x => String(x ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const numberFormat = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
  const num = x => numberFormat.format(Number(x || 0));
  const money = x => x >= 10000 ? '¥' + (x/10000).toFixed(2) + '万' : '¥' + num(x);
  const icon = name => '<i data-lucide="'+name+'"></i>';
  const btn = (id,label,cls='') => '<button type="button" class="'+cls+'" data-do="'+id+'">'+label+'</button>';
  window.pcFormat = {esc,num,money,icon,btn};
  // Lightweight vector artwork is shared by the overview and the guided demo.
  window.pcChip = (id='hero')=>`<svg class="sim-art" viewBox="0 0 420 142" aria-hidden="true">
    <defs>
      <linearGradient id="${id}a" x2="1" y2=".3"><stop stop-color="#7fc5ff"/><stop offset=".5" stop-color="#3677ff"/><stop offset="1" stop-color="#9b86ff"/></linearGradient>
      <linearGradient id="${id}b" x2=".85" y2=".9"><stop stop-color="#fff"/><stop offset="1" stop-color="#d8edff"/></linearGradient>
      <path id="${id}p" d="M-66-7 -16-33Q0-41 16-33L66-7Q80 0 66 8L16 34Q0 42-16 34L-66 8Q-80 0-66-7Z"/>
    </defs>
    <g transform="translate(210 66)">
      <g fill="none" stroke="url(#${id}a)">
        <ellipse rx="158" ry="42" transform="rotate(-10)" opacity=".52"/><ellipse rx="128" ry="33" transform="rotate(16)" opacity=".34" stroke-dasharray="4 5"/>
        <path d="M-206 4H-142L-98-19H-48M-203 34H-110L-76 14H75L118-9H199M89 17H123L144 32H205M60-27H127L162-49H201" opacity=".52"/>
      </g>
      <g fill="url(#${id}a)" stroke="white" stroke-width="2">${[[-142,4],[-109,34],[127,-27],[162,-49],[144,32],[94,43],[-86,-33]].map(([x,y],i)=>`<circle cx="${x}" cy="${y}" r="${i%3+3}"/>`).join('')}</g>
      ${[29,19,9,0].map((y,i)=>`<use href="#${id}p" y="${y}" fill="url(#${id}a)" opacity="${[.14,.43,.91,1][i]}" stroke="#fff" stroke-width="1.5"/>`).join('')}
      <use href="#${id}p" y="-6" fill="url(#${id}b)" stroke="white" stroke-width="3"/>
      <g transform="translate(0 -8) scale(1 .55) rotate(-45)" fill="url(#${id}a)">
        <rect x="-31" y="-31" width="62" height="62" rx="13"/>
        <path d="M-23-30V-41M-8-30V-41M8-30V-41M23-30V-41M-23 30V41M-8 30V41M8 30V41M23 30V41M30-16H42M30 0H42M30 16H42M-30-16H-42M-30 0H-42M-30 16H-42" stroke="#79a5ff" stroke-width="4" stroke-linecap="round"/>
        <text y="12" text-anchor="middle" fill="white" font-family="Arial" font-size="26" font-weight="bold">SIM</text>
      </g>
      <path fill="#408aff" d="M-84-46Q-83-34-70-32Q-83-31-84-18Q-86-31-98-32Q-86-34-84-46"/><path fill="#9270fc" d="M80-47Q81-38 90-37Q81-36 80-27Q79-36 70-37Q79-38 80-47"/>
    </g></svg>`;
  window.pcHeadline=(data,overview,wide,guest)=>{
    const k=data.summary;
    const metrics=[
      ['layers-3','纳管 SIM 卡',num(k.cards),num(k.count)+' 户客户','tab-all'],
      ['scan-line','高流失风险',num(k.high)+'<small> 户</small>','风险分 ≥ 70 · 待跟进','high'],
      ['trending-up','扩容机会',num(k.opportunities)+'<small> 户</small>','可评估套餐升级','expand'],
      ['circle-check','待处理预警',num(data.pending)+'<small> 单</small>',num(data.resolved)+' 单已消警','risk'],
      ['wallet','风险敞口',money(overview.kpi.total_at_risk_revenue),k.renewed?'已续约 '+money(k.revenue):'查看跟进结果 ›','impact']
    ];
    return `<div class="dc-head"><div class="xp-title"><h1>${wide?'客户画像':'物联网续约工作台'}</h1>
      <p>${wide?'用量、工单和最近一次跟进。':'业务日 '+esc(data.ref)+'　·　'+'已跟进 '+num(k.followed)+' 户，已续约 '+num(k.renewed)+' 户'}</p></div>
      ${window.pcChip()}<div class="dc-tools">${wide?btn('back','返回清单','dc-alt'):''}
      ${btn('guide',icon('play')+'60 秒演示','dc-play')}
      <small title="业务日 ${esc(data.ref)} · 最近一次扫描 ${num(overview.last_scan_ms)} ms">${guest?'公开模拟 · 请勿输入真实信息':data.demo?'模拟数据':'当前卡表'}</small></div></div>
      ${wide?'':`<div class="dc-metrics">${metrics.map(([ic,label,value,note,id])=>`<button data-do="${id}"><span>${icon(ic)}${label}</span><strong>${value}</strong><small>${note}</small></button>`).join('')}</div>`}`;
  };
  const node=document.getElementById('pcSeed');
  if(!node)return;
  const boot=JSON.parse(node.textContent);
  node.initial=boot;
  node.textContent='';
  const main=document.getElementById('decision');
  main.innerHTML=window.pcHeadline(boot.retention,boot.overview,false,main.hasAttribute('data-guest'));
  window.lucide?.createIcons();
  performance.mark('pc-summary');
})();
