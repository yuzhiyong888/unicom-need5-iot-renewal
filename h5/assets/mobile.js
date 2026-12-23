(() => {
  // Zero-dependency 60fps Mobile H5 Controller: single bootstrap + 0ms client filtering + optimistic UI
  const params = new URLSearchParams(window.location.search);
  const API_BASE = window.UNICOM_MOBILE_GATEWAY ?? (params.get('api') || window.UNICOM_API_BASE || '').replace(/\/+$/, '');
  const apiUrl = (path) => `${API_BASE}${path}`;

  const st = {
    manager: '',
    filter: 'all',
    tab: 'tasks',
    kpi: { pending_alerts: 0, total_at_risk_revenue: 0, resolved_alerts: 0 },
    alerts: [],
    alertMap: new Map(),
    customers: [],
    sampleCache: new Map(),
    activeId: null,
  };
  let sheetCloseTimer = null;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const fmtMoney = (n) => {
    const v = Number(n || 0);
    return v >= 10000 ? `¥${(v / 10000).toFixed(1)}万` : `¥${Math.round(v).toLocaleString('zh-CN')}`;
  };
  const fmtMb = (mb) => {
    if (mb == null || !Number.isFinite(Number(mb))) return '暂无用量';
    const v = Number(mb);
    if (v > 0 && v < .01) return '<0.01 MB';
    if (v >= 1024) return `${(v / 1024).toFixed(2)} GB`;
    return v === 0 ? '0 MB' : `${v.toFixed(v < 10 ? 2 : 1)} MB`;
  };
  const toast = (msg) => {
    const el = $('mToast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(window.__mt);
    window.__mt = setTimeout(() => el.classList.add('hidden'), 2400);
  };
  const riskTag = (t) => t === 'postpaid_overage'
    ? '<span class="r-badge r-post">25日防超套</span>'
    : t === 'prepaid_expire'
    ? '<span class="r-badge r-pre">预付费停用</span>'
    : '<span class="r-badge r-grace">激活宽限期</span>';

  function renderKpi() {
    $('mStatPending').textContent = Number(st.kpi.pending_alerts || 0).toLocaleString();
    $('mStatExposure').textContent = fmtMoney(st.kpi.total_at_risk_revenue);
    $('mStatResolved').textContent = Number(st.kpi.resolved_alerts || 0).toLocaleString();
  }

  // 0ms pure client-side filtering — zero network delay when tapping filter pills!
  function renderFeed() {
    const box = $('mAlertsFeed');
    const items = st.alerts.filter((a) => {
      if (st.filter === 'resolved') return a.status === 'resolved';
      if (a.status === 'resolved') return false;
      return st.filter === 'all' ? true : a.risk_type === st.filter;
    }).slice(0, 25);

    if (!items.length) {
      box.innerHTML = '<div class="empty-box">当前分类暂无待处理预警</div>';
      return;
    }

    box.innerHTML = items.map((a) => `
      <article class="m-card" data-open-id="${esc(a.alert_id)}">
        <div class="card-row-top">
          <div class="badge-group">${riskTag(a.risk_type)}<span class="stage-txt mono">${esc(a.stage_tag)}</span></div>
          <span class="money-txt mono ${a.severity === 'critical' ? 'text-red' : ''}">${fmtMoney(a.at_risk_revenue)}</span>
        </div>
        <div class="cust-name">${esc(a.customer_name)}</div>
        <div class="cust-meta mono">${esc(a.account_id)} · ${Number(a.card_count).toLocaleString()}张卡 · ${esc(a.account_manager)}</div>
        <div class="card-foot">
          <span class="foot-reason truncate">${esc((a.reason_tags || [])[0] || '')}</span>
          <span class="${a.status === 'resolved' ? 'foot-done' : 'foot-cta'}">${a.status === 'resolved' ? '已消警 ✓' : '立即处置 ›'}</span>
        </div>
      </article>
    `).join('');
  }

  // 0ms pure client-side render from preloaded bootstrap data
  function renderCustomers() {
    const box = $('mCustomersFeed');
    if (!st.customers.length) {
      box.innerHTML = '<div class="empty-box">暂无客户画像数据</div>';
      return;
    }
    box.innerHTML = st.customers.map((c) => {
      const cls = c.health_score < 40 ? 'h-red' : c.health_score < 65 ? 'h-amber' : 'h-green';
      return `
      <div class="m-card" ${c.top_alert_id ? `data-cust-alert="${esc(c.top_alert_id)}"` : ''}>
        <div class="card-row-top" style="align-items:flex-start">
          <div style="min-width:0;flex:1">
            <div class="cust-name truncate" style="margin-top:0">${esc(c.customer_name)}</div>
            <div class="cust-meta">${esc(c.industry)} · ${c.account_count}账户 · ${Number(c.total_cards).toLocaleString()}张卡</div>
          </div>
          <div class="health-box ${cls}">
            <div class="health-lbl">续约健康分</div>
            <div class="health-val mono">${c.health_score}</div>
          </div>
        </div>
        <div class="tag-wrap mono">
          ${c.postpaid_alerts ? `<span class="r-badge r-post">超套 ${c.postpaid_alerts}</span>` : ''}
          ${c.prepaid_alerts ? `<span class="r-badge r-pre">停用 ${c.prepaid_alerts}</span>` : ''}
          ${c.grace_alerts ? `<span class="r-badge r-grace">宽限期 ${c.grace_alerts}</span>` : ''}
          <span class="mini-pill">沉默率 ${c.silent_ratio_pct}%</span>
        </div>
      </div>`;
    }).join('');
  }

  function renderAdviceBody(adv) {
    $('msAiBody').innerHTML = [
      ['call', '30秒外呼提词', adv.call_script],
      ['sms', '客户短信', adv.customer_sms]
    ].map(([kind, title, text]) => `
      <div class="script-block script-${kind}">
        <div class="card-row-top"><b>${title}</b><button class="copy-btn" aria-label="复制${title}">复制</button></div>
        <p>${esc(text)}</p>
      </div>`).join('');
  }

  $('msAiBody').addEventListener('click', async (e) => {
    const button = e.target.closest('.copy-btn');
    if (!button) return;
    const paragraph = button.closest('.script-block').querySelector('p');
    const text = paragraph.textContent;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // HTTP LAN and older WebViews may lack the asynchronous clipboard API.
      try {
        const selection = window.getSelection();
        selection.selectAllChildren(paragraph);
        if (!document.execCommand('copy')) throw new Error();
        selection.removeAllRanges();
      } catch {
        toast('浏览器限制复制，请长按选中文案');
        return;
      }
    }
    button.textContent = '已复制 ✓';
    toast('已复制到剪贴板');
    setTimeout(() => { button.textContent = '复制'; }, 1800);
  });

  function renderSamples(cards) {
    const box = $('msCards');
    if (!cards || !cards.length) {
      box.innerHTML = '<div style="padding:8px 0;color:#86868b;font-size:11px">无抽样明细</div>';
      return;
    }
    box.innerHTML = cards.slice(0, 4).map((c) => `
      <div class="sample-row">
        <span>${esc(c.iccid_masked)}</span>
        <span class="${c.is_anomaly ? 'text-red' : 'text-blue'}" style="${c.is_anomaly ? 'font-weight:700' : ''}">${fmtMb(c.used_mb)} ${c.is_anomaly ? `(${c.anomaly_ratio}x)` : ''}</span>
      </div>
    `).join('');
  }

  let revision = 0, askRevision = 0, sheetRevision = 0;
  let stale = false;
  const pending = new Set();
  const cacheKey = 'tongtong:home:v2';
  async function readJson(response) {
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response.json();
  }

  function applyHome(data, cached = false) {
    if (!data.kpi || !Array.isArray(data.alerts) || !Array.isArray(data.customers)) throw new Error();
    stale = cached;
    $('mFreshness').textContent = cached ? '上次同步快照 · 等待联网更新' : '';
    st.kpi = data.kpi;
    st.alerts = data.alerts;
    const opened = st.alertMap.get(st.activeId);
    st.alertMap = new Map(st.alerts.map(a => [a.alert_id, a]));
    if (opened && !st.alertMap.has(st.activeId)) st.alertMap.set(st.activeId, opened);
    st.customers = data.customers;
    st.sampleCache.clear();
    if (data.managers) {
      const sel = $('mManagerSelect');
      sel.innerHTML = '<option value="">全部片区</option>' + data.managers.map(m =>
        `<option value="${esc(m)}">${esc(m)}</option>`).join('');
      sel.value = st.manager;
    }
    renderKpi();
    renderFeed();
    renderCustomers();
  }

  function remember(data) {
    if (API_BASE || st.manager) return;
    // Persist only a short, read-only preview. No contacts, names, scripts or account numbers.
    const alerts = data.alerts.slice(0, 12).map(({alert_id, risk_type, severity, stage_tag, card_count,
      at_risk_revenue, status}) => ({alert_id, risk_type, severity, stage_tag, card_count,
      at_risk_revenue, status, customer_name: '待同步客户', account_id: '脱敏预览', account_manager: '等待更新'}));
    try {
      localStorage.setItem(cacheKey, JSON.stringify({at: Date.now(), kpi: data.kpi, alerts, customers: []}));
    } catch {}
  }

  async function loadBootstrap(showToast = false) {
    if (pending.size) return;
    const ticket = ++revision;
    const btn = $('mRefreshBtn');
    btn.classList.add('spinning');
    try {
      const q = st.manager ? '?manager=' + encodeURIComponent(st.manager) : '';
      const data = await fetch(apiUrl('/api/h5/bootstrap' + q)).then(readJson);
      if (ticket !== revision) return;
      applyHome(data);
      remember(data);
      if (showToast) toast('已同步最新风控数据');
    } catch {
      if (ticket !== revision) return;
      if (!st.alerts.length) $('mAlertsFeed').innerHTML = '<div class="empty-box">无法加载任务，请刷新重试</div>';
      $('mFreshness').textContent = '同步失败 · 数据可能已过期，请点右上角刷新';
      toast('网络波动，请点击右上角重试');
    } finally {
      if (ticket === revision) btn.classList.remove('spinning');
    }
  }

  // 0ms Instant Sheet Open — zero blank skeleton, immediate Tongtong script!
  async function openSheet(alertId) {
    if (stale || pending.has(alertId)) return toast('数据同步中，请稍后再试');
    const ticket = ++sheetRevision;
    document.documentElement.classList.add('sheet-open');
    document.querySelector('.sheet-body').scrollTop = 0;
    st.activeId = alertId;
    clearTimeout(sheetCloseTimer);
    let a = st.alertMap.get(alertId);

    const mask = $('mSheetMask');
    const sh = $('mActionSheet');
    mask.classList.remove('hidden');
    sh.classList.remove('hidden');
    requestAnimationFrame(() => {
      if (ticket !== sheetRevision) return;
      mask.classList.add('is-open');
      sh.classList.add('is-open');
    });

    const fillFromAlert = (item) => {
      $('msBadgeRow').innerHTML = `${riskTag(item.risk_type)}<span class="stage-txt mono">${esc(item.stage_tag)}</span>`;
      $('msTitle').textContent = item.customer_name;
      $('msSub').textContent = `${item.account_id} · ${Number(item.card_count).toLocaleString()}张卡 · ${item.account_manager}`;
      $('msReasons').innerHTML = (item.reason_tags || []).map((t) => `<span class="reason-pill"># ${esc(t)}</span>`).join('');
      if (item.instant_advice) renderAdviceBody(item.instant_advice);
      else $('msAiBody').textContent = '点「查看建议」获取电话提纲和短信';
      $('msNotifyBtn').disabled = item.status === 'resolved';
      const refBtn = $('msRefineBtn');
      refBtn.disabled = false;
      refBtn.textContent = String(item.ai_mode || '').includes('online') ? '已更新' : '查看建议';

      const rBtn = $('msResolveBtn');
      if (item.status === 'resolved') {
        rBtn.disabled = true;
        rBtn.innerHTML = '<span>已完成处理并自动消警 ✓</span>';
      } else {
        rBtn.disabled = false;
        rBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg><span>客户已确认调档/续费 · 立即消警</span>';
      }
    };

    if (a) {
      fillFromAlert(a);
      if (st.sampleCache.has(alertId)) {
        renderSamples(st.sampleCache.get(alertId));
        return;
      }
      $('msCards').innerHTML = '<div style="padding:6px 0;color:#86868b;font-size:11px">加载抽样卡号中...</div>';
    } else {
      for (const key of ['msBadgeRow','msReasons','msAiBody','msCards']) $(key).replaceChildren();
      for (const key of ['msResolveBtn','msNotifyBtn','msRefineBtn']) $(key).disabled = true;
      $('msTitle').textContent = '加载预警详情...';
      $('msSub').textContent = alertId;
    }

    // Background hydrate sample cards (never blocks sheet slide-up)
    try {
      const detail = await fetch(apiUrl(`/api/alerts/${encodeURIComponent(alertId)}`)).then(readJson);
      if (ticket !== sheetRevision) return;
      if (!a && detail.alert) {
        a = detail.alert;
        if (detail.ai_advice?.advice) {
          a.instant_advice = detail.ai_advice.advice;
          a.ai_mode = detail.ai_advice.mode;
        }
        st.alertMap.set(alertId, a);
        fillFromAlert(a);
      }
      st.sampleCache.set(alertId, detail.sample_cards || []);
      renderSamples(detail.sample_cards || []);
    } catch (_) {
      if (ticket !== sheetRevision) return;
      if (!a) { closeSheet(); return toast('详情不可用，请刷新列表'); }
      $('msCards').innerHTML = '<div style="padding:6px 0;color:#86868b;font-size:11px">抽样卡加载稍慢，可直接处置</div>';
    }
  }

  const sheet = $('mActionSheet');
  const scrollArea = sheet.querySelector('.sheet-body');
  let drag;
  sheet.addEventListener('touchstart', e => {
    drag = null;
    if (e.touches.length !== 1 || e.target.closest('button,.sheet-foot') ||
        (scrollArea.contains(e.target) && scrollArea.scrollTop > 0)) return;
    drag = {y: e.touches[0].clientY, x: e.touches[0].clientX, start: e.timeStamp, dy: 0};
  }, {passive:true});
  sheet.addEventListener('touchmove', e => {
    if (!drag || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - drag.y;
    if (!drag.dy && (dy < 0 || Math.abs(e.touches[0].clientX - drag.x) > dy)) {
      drag = null;
      return;
    }
    if (e.cancelable) e.preventDefault();
    drag.dy = Math.max(0, dy);
    sheet.style.transition = 'none';
    sheet.style.transform = 'translate3d(0,' + drag.dy + 'px,0)';
  }, {passive:false});
  function finishDrag(e) {
    sheet.style.transition = sheet.style.transform = '';
    if (drag && e.type === 'touchend' && (drag.dy > sheet.offsetHeight * .22 ||
        (drag.dy > 38 && drag.dy / Math.max(1, e.timeStamp - drag.start) > .55))) closeSheet();
    drag = null;
  }
  sheet.addEventListener('touchend', finishDrag);
  sheet.addEventListener('touchcancel', finishDrag);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && st.activeId) closeSheet(); });

  function closeSheet() {
    ++sheetRevision;
    st.activeId = null;
    document.documentElement.classList.remove('sheet-open');
    const mask = $('mSheetMask');
    const sh = $('mActionSheet');
    mask.classList.remove('is-open');
    sh.classList.remove('is-open');
    clearTimeout(sheetCloseTimer);
    sheetCloseTimer = setTimeout(() => {
      mask.classList.add('hidden');
      sh.classList.add('hidden');
    }, 240);
  }

  async function refineWithDeepSeek() {
    const id = st.activeId;
    if (!id) return;
    const ticket = sheetRevision;
    const btn = $('msRefineBtn');
    btn.disabled = true;
    btn.textContent = '读取中…';
    try {
      const res = await fetch(apiUrl(`/api/alerts/${encodeURIComponent(id)}/ai-advice`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force_refresh: true })
      }).then(readJson);
      if (ticket !== sheetRevision) return;
      const adv = res.advice || res;
      const item = st.alertMap.get(id);
      if (item) {
        item.instant_advice = adv;
        item.ai_mode = res.mode || 'deepseek_online';
      }
      if (st.activeId === id) {
        renderAdviceBody(adv);
        btn.textContent = String(res.mode || '').includes('online') ? '已更新' : '本地建议';
      }
      toast('已更新沟通建议');
    } catch (_) {
      if (ticket !== sheetRevision) return;
      btn.textContent = '重新获取';
      toast('未能更新，已保留原有内容');
    } finally {
      if (ticket === sheetRevision) btn.disabled = false;
    }
  }

  // Optimistic 0ms Resolve — instant silky feedback, syncs backend in background
  async function resolveActive() {
    const id = st.activeId;
    if (!id) return;
    const item = st.alertMap.get(id);
    if (!item || item.status === 'resolved' || pending.has(id)) return;
    pending.add(id);
    ++revision;
    try { localStorage.removeItem(cacheKey); } catch {}
    const prevStatus = item.status;
    if (item && item.status !== 'resolved') {
      item.status = 'resolved';
      if (prevStatus === 'pending') st.kpi.pending_alerts = Math.max(0, Number(st.kpi.pending_alerts || 0) - 1);
      st.kpi.resolved_alerts = Number(st.kpi.resolved_alerts || 0) + 1;
      st.kpi.total_at_risk_revenue = Math.max(0, Number(st.kpi.total_at_risk_revenue || 0) - Number(item.at_risk_revenue || 0));
      renderKpi();
      renderFeed();
    }
    closeSheet();
    toast('已立即消警 · 正在同步总部大屏...');

    try {
      const r = await fetch(apiUrl(`/api/alerts/${encodeURIComponent(id)}/status`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'resolved', note: '客户经理于独立H5移动外勤端确认已处置并消警', operator: st.manager || '移动外勤经理' })
      });
      if (!r.ok) throw new Error('sync failed');
      toast('消警成功 · 总部大屏已实时同步 ✓');
    } catch (_) {
      if (item && prevStatus) {
        item.status = prevStatus;
        if (st.alertMap.get(id) === item) {
          if (prevStatus === 'pending') st.kpi.pending_alerts++;
          st.kpi.resolved_alerts--;
          st.kpi.total_at_risk_revenue += Number(item.at_risk_revenue || 0);
          renderKpi();
          renderFeed();
        }
      }
      toast('同步失败，已自动恢复状态，请重试');
    } finally {
      pending.delete(id);
      loadBootstrap();
    }
  }

  async function notifyActive() {
    const id = st.activeId;
    if (!id) return;
    const ticket = sheetRevision;
    const btn = $('msNotifyBtn');
    btn.disabled = true;
    toast('正在下发提醒...');
    try {
      const r = await fetch(apiUrl('/api/notifications/send'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alert_ids: [id], channel: 'sms', recipient_role: 'customer', custom_content: '' })
      }).then(readJson);
      toast(r.webhook?.dispatched ? '已记录模拟短信并同步群机器人 ✓' : `已模拟 ${r.sent_count} 条客户提醒（防重 ${r.dedup_skipped} 条）`);
    } catch (_) {
      toast('下发提醒失败，请稍后重试');
    } finally {
      if (ticket === sheetRevision) btn.disabled = false;
      const item = st.alertMap.get(id);
      if (item && item.status === 'pending') loadBootstrap();
    }
  }

  // Instant 0ms local search preview + background server enrichment
  let consultTask='',consultPrevious='',consultList=[],conversation='';
  $('mOnline').onchange=()=>{++askRevision;conversation='';$('mAskResult').replaceChildren();};
  function clearConsult(){
    consultTask='';consultPrevious='';consultList=[];conversation='';$('mAskInput').value='';
  }
  function addConsult(res,box){
    const panel=box.firstElementChild;
    if(!panel)return;
    if(res.context_task)consultTask=res.context_task;
    consultPrevious=res.previous||'';conversation=res.conversation||'';
    if(res.customers?.length>1||res.topic==='客户清单'||res.topic==='联系顺序'||res.topic==='月费排名')consultList=(res.customers||[]).slice(0,10).map(x=>x.task);
    panel.style.whiteSpace='pre-wrap';
    const meta=document.createElement('div');
    meta.style.cssText='font-size:12px;color:#596e8d;margin-bottom:5px';
    meta.textContent=[res.topic||'预警清单',res.demo?'模拟数据':'本批记录',res.ref,res.mode==='deepseek_online'?'DeepSeek 在线回答':res.fallback?'本地答复（模型暂不可用）':'本地查询'].filter(Boolean).join(' · ');
    panel.prepend(meta);
    if(res.draft){
      const draft=document.createElement('p');draft.textContent=res.draft;
      draft.style.cssText='padding:12px;margin:10px 0;background:#edf4ff;border-radius:12px;user-select:text;white-space:pre-wrap';
      const copy=document.createElement('button');copy.type='button';copy.className='m-chip';copy.textContent='复制成稿';
      copy.onclick=async()=>{
        try{await navigator.clipboard.writeText(res.draft);copy.textContent='已复制';}
        catch{
          const range=document.createRange();range.selectNodeContents(draft);
          const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
          try{if(document.execCommand('copy')){selection.removeAllRanges();copy.textContent='已复制';return;}}catch{}
          copy.textContent='请长按话术复制';
        }
      };
      panel.append(draft,copy);
    }
    (res.evidence||[]).forEach(t=>{const p=document.createElement('p');p.style.cssText='margin-top:6px;color:#53657a;white-space:pre-wrap';p.textContent=t;panel.append(p);});
    const row=document.createElement('div');row.style.cssText='display:flex;flex-wrap:wrap;gap:6px;margin-top:10px';
    for(const q of res.suggestions||[]){
      const btn=document.createElement('button');btn.className='m-chip';btn.type='button';btn.textContent=q;
      btn.onclick=()=>{$('mAskInput').value=q;runAsk(q);};row.append(btn);
    }
    const clear=document.createElement('button');clear.className='m-chip';clear.type='button';clear.textContent='新对话';
    clear.onclick=()=>{++askRevision;clearConsult();box.replaceChildren();$('mAskInput').focus();};
    row.append(clear);panel.append(row);
  }
  async function runAsk(q) {
    const ticket = ++askRevision;
    const text = q.trim();
    if (!text) return;
    const box = $('mAskResult');

    // Immediate local match so phone never feels frozen
    const localHits = st.alerts.filter((a) => {
      if (a.status === 'resolved') return false;
      if (/超套|25|后付|流量/.test(text)) return a.risk_type === 'postpaid_overage';
      if (/宽限|激活|下月/.test(text)) return a.risk_type === 'grace_expire';
      if (/预付|T-3|临期|续费|停用/.test(text)) return a.risk_type === 'prepaid_expire';
      return a.customer_name.includes(text) || a.account_id.includes(text) || a.account_manager.includes(text);
    }).slice(0, 5);

    const renderResults = (summary, list) => {
      box.innerHTML = `
        <div class="m-card" style="font-size:12.5px;line-height:1.55">${esc(summary)}</div>
        ${list.map((a) => `
          <div class="m-card card-row-top" data-ask-id="${esc(a.alert_id)}">
            <div style="min-width:0;flex:1">
              <div class="cust-name truncate" style="margin-top:0">${esc(a.customer_name)}</div>
              <div class="cust-meta mono">${esc(a.stage_tag)} · ${Number(a.card_count).toLocaleString()}张 · ${fmtMoney(a.at_risk_revenue)}</div>
            </div>
            <span class="foot-cta">处置 ›</span>
          </div>
        `).join('')}
      `;
    };

    if (localHits.length && !consultTask && /top|前\d|哪些/i.test(text)) {
      renderResults(`正在核对，先显示 ${localHits.length} 条相关预警`, localHits);
    } else {
      box.innerHTML = '<div class="empty-box">正在查看记录…</div>';
    }

    try {
      const res = await fetch(apiUrl('/api/ai/query'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: text, conversation,online:$('mOnline').checked,manager: st.manager,task:consultTask,previous:consultPrevious,candidates:consultList })
      }).then(readJson);
      if (ticket === askRevision && res && res.summary) {
        renderResults(res.summary, (res.items || []));
        addConsult(res,box);
        for(const row of res.customers||[]) {
          const hit=document.createElement('button');
          hit.className='m-card mv-item';
          hit.textContent=row.name+' · '+row.score+' 分 · '+(row.next_date||row.urgency)+' ›';
          hit.onclick=()=>window.dispatchEvent(new CustomEvent('mobileFocus',{detail:row.task}));
          box.append(hit);
        }
      }
    } catch {
      if (ticket === askRevision) box.textContent = '暂时查不到记录，请联网后重试';
    }
  }

  // Event delegation (single listener per container — zero per-card listener overhead!)
  $('mAlertsFeed').addEventListener('click', (e) => {
    const card = e.target.closest('[data-open-id]');
    if (card) openSheet(card.dataset.openId);
  });
  $('mCustomersFeed').addEventListener('click', (e) => {
    const card = e.target.closest('[data-cust-alert]');
    if (card) openSheet(card.dataset.custAlert);
  });
  $('mAskResult').addEventListener('click', (e) => {
    const card = e.target.closest('[data-ask-id]');
    if (card) openSheet(card.dataset.askId);
  });

  $('mRefreshBtn').addEventListener('click', () => loadBootstrap(true));
  $('mManagerSelect').addEventListener('change', (e) => {
    st.manager = e.target.value;
    clearConsult();
    ++askRevision;
    $('mAskResult').replaceChildren();
    applyHome({alerts: [], customers: [], kpi: {}});
    $('mAlertsFeed').textContent = '正在同步片区数据…';
    loadBootstrap(false);
  });

  document.querySelectorAll('[data-m-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (st.filter === btn.dataset.mFilter) return;
      st.filter = btn.dataset.mFilter;
      document.querySelectorAll('[data-m-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      renderFeed();
    });
  });

  document.querySelectorAll('[data-mtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (st.tab === btn.dataset.mtab) return;
      st.tab = btn.dataset.mtab;
      document.querySelectorAll('[data-mtab]').forEach((b) => b.classList.toggle('active', b === btn));
      $('mTabTasks').classList.toggle('hidden', st.tab !== 'tasks');
      $('mTabCustomers').classList.toggle('hidden', st.tab !== 'customers');
      $('mTabAsk').classList.toggle('hidden', st.tab !== 'ask');
      $('mTabVisits').classList.toggle('hidden', st.tab !== 'visits');
      window.scrollTo(0,0);
    });
  });

  $('msClose').addEventListener('click', closeSheet);
  $('mSheetMask').addEventListener('click', closeSheet);
  $('msResolveBtn').addEventListener('click', resolveActive);
  $('msNotifyBtn').addEventListener('click', notifyActive);
  $('msRefineBtn').addEventListener('click', refineWithDeepSeek);
  $('msCallBtn').addEventListener('click', () => toast('已调起脱敏安全外呼通道（演示）'));
  $('mAskForm').addEventListener('submit', (e) => {
    e.preventDefault();
    runAsk($('mAskInput').value);
  });
  document.querySelectorAll('.m-chip').forEach((c) => {
    c.addEventListener('click', () => {
      $('mAskInput').value = c.dataset.q;
      runAsk(c.dataset.q);
    });
  });

  window.addEventListener('visitSaved', () => loadBootstrap());
  // Init (1 single bootstrap HTTP call!)
  (async () => {
    try {
      const cached = !API_BASE && JSON.parse(localStorage.getItem(cacheKey));
      if (cached && Date.now() - cached.at < 900000) applyHome(cached, true);
      else localStorage.removeItem(cacheKey);
    } catch {}
    await loadBootstrap(false);
    const deepId = params.get('alert_id');
    if (deepId) openSheet(deepId);
  })();
})();
