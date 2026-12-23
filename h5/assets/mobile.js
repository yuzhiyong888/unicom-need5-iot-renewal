(() => {
  // Zero-dependency 60fps Mobile H5 Controller: single bootstrap + 0ms client filtering + optimistic UI
  const params = new URLSearchParams(window.location.search);
  const API_BASE = (params.get('api') || window.UNICOM_API_BASE || '').replace(/\/+$/, '');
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
    const v = Number(mb || 0);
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
    $('msAiBody').innerHTML = `
      <div class="script-block script-call"><b>📞 30秒外呼提词：</b><div style="margin-top:4px">${esc(adv.call_script)}</div></div>
      <div class="script-block script-sms"><b class="text-blue">💬 客户短信：</b><div style="margin-top:4px">${esc(adv.customer_sms)}</div></div>
    `;
  }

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

  async function loadBootstrap(showToast = false) {
    const btn = $('mRefreshBtn');
    btn?.classList.add('spinning');
    try {
      const q = st.manager ? `?manager=${encodeURIComponent(st.manager)}` : '';
      const data = await fetch(apiUrl(`/api/h5/bootstrap${q}`)).then((r) => r.json());
      st.kpi = data.kpi || st.kpi;
      st.alerts = data.alerts || [];
      st.alertMap = new Map(st.alerts.map((a) => [a.alert_id, a]));
      st.customers = data.customers || [];

      const sel = $('mManagerSelect');
      if (sel.options.length <= 1 && Array.isArray(data.managers)) {
        sel.innerHTML = '<option value="">全部片区</option>' + data.managers.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
        sel.value = st.manager;
      }

      renderKpi();
      renderFeed();
      renderCustomers();
      if (showToast) toast('已同步最新风控数据');
    } catch (_) {
      toast('网络波动，请点击右上角重试');
    } finally {
      btn?.classList.remove('spinning');
    }
  }

  // 0ms Instant Sheet Open — zero blank skeleton, immediate Tongtong script!
  async function openSheet(alertId) {
    st.activeId = alertId;
    clearTimeout(sheetCloseTimer);
    let a = st.alertMap.get(alertId);

    const mask = $('mSheetMask');
    const sh = $('mActionSheet');
    mask.classList.remove('hidden');
    sh.classList.remove('hidden');
    requestAnimationFrame(() => {
      mask.classList.add('is-open');
      sh.classList.add('is-open');
    });

    const fillFromAlert = (item) => {
      $('msBadgeRow').innerHTML = `${riskTag(item.risk_type)}<span class="stage-txt mono">${esc(item.stage_tag)}</span>`;
      $('msTitle').textContent = item.customer_name;
      $('msSub').textContent = `${item.account_id} · ${Number(item.card_count).toLocaleString()}张卡 · ${item.account_manager}`;
      $('msReasons').innerHTML = (item.reason_tags || []).map((t) => `<span class="reason-pill"># ${esc(t)}</span>`).join('');
      const adv = item.instant_advice || { call_script: '正在生成外呼提词...', customer_sms: '正在生成客户短信...' };
      renderAdviceBody(adv);
      const refBtn = $('msRefineBtn');
      refBtn.disabled = false;
      refBtn.textContent = String(item.ai_mode || '').includes('online') ? '通通在线 ✓' : 'DeepSeek 精修';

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
      $('msTitle').textContent = '加载预警详情...';
      $('msSub').textContent = alertId;
    }

    // Background hydrate sample cards (never blocks sheet slide-up)
    try {
      const detail = await fetch(apiUrl(`/api/alerts/${encodeURIComponent(alertId)}`)).then((r) => r.json());
      if (st.activeId !== alertId) return;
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
      if (st.activeId === alertId) $('msCards').innerHTML = '<div style="padding:6px 0;color:#86868b;font-size:11px">抽样卡加载稍慢，可直接处置</div>';
    }
  }

  function closeSheet() {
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
    const btn = $('msRefineBtn');
    btn.disabled = true;
    btn.textContent = 'DeepSeek 推演中...';
    try {
      const res = await fetch(apiUrl(`/api/alerts/${encodeURIComponent(id)}/ai-advice`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force_refresh: true })
      }).then((r) => r.json());
      const adv = res.advice || res;
      const item = st.alertMap.get(id);
      if (item) {
        item.instant_advice = adv;
        item.ai_mode = res.mode || 'deepseek_online';
      }
      if (st.activeId === id) {
        renderAdviceBody(adv);
        btn.textContent = String(res.mode || '').includes('online') ? '通通在线 ✓' : '本地精修 ✓';
      }
      toast('通通助手已完成话术精修');
    } catch (_) {
      btn.textContent = '重试精修';
      toast('在线精修超时，当前话术已可直接使用');
    } finally {
      btn.disabled = false;
    }
  }

  // Optimistic 0ms Resolve — instant silky feedback, syncs backend in background
  async function resolveActive() {
    const id = st.activeId;
    if (!id) return;
    const item = st.alertMap.get(id);
    const prevStatus = item?.status;
    if (item && item.status !== 'resolved') {
      item.status = 'resolved';
      st.kpi.pending_alerts = Math.max(0, Number(st.kpi.pending_alerts || 0) - 1);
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
        loadBootstrap(false);
      }
      toast('同步失败，已自动恢复状态，请重试');
    }
  }

  async function notifyActive() {
    const id = st.activeId;
    if (!id) return;
    const btn = $('msNotifyBtn');
    btn.disabled = true;
    toast('正在下发提醒...');
    try {
      const r = await fetch(apiUrl('/api/notifications/send'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alert_ids: [id], channel: 'sms', recipient_role: 'customer', custom_content: '' })
      }).then((x) => x.json());
      toast(r.webhook?.dispatched ? '已下发短信并同步群机器人 ✓' : `已下发 ${r.sent_count} 条客户提醒（防重 ${r.dedup_skipped} 条）`);
    } catch (_) {
      toast('下发提醒失败，请稍后重试');
    } finally {
      btn.disabled = false;
    }
  }

  // Instant 0ms local search preview + background server enrichment
  async function runAsk(q) {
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

    if (localHits.length) {
      renderResults(`通通助手秒速定位 ${localHits.length} 个重点高危账户（点任意卡片立即外呼处置）：`, localHits);
    } else {
      box.innerHTML = '<div class="empty-box">通通助手正在检索全量账户...</div>';
    }

    try {
      const res = await fetch(apiUrl('/api/ai/query'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: text })
      }).then((r) => r.json());
      if (res && res.summary) {
        renderResults(res.summary, (res.items || []).slice(0, 5));
      }
    } catch (_) {}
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

  // Init (1 single bootstrap HTTP call!)
  (async () => {
    await loadBootstrap(false);
    const deepId = params.get('alert_id');
    if (deepId) openSheet(deepId);
  })();
})();
