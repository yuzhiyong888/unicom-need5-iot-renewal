/* 中国联通 · 通通助手 — Apple Minimalist PC + H5 Dual-End Engine */
window.App = (() => {
  let overviewSeq = 0, workspaceSeq = 0, drawerSeq = 0, querySeq = 0, previewSeq = 0, notifSeq = 0;
  const state = {
    nav: 'overview',
    wsTab: 'postpaid',
    chartMode: 'ranking',
    rankLine: 'all',
    qrUrl: '',
    selectedManager: '',
    refDate: '2026-07-25',
    countdownSeconds: 0,
    overview: null,
    rules: {
      billing_day: 26, run_day: 25, postpaid_threshold_pct: 95,
      single_card_anomaly_mult: 3, single_card_anomaly_share_pct: 15,
      overage_price_per_gb: 30, prepaid_skip_auto_renew: true,
      prepaid_first_days: 15, prepaid_second_days: 3,
      grace_default_days: 360, grace_advance_months: 1, recovery_rate_pct: 45
    },
    ws: { page: 1, page_size: 15, total: 0, items: [], search: '', status: 'all', stage_tag: '' },
    activeAlertId: null,
    activeDetail: null,
    activeAiTab: 'diagnosis',
    pendingUploadFile: null,
    pendingMapping: {}
  };

  // ==================== Utilities ====================
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const intFormat = new Intl.NumberFormat('zh-CN');
  const fmtInt = n => intFormat.format(Number(n || 0));
  const fmtMoney = (n) => {
    const v = Number(n || 0);
    return v >= 10000 ? `¥${(v / 10000).toFixed(2)}万` : `¥${v.toLocaleString('zh-CN', {maximumFractionDigits: 2})}`;
  };
  const fmtTrafficMb = (mb) => {
    if (mb == null || !Number.isFinite(Number(mb))) return '暂无用量';
    const v = Number(mb);
    if (v > 0 && v < .01) return '&lt;0.01 MB';
    if (v >= 1024) return `${(v / 1024).toFixed(2)} GB`;
    return v === 0 ? '0 MB' : `${v.toFixed(v < 10 ? 2 : 1)} MB`;
  };
  const fmtPoolPairGb = (uGb, tGb) => {
    return [uGb, tGb].map(v => fmtTrafficMb(v == null ? null : Number(v) * 1024)).join(' / ');
  };
  const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const refreshIcons = () => window.lucide?.createIcons?.();

  async function api(url, opts = {}) {
    const r = await fetch(url, opts);
    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      let msg = txt;
      try { msg = JSON.parse(txt).detail || txt; } catch (_) {}
      throw new Error(msg || `HTTP ${r.status}`);
    }
    return r.json();
  }

  function toast(msg, type = 'info') {
    const box = document.getElementById('toastContainer');
    if (!box) return;
    const dot = { success: 'bg-[#34C759]', error: 'bg-[#FF3B30]', warn: 'bg-[#FF9500]', info: 'bg-[#007AFF]' }[type] || 'bg-[#007AFF]';
    const el = document.createElement('div');
    el.className = 'toast-item px-4 py-3 rounded-2xl border border-black/[0.08] bg-white/95 backdrop-blur-xl shadow-xl text-xs font-medium text-[#1D1D1F] max-w-sm flex items-center gap-2.5';
    el.innerHTML = `<span class="w-2 h-2 rounded-full shrink-0 ${dot}"></span><span>${esc(msg)}</span>`;
    box.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity 0.25s'; setTimeout(() => el.remove(), 260); }, 3200);
  }

  function riskBadge(type) {
    if (type === 'postpaid_overage') return '<span class="px-2.5 py-0.5 rounded-full bg-red-50 text-[#D70015] font-semibold">后付费超套</span>';
    if (type === 'prepaid_expire') return '<span class="px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 font-semibold">预付费停用</span>';
    return '<span class="px-2.5 py-0.5 rounded-full bg-blue-50 text-[#007AFF] font-semibold">激活宽限期</span>';
  }

  function statusBadge(s) {
    const m = {
      pending: ['待提醒', 'bg-red-50 text-[#D70015]'],
      notified: ['已提醒', 'bg-amber-50 text-amber-800'],
      contacted: ['已沟通', 'bg-blue-50 text-[#007AFF]'],
      resolved: ['已消警', 'bg-emerald-50 text-emerald-700']
    };
    const [lbl, cls] = m[s] || ['待处理', 'bg-black/[0.05] text-[#6E6E73]'];
    return `<span class="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-medium ${cls}">${lbl}</span>`;
  }

  // ==================== Countdown ====================
  function renderCountdown() {
    const h = Math.floor(state.countdownSeconds / 3600);
    const m = Math.floor((state.countdownSeconds % 3600) / 60);
    const s = state.countdownSeconds % 60;
    const p = (v) => String(v).padStart(2, '0');
    setText('hdrCountdown', `${p(h)}:${p(m)}:${p(s)}`);
  }

  function startClock() {
    setInterval(() => { if (state.countdownSeconds > 0) state.countdownSeconds -= 1; renderCountdown(); }, 1000);
  }

  // ==================== Core Overview & Hero Chart ====================
  async function loadHealth() {
    try {
      const h = await api('/api/health');
      if (h.ref_date) state.refDate = h.ref_date;
      setText('hdrLlmStatus', h.llm_configured ? '通通助手 · DeepSeek' : '通通助手 · 本地分析');
      document.getElementById('tcMode').dataset.available=h.llm_configured?'yes':'no';
    } catch (_) {}
  }

  async function loadRules() {
    try {
      const r = await api('/api/rules');
      state.rules = { ...state.rules, ...(r.rules || r) };
      syncRulesUI();
    } catch (_) {}
  }

  function syncRulesUI() {
    const form = document.getElementById('rulesForm');
    if (form) {
      Object.entries(state.rules).forEach(([k, v]) => {
        const el = form.elements[k];
        if (!el) return;
        if (el.type === 'checkbox') el.checked = Boolean(v);
        else el.value = v;
      });
    }
    setText('kpiThresholdLabel', `${state.rules.postpaid_threshold_pct}%`);
    setText('billingLabel', `距 ${state.rules.billing_day} 日 00:00 出账`);
    setText('prepaidWindow', `T-${state.rules.prepaid_first_days} / T-${state.rules.prepaid_second_days}`);
    document.querySelectorAll('[data-run-day]').forEach(el => el.textContent = state.rules.run_day);
    const slider = document.getElementById('roiRecoverySlider');
    if (slider) slider.value = state.rules.recovery_rate_pct ?? 45;
    updateRoi();
  }

  async function loadOverview(boot, rulesReady) {
    const ticket = ++overviewSeq;
    const q = state.selectedManager ? `?manager=${encodeURIComponent(state.selectedManager)}` : '';
    const data = await api(`/api/dashboard/overview${q}`);
    if (rulesReady) await rulesReady;
    if (ticket !== overviewSeq) return;
    state.overview = data;
    if (state.selectedManager && !data.managers.includes(state.selectedManager)) {
      state.selectedManager = '';
      return refreshCurrent();
    }
    window.dispatchEvent(new CustomEvent('portfolio', {detail: {manager: state.selectedManager, data, retention: boot?.retention}}));
    if (data.ref_date) {
      state.refDate = data.ref_date;
      const [y, m] = data.ref_date.split('-').map(Number);
      const target = new Date(y, m - 1 + state.rules.grace_advance_months, 1);
      const ny = target.getFullYear(), nm = String(target.getMonth() + 1).padStart(2, '0');
      setText('graceMonthChip', `${m}月盯${nm}月 (${ny}-${nm})`);
    }
    if (typeof data.billing_countdown_hours === 'number') {
      state.countdownSeconds = Math.max(0, Math.round(data.billing_countdown_hours * 3600));
      renderCountdown();
    }

    const k = data.kpi || {};
    setText('kpiTotalCards', fmtInt(k.total_cards));
    setText('kpiScanMs', `${data.last_scan_ms || 0} ms`);
    setText('kpiTotalExposure', fmtMoney(k.total_at_risk_revenue));
    setText('kpiPostpaidAccounts', fmtInt(k.postpaid_high_risk_accounts));
    setText('kpiOverageCost', fmtMoney(k.postpaid_est_overage_cost));
    setText('kpiPrepaidCards', fmtInt(k.prepaid_expiring_cards));
    setText('kpiPrepaidAccounts', fmtInt(k.prepaid_expiring_accounts));
    setText('kpiAutoRenewSkipped', fmtInt(k.prepaid_auto_renew_skipped));
    setText('kpiGraceCards', fmtInt(k.grace_expiring_cards));
    setText('kpiGraceAccounts', fmtInt(k.grace_expiring_accounts));
    setText('kpiResolvedCount', fmtInt(k.resolved_alerts));
    const resolved = Number(k.resolved_alerts || 0);
    if (boot?.remote && lastSyncedResolved !== null && resolved > lastSyncedResolved) {
      toast('手机 H5 已完成 ' + (resolved-lastSyncedResolved) + ' 笔消警，PC 后台已自动同步！', 'success');
    }
    lastSyncedResolved = resolved;

    // Managers dropdown
    const sel = document.getElementById('managerSelect');
    if (sel && Array.isArray(data.managers)) {
      const cur = state.selectedManager;
      sel.innerHTML = '<option value="">全局视角</option>' + data.managers.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
      sel.value = cur;
    }

    updateRoi();
    renderHeroChart();
  }

  function updateRoi() {
    const exp = Number(state.overview?.kpi?.total_at_risk_revenue || 0);
    const rate = Number(document.getElementById('roiRecoverySlider')?.value ?? state.rules.recovery_rate_pct ?? 45);
    setText('roiSliderVal', `${rate}%`);
    setText('roiSaved', fmtMoney(exp * rate / 100));
  }

  let watchingChart = false, loadingChart = false;
  function startHeroChart() {
    if (loadingChart) return;
    loadingChart = true;
    RiskCharts.ready().then(renderHeroChart).catch(() => {
      const retry = document.createElement('button');
      retry.textContent = '图表加载失败，点击重试';
      retry.onclick = startHeroChart;
      document.getElementById('chartHeroStage')?.replaceChildren(retry);
    }).finally(() => { loadingChart = false; });
  }
  function renderHeroChart() {
    const data = state.overview;
    if (!data || !window.RiskCharts) return;
    const mode = state.chartMode;
    const titles = {
      ranking: ['高风险客户 Top 10', '点客户名称或横条，查看预警详情'],
      timeline: ['近期到期分布', '预付费停用和激活宽限分别统计'],
      donut: ['风险金额分布', '按预警类型统计未处理金额']
    };
    setText('heroChartTitle', titles[mode][0]);
    setText('heroChartSub', titles[mode][1]);
    document.getElementById('rankingFilterBar')?.classList.toggle('hidden', mode !== 'ranking');

    if (!window.echarts) {
      if (!watchingChart && window.IntersectionObserver) {
        watchingChart = true;
        const watch = new IntersectionObserver(entries => {
          if (entries.some(entry => entry.isIntersecting)) {
            watch.disconnect();
            startHeroChart();
          }
        }, {rootMargin:'360px'});
        watch.observe(document.getElementById('chartHeroStage'));
        // Warm below-fold charts after the portrait has painted, even without scrolling.
        requestAnimationFrame(() => requestAnimationFrame(() => {
          setTimeout(() => { watch.disconnect(); if (!window.echarts) startHeroChart(); }, 900);
        }));
      } else startHeroChart();
      return;
    }
    if (mode === 'ranking') {
      RiskCharts.renderTopRiskBarChart(
        'chartHeroStage',
        data.matrix_points || [],
        state.rankLine,
        (id) => openDrawer(id),
        Number(state.rules.postpaid_threshold_pct || 95)
      );
    } else if (mode === 'timeline') {
      RiskCharts.renderExpiryTimelineChart('chartHeroStage', data.expiry_timeline || []);
    } else {
      RiskCharts.renderRiskDonutChart('chartHeroStage', data.risk_distribution || [], data.kpi?.total_at_risk_revenue || 0);
    }
  }

  // ==================== Unified Risk Workspace ====================
  function openWorkspaceTab(subTab) {
    state.ws.search = '';
    state.ws.status = 'all';
    document.getElementById('wsSearchInput').value = '';
    document.getElementById('wsStatusSelect').value = 'all';
    state.wsTab = subTab;
    state.ws.page = 1;
    state.ws.stage_tag = '';
    switchNav('workspace');
  }

  async function loadWorkspace() {
    const ticket = ++workspaceSeq;
    try {
      await fetchWorkspace(ticket);
    } catch (err) {
      if (ticket !== workspaceSeq) return;
      document.getElementById('wsTableBody').innerHTML =
        '<tr><td colspan="8" class="py-12 text-center">列表读取失败，请重新选择上方标签重试。</td></tr>';
      toast('风险处置加载失败。' + err.message, 'error');
    }
  }

  async function fetchWorkspace(ticket) {
    document.querySelectorAll('[data-ws]').forEach((b) => b.classList.toggle('active', b.dataset.ws === state.wsTab));
    state.ws.items = [];
    document.getElementById('wsTableBody').innerHTML = '<tr><td colspan="8">正在读取…</td></tr>';
    document.getElementById('wsPager').replaceChildren();
    const showBatch = ['postpaid', 'prepaid', 'grace'].includes(state.wsTab);
    document.getElementById('wsBatchBtn')?.classList.toggle('hidden', !showBatch);
    document.getElementById('wsStatusSelect')?.classList.toggle('hidden', !showBatch);

    renderWsContextStrip();

    if (state.wsTab !== 'notifications' && state.ws.search) loadNotificationsCount();
    if (state.wsTab === 'customers') return loadCustomersTable(ticket);
    if (state.wsTab === 'notifications') return loadNotificationsTable(ticket);

    const typeMap = { postpaid: 'postpaid_overage', prepaid: 'prepaid_expire', grace: 'grace_expire' };
    const p = new URLSearchParams({
      risk_type: typeMap[state.wsTab],
      page: String(state.ws.page),
      page_size: String(state.ws.page_size),
      sort_by: 'priority_score'
    });
    if (state.selectedManager) p.set('manager', state.selectedManager);
    if (state.ws.search) p.set('search', state.ws.search);
    if (state.ws.status && state.ws.status !== 'all') p.set('status', state.ws.status);
    if (state.ws.stage_tag) p.set('stage_tag', state.ws.stage_tag);

    const res = await api(`/api/alerts?${p.toString()}`);
    if (ticket !== workspaceSeq) return;
    state.ws.items = res.items || [];
    if (state.ws.page > 1 && !state.ws.items.length) {
      return wsPage(Math.max(1, Math.ceil(res.total / state.ws.page_size)));
    }
    state.ws.total = Number(res.total || 0);
    renderWsAlertTable();
    renderWsPager();
  }

  function renderWsContextStrip() {
    const strip = document.getElementById('wsContextStrip');
    if (!strip) return;
    const th = Number(state.rules.postpaid_threshold_pct || 95);
    const k = state.overview?.kpi || {};

    if (state.wsTab === 'postpaid') {
      strip.innerHTML = `
        <div class="text-xs text-[#424245]">
          <b class="text-[#1D1D1F]">后付费灵活共享 · ${state.rules.run_day} 日集中核算</b> — 每月 ${state.rules.billing_day} 日 00:00 出账，达到 <b class="text-[#D70015] font-mono">${th}%</b> 触发预警并辅助排查异常高耗单卡
        </div>
        <div class="flex items-center gap-3 min-w-[260px]">
          <span class="text-xs text-[#6E6E73] whitespace-nowrap">实时调阈值</span>
          <input id="liveThresholdSlider" type="range" min="${Math.min(80, th)}" max="100" step="0.5" value="${th}" class="apple-slider flex-1" />
          <span id="liveThresholdVal" class="font-mono font-bold text-[#D70015] w-10 text-right">${th}%</span>
        </div>
      `;
      let timer = null;
      document.getElementById('liveThresholdSlider')?.addEventListener('input', (e) => {
        const val = Number(e.target.value);
        setText('liveThresholdVal', `${val}%`);
        setText('kpiThresholdLabel', `${val}%`);
        clearTimeout(timer);
        timer = setTimeout(() => saveRules({ postpaid_threshold_pct: val }), 260);
      });
    } else if (state.wsTab === 'prepaid') {
      const first = 'T-' + state.rules.prepaid_first_days, second = 'T-' + state.rules.prepaid_second_days;
      strip.innerHTML = `
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <button class="sub-seg ${state.ws.stage_tag === '' ? 'active' : ''}" onclick="App.setPrepaidStage('')">全部到期停用</button>
          <button class="sub-seg ${state.ws.stage_tag === second ? 'active' : ''}" onclick="App.setPrepaidStage('${second}')">${second} 二次临期</button>
          <button class="sub-seg ${state.ws.stage_tag === first ? 'active' : ''}" onclick="App.setPrepaidStage('${first}')">${first} 首次提前</button>
        </div>
        <div class="text-xs font-medium text-emerald-700 bg-emerald-50 px-3 py-1.5 rounded-full">
          自动续约护盾已跳过 <b class="font-mono">${fmtInt(k.prepaid_auto_renew_skipped)}</b> 张自动续约卡
        </div>
      `;
    } else if (state.wsTab === 'grace') {
      strip.innerHTML = `
        <div class="text-xs text-[#424245]">
          <b class="text-[#1D1D1F]">SIM 卡激活宽限期 · 独立时间轴</b> — 严格与预付费套餐到期隔离，缺失宽限期到期日时自动按「发货/开卡日 + ${state.rules.grace_default_days} 天」推算
        </div>
        <span class="text-xs font-mono font-semibold text-[#007AFF] bg-blue-50 px-3 py-1 rounded-full">${document.getElementById('graceMonthChip')?.textContent || '提前一自然月'}</span>
      `;
    } else if (state.wsTab === 'customers') {
      strip.innerHTML = `
        <div class="text-xs text-[#424245]">
          <b class="text-[#1D1D1F]">客户健康评分</b> — 按账户风险和零流量卡占比计算，健康分越低越需要跟进
        </div>
        <span class="text-xs font-mono text-[#6E6E73]">按健康分从危到安排序</span>
      `;
    } else {
      strip.innerHTML = `
        <div class="text-xs text-[#424245]">
          <b class="text-[#1D1D1F]">聚合提醒与防重回执流水</b> — 按「客户经理 × 客户 × 账户」合并打包防骚扰，支持真实 Webhook 同步群推送
        </div>
        <button onclick="App.exportCsv('all')" class="btn-ghost px-3.5 py-1 rounded-full text-xs font-medium">导出脱敏外呼 CSV</button>
      `;
    }
  }

  function setPrepaidStage(tag) {
    state.ws.stage_tag = tag;
    state.ws.page = 1;
    loadWorkspace();
  }

  function renderWsAlertTable() {
    const thead = document.getElementById('wsTableHead');
    const tbody = document.getElementById('wsTableBody');
    const th = Number(state.rules.postpaid_threshold_pct || 95);
    const pinLeft = Math.min(98, Math.max(50, (th / 110) * 100));

    if (state.wsTab === 'postpaid') {
      thead.innerHTML = `
        <tr class="border-b border-black/[0.06] bg-black/[0.015] text-[#86868B] font-medium">
          <th class="py-3.5 px-5">脱敏客户 / 账户</th>
          <th class="py-3.5 px-3">归属经理</th>
          <th class="py-3.5 px-3 w-64">共享池水位</th>
          <th class="py-3.5 px-3 text-right">预计超套 / 估损</th>
          <th class="py-3.5 px-3">单卡异常</th>
          <th class="py-3.5 px-3">状态</th>
          <th class="py-3.5 px-5 text-right">操作</th>
        </tr>`;
      tbody.innerHTML = state.ws.items.length
        ? state.ws.items.map((a) => {
            const pct = Number(a.metric_primary || 0);
            const barW = Math.min(100, (pct / 110) * 100);
            const barCls = pct >= th ? 'danger' : pct >= 85 ? 'warn' : 'safe';
            const md = a.metric_detail || {};
            return `
            <tr class="data-row" onclick="App.openDrawer('${esc(a.alert_id)}')">
              <td class="py-3.5 px-5">
                <div class="font-semibold text-[#1D1D1F]">${esc(a.customer_name)}</div>
                <div class="text-[11px] font-mono text-[#86868B]">${esc(a.account_id)} · ${fmtInt(a.card_count)}张卡</div>
              </td>
              <td class="py-3.5 px-3 text-[#424245]">${esc(a.account_manager)}</td>
              <td class="py-3.5 px-3">
                <div class="flex justify-between text-[11px] font-mono mb-1.5">
                  <span class="${pct >= th ? 'text-[#D70015] font-bold' : 'text-amber-700 font-semibold'}">${pct.toFixed(2)}%</span>
                  <span class="text-[#86868B]">${fmtPoolPairGb(md.used_gb, md.pool_total_gb)}</span>
                </div>
                <div class="pool-bar-track"><div class="pool-bar-fill ${barCls}" style="width:${barW.toFixed(1)}%"></div><div class="pool-threshold-pin" style="left:${pinLeft.toFixed(1)}%"></div></div>
              </td>
              <td class="py-3.5 px-3 text-right font-mono">
                <div class="${md.projected_overage_gb > 0 ? 'text-[#D70015] font-semibold' : 'text-[#86868B]'}">${md.projected_overage_gb > 0 ? `+${fmtTrafficMb(md.projected_overage_gb * 1024)}` : '未超套'}</div>
                <div class="text-[10.5px] text-[#86868B]">${md.est_overage_cost > 0 ? fmtMoney(md.est_overage_cost) : '--'}</div>
              </td>
              <td class="py-3.5 px-3">${a.anomaly_card_count > 0 ? `<span class="px-2.5 py-0.5 rounded-full bg-red-50 text-[#D70015] font-mono font-semibold text-[11px]">异常 ${a.anomaly_card_count} 张</span>` : '<span class="text-[#86868B]">平稳</span>'}</td>
              <td class="py-3.5 px-3">${statusBadge(a.status)}</td>
              <td class="py-3.5 px-5 text-right space-x-1.5 whitespace-nowrap" onclick="event.stopPropagation()">
                <button onclick="App.openDrawer('${esc(a.alert_id)}', true)" class="px-3 py-1 rounded-full bg-[#007AFF]/10 hover:bg-[#007AFF] text-[#007AFF] hover:text-white font-semibold transition">查看建议</button>
                ${a.status !== 'resolved' ? `<button onclick="App.quickResolve('${esc(a.alert_id)}')" class="px-2.5 py-1 rounded-full bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white font-semibold transition">已调档</button>` : ''}
              </td>
            </tr>`;
          }).join('')
        : '<tr><td colspan="7" class="py-12 text-center text-[#86868B]">暂无匹配记录</td></tr>';
    } else {
      const isPre = state.wsTab === 'prepaid';
      thead.innerHTML = `
        <tr class="border-b border-black/[0.06] bg-black/[0.015] text-[#86868B] font-medium">
          <th class="py-3.5 px-5">阶段 / 周期</th>
          <th class="py-3.5 px-3">脱敏客户 / 账户</th>
          <th class="py-3.5 px-3">归属经理</th>
          <th class="py-3.5 px-3 text-right">${isPre ? '即将停用卡数' : '待激活卡数'}</th>
          <th class="py-3.5 px-3 text-right">${isPre ? '距到期' : '宽限期目标'}</th>
          <th class="py-3.5 px-3 text-right">年化敞口</th>
          <th class="py-3.5 px-3">状态</th>
          <th class="py-3.5 px-5 text-right">操作</th>
        </tr>`;
      tbody.innerHTML = state.ws.items.length
        ? state.ws.items.map((a) => `
          <tr class="data-row" onclick="App.openDrawer('${esc(a.alert_id)}')">
            <td class="py-3.5 px-5"><span class="px-2.5 py-0.5 rounded-full font-mono text-[11px] font-semibold ${a.severity === 'critical' ? 'bg-red-50 text-[#D70015]' : isPre ? 'bg-amber-50 text-amber-800' : 'bg-blue-50 text-[#007AFF]'}">${esc(a.stage_tag)}</span></td>
            <td class="py-3.5 px-3"><div class="font-semibold text-[#1D1D1F]">${esc(a.customer_name)}</div><div class="text-[11px] font-mono text-[#86868B]">${esc(a.account_id)} · ${esc(a.industry)}</div></td>
            <td class="py-3.5 px-3 text-[#424245]">${esc(a.account_manager)}</td>
            <td class="py-3.5 px-3 text-right font-mono font-bold text-[#1D1D1F]">${fmtInt(a.card_count)} 张</td>
            <td class="py-3.5 px-3 text-right font-mono font-semibold ${a.severity === 'critical' ? 'text-[#D70015]' : 'text-[#6E6E73]'}">${isPre ? `剩 ${a.metric_primary} 天` : esc(a.metric_detail?.target_month || '--')}</td>
            <td class="py-3.5 px-3 text-right font-mono font-bold text-[#1D1D1F]">${fmtMoney(a.at_risk_revenue)}</td>
            <td class="py-3.5 px-3">${statusBadge(a.status)}</td>
            <td class="py-3.5 px-5 text-right space-x-1.5 whitespace-nowrap" onclick="event.stopPropagation()">
              <button onclick="App.openDrawer('${esc(a.alert_id)}', true)" class="px-3 py-1 rounded-full bg-[#007AFF]/10 hover:bg-[#007AFF] text-[#007AFF] hover:text-white font-semibold transition">查看建议</button>
              ${a.status !== 'resolved' ? `<button onclick="App.quickResolve('${esc(a.alert_id)}')" class="px-2.5 py-1 rounded-full bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white font-semibold transition">已办消警</button>` : ''}
            </td>
          </tr>`).join('')
        : '<tr><td colspan="8" class="py-12 text-center text-[#86868B]">暂无匹配记录</td></tr>';
    }
  }

  async function loadCustomersTable(ticket) {
    const p = new URLSearchParams({ page: String(state.ws.page), page_size: String(state.ws.page_size) });
    if (state.selectedManager) p.set('manager', state.selectedManager);
    if (state.ws.search) p.set('search', state.ws.search);
    let res = await api(`/api/customers?${p}`);
    if (ticket !== workspaceSeq) return;
    // An older server may only accept customer identifiers in this view.
    if (!res.total && state.ws.search && state.ws.page === 1) {
      const account = state.ws.search.toLowerCase();
      const alerts = await api(`/api/alerts?${p}`);
      const hit = alerts.items.find(a => a.account_id.toLowerCase() === account);
      if (hit && ticket === workspaceSeq) {
        p.set('search', hit.customer_id);
        res = await api(`/api/customers?${p}`);
      }
    }
    if (ticket !== workspaceSeq) return;
    state.ws.total = Number(res.total || 0);
    const thead = document.getElementById('wsTableHead');
    const tbody = document.getElementById('wsTableBody');
    thead.innerHTML = `
      <tr class="border-b border-black/[0.06] bg-black/[0.015] text-[#86868B] font-medium">
        <th class="py-3.5 px-5">脱敏客户 / 行业</th>
        <th class="py-3.5 px-3">归属客户经理</th>
        <th class="py-3.5 px-3 text-right">总卡数 / 账户</th>
        <th class="py-3.5 px-3">风险类型</th>
        <th class="py-3.5 px-3 text-right">沉默卡率</th>
        <th class="py-3.5 px-3 text-right">风险敞口</th>
        <th class="py-3.5 px-3 text-center">续约健康分</th>
        <th class="py-3.5 px-5 text-right">入口</th>
      </tr>`;
    tbody.innerHTML = (res.items || []).length
      ? res.items.map((c) => {
          const scoreCls = c.health_score < 40 ? 'bg-red-50 text-[#D70015]' : c.health_score < 65 ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700';
          return `
          <tr class="data-row" ${c.top_alert_id ? `onclick="App.openDrawer('${esc(c.top_alert_id)}')"` : ''}>
            <td class="py-3.5 px-5"><div class="font-semibold text-[#1D1D1F]">${esc(c.customer_name)}</div><div class="text-[11px] font-mono text-[#86868B]">${esc(c.customer_id)} · ${esc(c.industry)}</div></td>
            <td class="py-3.5 px-3 text-[#424245]">${esc(c.account_manager)}</td>
            <td class="py-3.5 px-3 text-right font-mono">${fmtInt(c.total_cards)} 张 <span class="text-[#86868B]">(${c.account_count}户)</span></td>
            <td class="py-3.5 px-3 space-x-1 whitespace-nowrap">
              ${c.postpaid_alerts ? `<span class="px-2 py-0.5 rounded-full bg-red-50 text-[#D70015] font-mono font-semibold">超套${c.postpaid_alerts}</span>` : ''}
              ${c.prepaid_alerts ? `<span class="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 font-mono font-semibold">停用${c.prepaid_alerts}</span>` : ''}
              ${c.grace_alerts ? `<span class="px-2 py-0.5 rounded-full bg-blue-50 text-[#007AFF] font-mono font-semibold">宽限${c.grace_alerts}</span>` : ''}
              ${!c.total_active_alerts ? '<span class="text-emerald-600 font-medium">全部健康</span>' : ''}
            </td>
            <td class="py-3.5 px-3 text-right font-mono ${c.silent_ratio_pct >= 60 ? 'text-[#D70015] font-bold' : 'text-[#6E6E73]'}">${c.silent_ratio_pct}%</td>
            <td class="py-3.5 px-3 text-right font-mono font-bold text-[#1D1D1F]">${fmtMoney(c.at_risk_revenue)}</td>
            <td class="py-3.5 px-3 text-center"><span class="px-2.5 py-0.5 rounded-full font-mono font-bold ${scoreCls}">${c.health_score}</span></td>
            <td class="py-3.5 px-5 text-right" onclick="event.stopPropagation()">
              ${c.top_alert_id ? `<button onclick="App.openDrawer('${esc(c.top_alert_id)}', true)" class="px-3 py-1 rounded-full bg-[#007AFF]/10 hover:bg-[#007AFF] text-[#007AFF] hover:text-white font-semibold transition">最急处置</button>` : '<span class="text-[#86868B]">--</span>'}
            </td>
          </tr>`;
        }).join('')
      : '<tr><td colspan="8" class="py-12 text-center text-[#86868B]">暂无客户画像数据</td></tr>';
    renderWsPager();
  }

  async function notificationPage(page, size) {
    const manager = state.selectedManager;
    const search = state.wsTab === 'notifications' ? state.ws.search : '';
    const params = new URLSearchParams({page, page_size: size, manager, search});
    const result = await api('/api/notifications?' + params);
    if (!(manager || search) || !result.total || result.items[0]?.available !== undefined) return result;

    // Rolling upgrade: older servers ignore notification filters. Match scoped alert IDs
    // before displaying any receipts, even when the old server returned global results.
    const collect = async (path, filters) => {
      const items = [];
      for (let n = 1; ; n++) {
        const args = new URLSearchParams({...filters, page: n, page_size: 1000});
        const chunk = await api(path + '?' + args);
        items.push(...chunk.items);
        if (!chunk.items.length || items.length >= chunk.total) return items;
      }
    };
    const [alerts, receipts] = await Promise.all([
      collect('/api/alerts', {manager, search}), collect('/api/notifications', {})
    ]);
    const scope = new Set(alerts.map(a => a.alert_id));
    const matches = receipts.filter(r => scope.has(r.alert_id));
    return {total: matches.length, items: matches.slice((page-1)*size, page*size)};
  }

  async function loadNotificationsCount() {
    const ticket = ++notifSeq;
    try {
      const r = await notificationPage(1, 1);
      if (ticket !== notifSeq) return;
      setText('wsNotifCount', fmtInt(r.total));
      setText('syncNotifNum', fmtInt(r.total));
    } catch (_) {}
  }

  async function loadNotificationsTable(ticket) {
    ++notifSeq;
    const res = await notificationPage(state.ws.page, state.ws.page_size);
    if (ticket !== workspaceSeq) return;
    state.ws.total = Number(res.total || 0);
    setText('wsNotifCount', fmtInt(state.ws.total));
    setText('syncNotifNum', fmtInt(state.ws.total));
    const thead = document.getElementById('wsTableHead');
    const tbody = document.getElementById('wsTableBody');
    thead.innerHTML = `
      <tr class="border-b border-black/[0.06] bg-black/[0.015] text-[#86868B] font-medium whitespace-nowrap">
        <th class="py-3.5 px-5">发送时间</th>
        <th class="py-3.5 px-3">通道 / 对象</th>
        <th class="py-3.5 px-3">脱敏接收人</th>
        <th class="py-3.5 px-3">预警单</th>
        <th class="py-3.5 px-3">摘要内容</th>
        <th class="py-3.5 px-5 text-right">状态</th>
      </tr>`;
    const ch = { sms: '短信', voice: '语音', wecom: '群推送' };
    const rl = { manager: '经理', customer: '客户', both: '双方' };
    tbody.innerHTML = (res.items || []).length
      ? res.items.map((n) => `
        <tr ${n.available === false ? 'title="历史记录，原预警不在当前批次"' : `class="data-row" onclick="App.openDrawer('${esc(n.alert_id)}')"`}>
          <td class="py-3 px-5 font-mono text-[#6E6E73] whitespace-nowrap">${esc(n.created_at || n.sent_at || '--')}</td>
          <td class="py-3 px-3 whitespace-nowrap"><span class="px-2 py-0.5 rounded-full bg-blue-50 text-[#007AFF] font-medium">${ch[n.channel] || esc(n.channel)}</span> <span class="text-[#6E6E73] ml-1">${rl[n.recipient_role] || ''}</span></td>
          <td class="py-3 px-3 font-mono text-[#1D1D1F] whitespace-nowrap">${esc(n.recipient_masked || '--')}</td>
          <td class="py-3 px-3 font-mono text-[#007AFF] whitespace-nowrap">${esc((n.alert_id || '').slice(0, 16))}…</td>
          <td class="py-3 px-3 text-[#424245] max-w-md truncate" title="${esc(n.content || '')}">${esc(n.content || '--')}</td>
          <td class="py-3 px-5 text-right whitespace-nowrap"><span class="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold">${esc(n.status || 'sent')}</span></td>
        </tr>`).join('')
      : '<tr><td colspan="6" class="py-12 text-center text-[#86868B]">暂无提醒发送流水</td></tr>';
    renderWsPager();
  }

  function renderWsPager() {
    const el = document.getElementById('wsPager');
    if (!el) return;
    const totalPages = Math.max(1, Math.ceil(state.ws.total / state.ws.page_size));
    el.innerHTML = `
      <span>第 <b class="text-[#1D1D1F] font-mono">${state.ws.page}</b> / ${totalPages} 页 · 共 ${fmtInt(state.ws.total)} 条</span>
      <div class="flex gap-2">
        <button ${state.ws.page <= 1 ? 'disabled' : ''} onclick="App.wsPage(${state.ws.page - 1})" class="btn-ghost px-3 py-1 rounded-full disabled:opacity-40">上一页</button>
        <button ${state.ws.page >= totalPages ? 'disabled' : ''} onclick="App.wsPage(${state.ws.page + 1})" class="btn-ghost px-3 py-1 rounded-full disabled:opacity-40">下一页</button>
      </div>`;
  }

  function wsPage(p) { state.ws.page = Math.max(1, p); loadWorkspace(); }

  // ==================== Detail Drawer & Tongtong Strategy ====================
  function renderDrawerStatus(a) {
    const resolved = a.status === 'resolved';
    const observing = a.severity === 'medium';
    document.getElementById('drwStatusBadge').innerHTML = statusBadge(a.status);
    document.getElementById('drwResolveBtn').disabled = resolved;
    setText('drwResolveBtn', resolved ? '已消警' : '标记已处理 · 消警');
    document.getElementById('drwSendNotifBtn').disabled = resolved || observing;
    setText('drwSendNotifBtn', observing ? '观察中，暂不提醒' : '下发提醒');
  }

  async function openDrawer(alertId, autoAi = false) {
    const ticket = ++drawerSeq;
    state.activeAlertId = state.activeDetail = null;
    const drawer = document.getElementById('detailDrawer');
    drawer.setAttribute('aria-busy', 'true');
    closeSpotlight();
    document.getElementById('drawerBackdrop')?.classList.remove('hidden');
    document.getElementById('detailDrawer')?.classList.remove('translate-x-full');

    let detail;
    try {
      detail = await api(`/api/alerts/${encodeURIComponent(alertId)}`);
    } catch (err) {
      if (ticket === drawerSeq) { closeDrawer(); toast(err.message, 'error'); }
      return;
    }
    if (ticket !== drawerSeq) return;
    drawer.removeAttribute('aria-busy');
    state.activeAlertId = alertId;
    document.getElementById('drwGenAiBtn').disabled = false;
    setText('drwGenAiBtn', '查看建议');
    state.activeDetail = detail;
    const a = detail.alert || {};

    document.getElementById('drwRiskBadge').innerHTML = riskBadge(a.risk_type);
    setText('drwStageBadge', a.stage_tag || '--');
    renderDrawerStatus(a);
    setText('drwCustomerName', a.customer_name || '--');
    setText('drwAccountId', `${a.account_id || '--'} (${fmtInt(a.card_count)}张)`);
    setText('drwIndustry', a.industry || '物联网');
    setText('drwManager', a.account_manager || '--');

    document.getElementById('drwReasonTags').innerHTML = (a.reason_tags || [])
      .map((t) => `<span class="px-3 py-1 rounded-full bg-white border border-black/[0.06] text-[11px] text-[#007AFF] font-semibold"># ${esc(t)}</span>`).join('');

    setText('drwGaugeTitle', a.risk_type === 'postpaid_overage' ? `共享池水位（红线 ${state.rules.postpaid_threshold_pct}%）` : '综合风险评分');
    const cards = detail.sample_cards || [];
    document.getElementById('drwSampleCardsBody').innerHTML = cards.length
      ? cards.map((c) => `
          <tr class="${c.is_anomaly ? 'bg-red-50/70' : ''}">
            <td class="py-2 px-3 text-[#1D1D1F] font-medium">${esc(c.iccid_masked)}</td>
            <td class="py-2 px-2 text-[#6E6E73]">${esc(c.plan_name || '--')}</td>
            <td class="py-2 px-2 text-right ${c.is_anomaly ? 'text-[#D70015] font-bold' : 'text-[#007AFF]'}">${fmtTrafficMb(c.used_mb)}</td>
            <td class="py-2 px-2 text-[#424245]">${esc(a.risk_type === 'grace_expire' ? c.grace_expire_date || '--' : c.expire_date || '--')}</td>
            <td class="py-2 px-3 text-right">${c.is_anomaly ? `<span class="px-2 py-0.5 rounded-full bg-red-100 text-[#D70015] font-semibold">异常 ${Number(c.anomaly_ratio).toFixed(1)}x</span>` : c.card_status === 'inactive' ? '<span class="text-[#007AFF]">待激活</span>' : '<span class="text-[#86868B]">正常</span>'}</td>
          </tr>`).join('')
      : '<tr><td colspan="5" class="py-5 text-center text-[#86868B]">暂无明细</td></tr>';

    RiskCharts.ready().then(() => setTimeout(() => {
      if (ticket !== drawerSeq) return;
      RiskCharts?.renderDrawerGaugeChart('chartDrawerGauge', a, Number(state.rules.postpaid_threshold_pct || 95));
      RiskCharts?.renderDrawerTrendChart('chartDrawerTrend', detail.monthly_trend || []);
    }, 100)).catch(() => { if (ticket === drawerSeq) toast('图表暂不可用，可重新打开详情重试'); });

    if (detail.ai_advice) {
      renderAiAdvice(detail.ai_advice.advice || detail.ai_advice, detail.ai_advice.mode || 'cached', false);
    } else {
      setText('drwAiModeBadge', '待生成');
      document.getElementById('drwAiContent').innerHTML = '<div class="py-4 text-center text-[#86868B]">点「查看建议」了解费用和沟通要点。</div>';
      if (autoAi) await generateAiAdvice(false);
    }
    refreshIcons();
  }

  function closeDrawer() {
    ++drawerSeq;
    state.activeAlertId = state.activeDetail = null;
    document.getElementById('drawerBackdrop')?.classList.add('hidden');
    document.getElementById('detailDrawer')?.classList.add('translate-x-full');
  }

  async function generateAiAdvice(forceRefresh = true) {
    if (!state.activeAlertId) return;
    const ticket = drawerSeq;
    const btn = document.getElementById('drwGenAiBtn');
    const box = document.getElementById('drwAiContent');
    if (btn) { btn.disabled = true; btn.textContent = '读取中…'; }
    if (box) box.innerHTML = '<div class="py-5 text-center text-[#007AFF] font-medium">正在整理这条预警的跟进建议…</div>';
    try {
      const res = await api(`/api/alerts/${encodeURIComponent(state.activeAlertId)}/ai-advice`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force_refresh: forceRefresh })
      });
      if (ticket !== drawerSeq) return;
      if (state.activeDetail) state.activeDetail.ai_advice = res;
      renderAiAdvice(res.advice || res, res.mode || 'offline_fallback', true);
    } catch (e) {
      if (ticket !== drawerSeq) return;
      if (box) box.textContent = '方案暂不可用，请点击生成按钮重试。';
      toast(`生成失败：${e.message}`, 'error');
    } finally {
      if (ticket === drawerSeq && btn) { btn.disabled = false; btn.textContent = '查看建议'; }
    }
  }

  function renderAiAdvice(advice, mode, animate = false) {
    const badge = document.getElementById('drwAiModeBadge');
    const isOnline = String(mode).includes('online');
    if (badge) {
      badge.textContent = isOnline ? '模型辅助' : '本地建议';
      badge.title = isOnline ? '已按脱敏指标选择建议' : '依据本地规则整理';
      badge.className = `text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full ${isOnline ? 'bg-emerald-50 text-emerald-700' : 'bg-blue-50 text-[#007AFF]'}`;
    }
    state.activeAiTab = 'diagnosis';
    const box = document.getElementById('drwAiContent');
    const renderBody = () => {
      const t = state.activeAiTab;
      if (t === 'diagnosis') {
        const steps = (advice.action_steps || []).map((s, i) => `<li class="flex gap-2"><span class="font-mono text-[#007AFF] font-bold">0${i + 1}.</span><span>${esc(s)}</span></li>`).join('');
        return `
          <div class="space-y-2.5 mt-3">
            <div class="p-3.5 rounded-2xl bg-[#f5f5f7]"><div class="text-[11px] font-bold text-[#D70015] mb-1">根因诊断</div><p id="aiTypeTarget" class="text-[#1D1D1F] leading-relaxed">${animate ? '' : esc(advice.root_cause)}</p></div>
            <div class="p-3.5 rounded-2xl bg-emerald-50/80"><div class="text-[11px] font-bold text-emerald-700 mb-1">保收与调档测算</div><p class="text-emerald-950 leading-relaxed">${esc(advice.financial_tip)}</p></div>
            <div class="p-3.5 rounded-2xl bg-[#f5f5f7]"><div class="text-[11px] font-bold text-[#007AFF] mb-1.5">执行动作与协同</div><ul class="space-y-1 text-[#1D1D1F]">${steps}</ul></div>
          </div>`;
      }
      const map = {
        manager: ['客户经理内部督办', 'manager_brief'],
        customer: ['最终客户提醒短信', 'customer_sms'],
        call: ['30 秒电话提纲', 'call_script']
      };
      const [label, key] = map[t];
      return `
        <div class="p-4 rounded-2xl bg-[#f5f5f7] mt-3 space-y-2">
          <div class="flex items-center justify-between"><span class="font-bold text-[#1D1D1F]">${label}</span><button onclick="App.copyAdviceField('${key}')" class="px-2.5 py-1 rounded-full bg-white border border-black/10 text-[#007AFF] text-[11px] font-semibold">复制</button></div>
          <p class="text-[#1D1D1F] leading-relaxed whitespace-pre-line">${esc(advice[key] || '--')}</p>
        </div>`;
    };
    box.innerHTML = `
      <div class="ai-tabs-segmented" id="aiTabsBar">
        <button class="ai-tab-btn active" data-tab="diagnosis">诊断与测算</button>
        <button class="ai-tab-btn" data-tab="manager">经理督办</button>
        <button class="ai-tab-btn" data-tab="customer">客户短信</button>
        <button class="ai-tab-btn" data-tab="call">外呼脚本</button>
      </div>
      <div id="aiTabContent">${renderBody()}</div>
    `;
    if (animate && advice.root_cause) {
      let i = 0;
      const el = document.getElementById('aiTypeTarget');
      const full = String(advice.root_cause);
      const tm = setInterval(() => { i += 3; if (el) el.textContent = full.slice(0, i); if (i >= full.length) { if (el) el.textContent = full; clearInterval(tm); } }, 14);
    }
    box.querySelectorAll('.ai-tab-btn').forEach((b) => b.addEventListener('click', () => {
      state.activeAiTab = b.dataset.tab;
      box.querySelectorAll('.ai-tab-btn').forEach((x) => x.classList.toggle('active', x === b));
      animate = false;
      document.getElementById('aiTabContent').innerHTML = renderBody();
    }));
  }

  function copyAdviceField(field) {
    const adv = state.activeDetail?.ai_advice?.advice || state.activeDetail?.ai_advice || {};
    const text = adv[field] || '';
    if (!text) return toast('暂无可复制的话术', 'warn');
    const fallback = () => {
      const field = document.createElement('textarea');
      field.value = text;
      document.getElementById('aiTabContent').appendChild(field);
      field.select();
      try {
        if (!document.execCommand('copy')) throw new Error();
        toast('话术已复制', 'success');
      } catch { toast('请选中话术手动复制', 'warn'); }
      finally { field.remove(); }
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => toast('话术已复制', 'success'), fallback);
    } else fallback();
  }

  // ==================== Resolve, Notify, Simulate, Ingest, Dual-Table, Webhook ====================
  async function quickResolve(alertId) {
    try {
      const res = await api(`/api/alerts/${encodeURIComponent(alertId)}/status`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'resolved', note: '已确认调档/续费并自动消警', operator: state.selectedManager || '值班主管' })
      });
      toast(`已完成处理并自动消警${res.cancelled_reminders ? `（取消 ${res.cancelled_reminders} 条二次提醒）` : ''}`, 'success');
      await refreshCurrent();
    } catch (err) { toast('消警未确认，请刷新核对。' + err.message, 'error'); }
  }

  async function sendNotifications(ids, channel = 'sms', role = 'both', custom = '') {
    if (!ids.length) return toast('当前没有待提醒记录', 'warn');
    try {
      const res = await api('/api/notifications/send', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alert_ids: ids, channel, recipient_role: role, custom_content: custom })
      });
      const whNote = res.webhook?.dispatched ? ' · 已推送群机器人' :
        res.sent_count && res.webhook?.reason !== 'not_configured' ? ' · 群推送失败，请检查配置' : '';
      toast(`模拟提醒 ${res.sent_count} 条（防重拦截 ${res.dedup_skipped} 条）${whNote}`, res.sent_count > 0 ? 'success' : 'warn');
      await refreshCurrent();
    } catch (err) { toast('提醒未确认，请核对流水。' + err.message, 'error'); }
  }

  function batchNotifyActive() {
    const ids = state.ws.items.filter((a) => a.status !== 'resolved' && a.severity !== 'medium').slice(0, 10).map((a) => a.alert_id);
    sendNotifications(ids, 'sms', 'both', '');
  }

  async function runSimulate(cardCount = 500000) {
    window.dispatchEvent(new Event('stopTour'));
    const overlay = document.getElementById('scanOverlay');
    const bar = document.getElementById('scanProgressBar');
    setText('scanCounter', '正在生成模拟卡并核算风险');
    setText('scanElapsed', '0.00 s');
    setText('scanTargetBadge', `${fmtInt(cardCount)} 卡`);
    const ids = ['scanStep1', 'scanStep2', 'scanStep3', 'scanStep4'];
    ids.forEach((id, idx) => { const e = document.getElementById(id); if (e) e.querySelector('.scan-status').textContent = idx === 0 ? '执行中' : '等待'; });
    if (bar) bar.style.width = '15%';
    overlay?.classList.remove('hidden');

    const t0 = performance.now();
    let p = 15;
    const tm = setInterval(() => {
      p = Math.min(92, p + 10);
      if (bar) bar.style.width = `${p}%`;
      setText('scanElapsed', `${((performance.now() - t0) / 1000).toFixed(2)} s`);
      const step = Math.min(3, Math.floor(p / 24));
      ids.forEach((id, idx) => { const e = document.getElementById(id); if (e && idx < step) e.querySelector('.scan-status').textContent = '✓'; });
    }, 100);

    try {
      const res = await api('/api/ingest/simulate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ card_count: cardCount, ref_date: state.refDate, seed: Math.floor(Math.random() * 999) + 1 })
      });
      clearInterval(tm);
      if (bar) bar.style.width = '100%';
      ids.forEach((id) => { const e = document.getElementById(id); if (e) e.querySelector('.scan-status').textContent = '✓'; });
      setText('scanCounter', `完成 ${fmtInt(res.card_count)} 张扫描`);
      setText('scanElapsed', `${(res.total_ms / 1000).toFixed(2)} s (${res.calc_ms} ms)`);
      await sleep(380);
      overlay?.classList.add('hidden');
      setText('lastBenchmarkBox', `✓ 最近压测：${fmtInt(res.card_count)} 张卡 ｜ 风险计算 ${res.calc_ms} ms ｜ 总计 ${res.total_ms} ms ｜ 命中 ${res.alerts_created} 预警`);
      toast(`完成 ${fmtInt(res.card_count)} 张卡扫描，总计 ${res.total_ms} ms，核心聚合 ${res.calc_ms} ms`, 'success');
      await Promise.all([refreshCurrent(), loadIngestJobs(), loadAuditLogs()]);
    } catch (e) {
      clearInterval(tm);
      overlay?.classList.add('hidden');
      toast(`压测失败：${e.message}`, 'error');
    }
  }

  let rulesQueue = Promise.resolve();
  function saveRules(patch) {
    rulesQueue = rulesQueue.then(() => applyRules(patch));
    return rulesQueue;
  }

  async function applyRules(patch) {
    try {
      const res = await api('/api/rules', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });
      if ('prepaid_first_days' in patch || 'prepaid_second_days' in patch) state.ws.stage_tag = '';
      state.rules = { ...state.rules, ...(res.rules || patch) };
      syncRulesUI();
      toast(`已保存规则，重新计算用时 ${res.recalc_ms} ms`, 'success');
      await refreshCurrent();
    } catch (e) {
      toast(`规则校验失败：${e.message}`, 'error');
      syncRulesUI();
      if (state.nav === 'workspace') renderWsContextStrip();
    }
  }

  async function handleFileSelected(file) {
    if (!file) return;
    const ticket = ++previewSeq;
    const confirm = document.getElementById('confirmUploadBtn');
    confirm.disabled = true;
    state.pendingUploadFile = null;
    state.pendingMapping = {};
    document.getElementById('mappingFieldsGrid').textContent = '识别表头中…';
    document.getElementById('mappingPreviewArea')?.classList.remove('hidden');
    document.getElementById('uploadQualityReport')?.classList.add('hidden');
    setText('uploadFileName', `${file.name} (${(file.size / 1024).toFixed(1)} KB)`);
    const fd = new FormData();
    fd.append('file', file);
    try {
      const prev = await api('/api/ingest/preview-columns', { method: 'POST', body: fd });
      if (ticket !== previewSeq) return;
      confirm.disabled = false;
      state.pendingUploadFile = file;
      const cols = prev.columns || [];
      const sug = prev.suggested_mapping || {};
      state.pendingMapping = { ...sug };
      const fields = [
        ['iccid', 'ICCID*'], ['customer_id', '客户编码/设备账户'], ['account_id', '运营商账户ID*'],
        ['account_manager', '客户经理'], ['plan_name', '资费计划'], ['used_mb', '周期累计用量(MB)'],
        ['pool_total_mb', '共享池总量'], ['card_status', 'SIM卡状态'], ['issue_date', '发货/开卡日'], ['expire_date', '套餐到期日'],
        ['renewal_mode', '续约模式'], ['grace_expire_date', '宽限期到期日'], ['billing_mode', '计费模式']
      ];
      const grid = document.getElementById('mappingFieldsGrid');
      grid.innerHTML = fields.map(([k, l]) => {
        const cur = sug[k] || '';
        const opts = ['<option value="">自动推导</option>'].concat(cols.map((c) => `<option value="${esc(c)}" ${c === cur ? 'selected' : ''}>${esc(c)}</option>`)).join('');
        return `<div class="flex items-center justify-between gap-2 bg-white px-2.5 py-1.5 rounded-xl border border-black/[0.06]"><span class="text-[#424245] truncate">${l}</span><select data-mk="${k}" class="bg-[#f5f5f7] rounded-lg px-2 py-0.5 text-[11px] text-[#007AFF] font-semibold max-w-[130px]">${opts}</select></div>`;
      }).join('');
      grid.querySelectorAll('select[data-mk]').forEach((s) => s.addEventListener('change', () => {
        if (s.value) state.pendingMapping[s.dataset.mk] = s.value; else delete state.pendingMapping[s.dataset.mk];
      }));
    } catch (e) {
      if (ticket !== previewSeq) return;
      setText('mappingFieldsGrid', '无法识别文件，请检查格式后重新选择。');
      toast(`解析表头失败：${e.message}`, 'error');
    }
  }

  async function confirmFileUpload() {
    const confirm = document.getElementById('confirmUploadBtn');
    if (!state.pendingUploadFile || confirm.disabled) return;
    confirm.disabled = true;
    const input = document.getElementById('fileUploadInput');
    input.disabled = true;
    const fd = new FormData();
    fd.append('file', state.pendingUploadFile);
    fd.append('mapping_json', JSON.stringify(state.pendingMapping));
    try {
      const res = await api('/api/ingest/upload', { method: 'POST', body: fd });
      const q = res.quality || res;
      const box = document.getElementById('uploadQualityReport');
      box.classList.remove('hidden');
      box.innerHTML = `
        <div>✓ 成功入库 <b>${fmtInt(res.card_count)}</b> 张卡 ｜ 脱敏 <b>${fmtInt(res.masked_fields_count)}</b> 字段 ｜ <b>${res.total_ms} ms</b> ｜ ${esc(q.detected_format || '')}</div>
        ${(q.inferred_plans || []).length ? `<div class="mt-1 font-mono text-[11px]">🧩 ${esc(q.inferred_plans.join('；'))}</div>` : ''}
        <div>规范卡号 ${fmtInt(q.repaired_iccid_count)} 条 · 异常日期 ${fmtInt(q.invalid_date_count)} 处 · 无效 ${fmtInt(q.invalid_rows)} 行 · 重复 ${fmtInt(q.duplicate_rows)} 行</div>
        ${q.auto_filled?.length ? `<div class="quality-note">自动补全 · ${esc(q.auto_filled.join('；'))}</div>` : ''}
        ${q.sci_notation_iccid_count ? `<div class="mt-1 text-amber-800">⚠ 科学计数法 ICCID（原表丢失尾数不可恢复）：<b>${q.sci_notation_iccid_count}</b> 条</div>` : ''}
        ${q.zero_usage_active_cards != null ? `<div class="mt-1 text-[#007AFF]">📊 已知用量活跃卡 ${fmtInt(q.usage_known_active_cards)} 张，0 流量：<b>${fmtInt(q.zero_usage_active_cards)}</b> 张（${q.silent_ratio_pct}%）</div>` : ''}
      `;
      toast('联通卡表脱敏入库成功！', 'success');
      await Promise.all([refreshCurrent(), loadIngestJobs(), loadAuditLogs()]);
    } catch (e) {
      toast(`导入失败：${e.message}`, 'error');
    } finally {
      confirm.disabled = false;
      input.disabled = false;
    }
  }

  async function handleContactsUpload(file) {
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await api('/api/ingest/upload-contacts', { method: 'POST', body: fd });
      const box = document.getElementById('contactsMergeReport');
      box.classList.remove('hidden');
      box.innerHTML = `✓ 双表融合完成：精准关联 <b>${res.matched_accounts}</b> 个账户 / <b>${fmtInt(res.matched_cards)}</b> 张 SIM 卡的客户经理归属（脱敏 ${res.masked_fields_count} 项，重算 ${res.recalc_ms} ms），已更新 H5 归属，派单请前往续约总览。`;
      toast(`双表关联成功：更新 ${res.matched_accounts} 个账户归属`, 'success');
      await Promise.all([refreshCurrent(), loadAuditLogs()]);
    } catch (e) {
      toast(`归属表关联失败：${e.message}`, 'error');
    }
  }

  async function triggerAutoDemo(scenario) {
    const job = await api('/api/ingest/trigger-auto-demo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenario })
    });
    toast(job.status === 'captcha_blocked' ? '⚠ 检测到登录鉴权拦截：已安全挂起并通知人工上传接管' : '✓ 25日定时采集演示完成', job.status === 'captcha_blocked' ? 'warn' : 'success');
    await Promise.all([loadIngestJobs(), loadAuditLogs()]);
  }

  async function loadIngestJobs() {
    const res = await api('/api/ingest/jobs');
    const el = document.getElementById('ingestJobsList');
    if (!el) return;
    el.innerHTML = (res.items || []).slice(0, 6).map((j) => {
      const warn = j.status === 'captcha_blocked' || j.status === 'failed';
      return `<div class="p-2.5 rounded-xl text-[11px] font-mono ${warn ? 'bg-red-50 text-[#D70015]' : 'bg-[#f5f5f7] text-[#424245]'} flex justify-between gap-2"><span class="truncate">[${esc(j.status)}] ${esc(j.message)}</span><span class="shrink-0 text-[#86868B]">${fmtInt(j.card_count)}卡</span></div>`;
    }).join('');
  }

  async function loadWebhook() {
    try {
      const w = await api('/api/webhook');
      const en = document.getElementById('whEnabled');
      if (en) en.checked = Boolean(w.enabled);
      setText('whStatusText', w.configured ? `已配置 (${w.provider}) ${w.url_masked}` : '未配置');
      const h5 = document.getElementById('whH5Base');
      if (h5) h5.value = !w.configured && w.h5_base_url === 'http://127.0.0.1:8000'
        ? location.origin : w.h5_base_url || location.origin;
      const pr = document.getElementById('whProvider');
      if (pr && w.provider) pr.value = w.provider;
    } catch (_) {}
  }

  async function loadAuditLogs() {
    const res = await api('/api/audit/logs?limit=25');
    const el = document.getElementById('auditLogsList');
    if (!el) return;
    el.innerHTML = (res.items || []).map((l) => `
      <div class="p-2 rounded-xl bg-[#f5f5f7] flex justify-between gap-2">
        <span class="truncate"><b class="text-[#007AFF]">[${esc(l.action)}]</b> ${esc(l.detail)}${l.pii_masked_count ? ` (脱敏${fmtInt(l.pii_masked_count)})` : ''}</span>
        <span class="text-[#86868B] shrink-0">${esc((l.created_at || '').slice(11, 19))}</span>
      </div>`).join('');
  }

  // ==================== Spotlight (Tongtong Assistant) ====================
  let assistant,assistantRequest;
  function context(){
    const manager=state.selectedManager,alert=state.activeDetail?.alert;
    if(alert&&state.activeAlertId)return {manager,name:alert.customer_name,alert_id:state.activeAlertId};
    return {manager,...(['overview','portrait'].includes(state.nav)?window.activeCustomer?.(manager):{})};
  }
  function prepareAssistant(){
    if(!assistantRequest)assistantRequest=import('/assets/assistant.js?v=talk6').then(m=>{
      assistant=m.mount({api,esc,drawer:openDrawer,close:()=>{closeSpotlight();if(state.activeAlertId)closeDrawer();},getContext:context});
      return assistant;
    }).catch(e=>{assistantRequest=null;throw e;});
    return assistantRequest;
  }
  async function openSpotlight(pin=false){
    if(document.querySelector('dialog[open]'))return;
    const ticket=++querySeq;
    const mask=document.getElementById('spotlightMask');
    mask.classList.remove('hidden');
    try{
      const panel=await prepareAssistant();
      if(ticket===querySeq){
        document.getElementById('tcWait').hidden=true;
        document.getElementById('tcPanel').hidden=false;
        panel.show(pin===true);
      }
    }catch{
      if(ticket===querySeq)document.getElementById('tcWait').textContent='暂时无法打开，点击重试';
    }
  }
  function closeSpotlight(){
    ++querySeq;assistant?.cancel();document.getElementById('spotlightMask').classList.add('hidden');
  }
  document.getElementById('tcWait').onclick=e=>{e.stopPropagation();openSpotlight();};
  document.getElementById('tongtongFab').addEventListener('pointerenter',()=>prepareAssistant().catch(()=>{}),{once:true});

  // ==================== Standalone H5 QR Modal & On-Demand 5G Tunnel ====================
  let lastSyncedResolved = null;

  let networkSeq = 0;
  let tunnelBusy = false;
  function isUUMit(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && u.hostname.endsWith('.uua2a.ai');
    } catch { return false; }
  }
  async function loadQrOrigins() {
    const config = await api('/assets/qr-origins.json',{cache:'no-store'}).catch(()=>({}));
    const valid = value => typeof value==='string' && /^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(value);
    if (!valid(config.cloud)) return;
    const setLink = (id,path) => {
      const link=document.getElementById(id);
      link.href=config.cloud+path;
      if (id!=='cloudDesk') link.textContent=link.href;
      return '/api/qrcode.svg?url='+encodeURIComponent(link.href);
    };
    document.getElementById('cloudQrImg').src=setLink('cloudMobile','/m');
    setLink('cloudDesk','/desk');
    document.getElementById('qrCloudTab').classList.remove('hidden');
    if (!valid(config.live)) return;
    const qr=setLink('autoMobile','/go');
    document.getElementById('autoQrImg').src=qr;
    document.getElementById('downloadAutoQr').href=qr;
    document.getElementById('qrAutoTab').dataset.liveUrl=config.live+'/m';
  }
  function renderNetworkQrInfo(info) {
    const uum = isUUMit(info.qr_url);
    const autoTab = document.getElementById('qrAutoTab');
    const autoReady = info.qr_url === autoTab.dataset.liveUrl;
    autoTab.classList.toggle('hidden', !autoReady);
    if (!autoReady && autoTab.getAttribute('aria-pressed') === 'true') showQrMode('Cloud');
    setText('qrLocalTab', uum ? 'UUMit 联动码' : '本机联动码');
    document.getElementById('openNetworkH5').href = uum ? info.qr_url : '/m';
    document.getElementById('qrCenterMark').classList.toggle('hidden', uum);
    const changed = state.qrUrl !== info.qr_url;
    const disconnected = state.tunnelRunning && !info.tunnel_running;
    state.qrUrl = info.qr_url;
    state.tunnelRunning = Boolean(info.tunnel_running);
    const qrSrc = `/api/qrcode.svg?url=${encodeURIComponent(info.qr_url)}&t=${Date.now()}`;
    const fullImg = document.getElementById('qrFullscreenImg');
    if (fullImg && changed) fullImg.src = qrSrc;
    if (fullImg) fullImg.style.visibility = 'visible';
    if (changed) window.dispatchEvent(new CustomEvent('networkQrChanged', {detail: info}));
    setText('qrFullscreenUrl', info.qr_url);
    document.getElementById('hdrTunnelDot')?.classList.toggle('hidden', !state.tunnelRunning);
    const badge = document.getElementById('qrModeBadge');
    if (badge) {
      badge.textContent = uum ? 'UUMit · 免登录 · 流量可扫'
          : info.mode === 'public' ? (info.tunnel_running ? '公网临时地址 · 手机可用流量扫码' : '自定义公网地址') : `仅局域网 ${info.lan_ip}（公网已关）`;
      badge.className = `px-3 py-1 rounded-full text-[11px] font-semibold ${
        info.mode === 'public' ? 'bg-blue-50 text-[#007AFF]' : 'bg-black/[0.05] text-[#6E6E73]'
      }`;
    }
    const btn = document.getElementById('toggleTunnelBtn');
    if (btn) {
      btn.disabled = false;
      btn.style.display = uum ? 'none' : '';
      if (state.tunnelRunning) {
        btn.className = 'px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white transition shadow-xs';
        btn.innerHTML = '<span class="w-2 h-2 rounded-full bg-white animate-pulse"></span><span>公网已开启 · 点此关闭</span>';
      } else {
        btn.className = 'btn-blue px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5';
        btn.innerHTML = '<i data-lucide="radio" class="w-3.5 h-3.5"></i><span>开启 5G 公网扫码</span>';
      }
      refreshIcons();
    }
    setText(
      'tunnelHintText',
      uum ? '手机回执和消警同步至本机经营台。请保持 UUMit 与 H5 服务运行。'
        : state.tunnelRunning
        ? '现在可以用手机流量扫码。手机提交的回执会同步到本机，演示结束后请关闭通道。'
        : '用手机流量扫码前，先开启 5G 公网扫码。结束后可在这里关闭。'
    );
    const inp = document.getElementById('publicUrlInput');
    if (inp && changed && !inp.closest('details')?.open) inp.value = info.public_base_url || '';
    if (disconnected && !tunnelBusy && info.mode === 'lan') {
      setText('tunnelHintText', '公网连接已断开，旧码已失效。请重新开启 5G 公网扫码后再扫新码。');
      toast('公网连接已断开，请重新开启后扫码', 'warn');
    }
  }

  async function loadNetworkQr(poll = false) {
    if (tunnelBusy) return;
    const ticket = ++networkSeq;
    try {
      const info = await api('/api/network-info', {cache:'no-store'});
      if (ticket !== networkSeq) return;
      if (!poll || info.qr_url !== state.qrUrl || info.tunnel_running !== state.tunnelRunning) {
        renderNetworkQrInfo(info);
      }
    } catch {
      if (ticket !== networkSeq) return;
      state.qrUrl = '';
      document.getElementById('qrFullscreenImg').style.visibility = 'hidden';
      setText('qrModeBadge', '连接状态未知，正在重试');
      setText('qrFullscreenUrl', '暂时无法获取地址');
      document.getElementById('hdrTunnelDot')?.classList.add('hidden');
      document.getElementById('toggleTunnelBtn').disabled = true;
      window.dispatchEvent(new CustomEvent('networkQrChanged',{detail:null}));
    }
  }

  async function togglePublicTunnel() {
    if (tunnelBusy) return;
    tunnelBusy = true;
    ++networkSeq;
    const btn = document.getElementById('toggleTunnelBtn');
    const stopping = Boolean(state.tunnelRunning);
    btn.disabled = true;
    try {
      // A manual start may retry a timed-out handshake. Never reopen a stopped tunnel on a timer.
      for (let attempt = 1; attempt <= 3; attempt++) {
        btn.textContent = stopping ? '正在关闭公网通道…' : `正在连接公网 ${attempt}/3…`;
        try {
          const info = await api(stopping ? '/api/tunnel/stop' : '/api/tunnel/start', {method: 'POST'});
          renderNetworkQrInfo(info);
          toast(stopping ? '已关闭临时通道' : '5G 公网通道已开启，请扫新码', 'success');
          return;
        } catch (err) {
          if (stopping || attempt === 3 || !err.message.includes('超时')) throw err;
          await sleep(900);
          if (document.getElementById('qrFullscreenModal').classList.contains('hidden')) throw err;
        }
      }
    } catch (err) {
      tunnelBusy = false;
      await loadNetworkQr();
      setText('tunnelHintText', '通道切换失败。' + err.message);
      toast('通道切换失败。' + err.message, 'error');
    } finally {
      tunnelBusy = false;
    }
  }

  function checkQrWhileVisible() {
    if (document.hidden || tunnelBusy) return;
    if ((!document.getElementById('qrFullscreenModal').classList.contains('hidden') &&
        !document.getElementById('qrLocalPanel').classList.contains('hidden')) ||
        document.querySelector('#dcModal[open] #dcQr') || state.tunnelRunning) loadNetworkQr(true);
  }


  function showQrMode(mode) {
    for (const name of ['Auto', 'Cloud', 'Local']) {
      const active = name === mode;
      document.getElementById('qr'+name+'Tab').setAttribute('aria-pressed', String(active));
      document.getElementById('qr'+name+'Panel').classList.toggle('hidden', !active);
    }
    if (mode === 'Local') loadNetworkQr();
  }
  function openQrFullscreen() {
    const match = state.qrUrl && state.qrUrl === document.getElementById('qrAutoTab').dataset.liveUrl;
    const hasCloud = !document.getElementById('qrCloudTab').classList.contains('hidden');
    showQrMode(match ? 'Auto' : !hasCloud || isUUMit(state.qrUrl) ? 'Local' : 'Cloud');
    document.getElementById('qrFullscreenModal')?.classList.remove('hidden');
  }
  function closeQrFullscreen() {
    document.getElementById('qrFullscreenModal')?.classList.add('hidden');
    if (location.hash === '#h5') history.replaceState(null, '', location.pathname + location.search);
  }
  function copyQrUrl(url = state.qrUrl) {
    if (!url) return;
    const field = document.createElement('textarea');
    field.value = url;
    document.body.append(field);
    field.select();
    try {
      if (!document.execCommand('copy')) throw new Error();
      toast('独立 H5 扫码链接已复制', 'success');
    } catch { toast('请选中二维码下面的网址复制', 'warn'); }
    finally { field.remove(); }
  }

  // ==================== Global Draggable Tongtong Mascot ====================
  function initDraggableTongtong() {
    const fab = document.getElementById('tongtongFab');
    if (!fab) return;

    // Restore saved position safely within viewport
    try {
      const saved = JSON.parse(localStorage.getItem('tongtong_pos') || 'null');
      if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') {
        const x = Math.max(12, Math.min(window.innerWidth - 92, saved.left));
        const y = Math.max(72, Math.min(window.innerHeight - 108, saved.top));
        fab.style.left = `${x}px`;
        fab.style.top = `${y}px`;
        fab.style.right = 'auto';
        fab.style.bottom = 'auto';
      }
    } catch (_) {}

    let pointerId = null;
    let startX = 0, startY = 0;
    let origLeft = 0, origTop = 0;
    let moved = false;

    fab.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSpotlight(); }
    });
    fab.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      pointerId = e.pointerId;
      fab.setPointerCapture(pointerId);
      const rect = fab.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      moved = false;
      fab.style.left = `${origLeft}px`;
      fab.style.top = `${origTop}px`;
      fab.style.right = 'auto';
      fab.style.bottom = 'auto';
      fab.classList.add('is-dragging');
    });

    fab.addEventListener('pointermove', (e) => {
      if (pointerId !== e.pointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.hypot(dx, dy) > 5) moved = true;
      const maxX = window.innerWidth - fab.offsetWidth - 10;
      const maxY = window.innerHeight - fab.offsetHeight - 10;
      const nextX = Math.max(10, Math.min(maxX, origLeft + dx));
      const nextY = Math.max(10, Math.min(maxY, origTop + dy));
      fab.style.left = `${nextX}px`;
      fab.style.top = `${nextY}px`;
    });

    const endDrag = (e) => {
      if (pointerId !== e.pointerId) return;
      try { fab.releasePointerCapture(pointerId); } catch (_) {}
      pointerId = null;
      fab.classList.remove('is-dragging');
      const rect = fab.getBoundingClientRect();
      try { localStorage.setItem('tongtong_pos', JSON.stringify({ left: rect.left, top: rect.top })); } catch (_) {}
      if (!moved) openSpotlight();
    };
    fab.addEventListener('pointerup', endDrag);
    fab.addEventListener('pointercancel', endDrag);

    // Keep inside viewport on window resize
    window.addEventListener('resize', () => {
      if (fab.style.left) {
        const rect = fab.getBoundingClientRect();
        const x = Math.max(10, Math.min(window.innerWidth - fab.offsetWidth - 10, rect.left));
        const y = Math.max(10, Math.min(window.innerHeight - fab.offsetHeight - 10, rect.top));
        fab.style.left = `${x}px`;
        fab.style.top = `${y}px`;
      }
    });
  }

  // ==================== Navigation ====================
  function switchNav(nav) {
    document.querySelector('.desk-settings')?.setAttribute('aria-pressed', String(nav==='settings'));
    const samePortfolio = ['overview', 'portrait'].includes(state.nav) && ['overview', 'portrait'].includes(nav) && state.nav !== nav;
    if (state.nav !== nav) {
      window.scrollTo(0, 0);
    }
    state.nav = nav;
    const section = nav === 'portrait' ? 'overview' : nav;
    document.getElementById('view-overview').classList.toggle('portrait-mode', nav === 'portrait');
    document.querySelectorAll('.view-section').forEach((s) => s.classList.toggle('hidden', s.id !== `view-${section}`));
    document.querySelectorAll('[data-nav]').forEach((b) => b.classList.toggle('active', b.dataset.nav === nav));
    window.dispatchEvent(new CustomEvent('pcView', {detail: nav}));
    if (section === 'overview') {
      window.scrollTo(0,0);
      if (!samePortfolio || !state.overview) {
        loadOverview();
      }
      setTimeout(() => RiskCharts?.resizeAll(), 80);
    } else if (nav === 'workspace') {
      loadWorkspace();
    } else if (nav === 'settings') {
      loadRules(); loadIngestJobs(); loadWebhook(); loadAuditLogs();
    }
  }

  async function refreshCurrent(remote = false) {
    const jobs = [loadOverview({remote}), syncOpenDrawer()];
    if (state.nav === 'workspace') jobs.push(loadWorkspace());
    if (state.nav !== 'workspace' || state.wsTab !== 'notifications') jobs.push(loadNotificationsCount());
    await Promise.all(jobs);
  }

  async function syncOpenDrawer() {
    if (!state.activeAlertId) return;
    const ticket = drawerSeq;
    try {
      const detail = await api('/api/alerts/' + encodeURIComponent(state.activeAlertId));
      if (ticket !== drawerSeq || !state.activeDetail) return;
      state.activeDetail.alert = detail.alert;
      renderDrawerStatus(detail.alert);
    } catch (err) {
      if (ticket === drawerSeq) {
        closeDrawer();
        toast('请重新打开预警核对最新状态。' + err.message, 'warn');
      }
    }
  }

  function exportCsv(type = 'all') {
    window.location.href = '/api/export/alerts?' + new URLSearchParams({risk_type: type, manager: state.selectedManager});
  }

  // ==================== Bindings ====================
  function bindEvents() {
    document.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => switchNav(b.dataset.nav)));
    document.querySelectorAll('[data-ws]').forEach((b) => b.addEventListener('click', () => { state.wsTab = b.dataset.ws; state.ws.page = 1; state.ws.stage_tag = ''; loadWorkspace(); }));
    document.querySelectorAll('[data-chart-mode]').forEach((b) => b.addEventListener('click', () => {
      state.chartMode = b.dataset.chartMode;
      document.querySelectorAll('[data-chart-mode]').forEach((x) => x.classList.toggle('active', x === b));
      renderHeroChart();
    }));
    document.querySelectorAll('[data-rank-line]').forEach((b) => b.addEventListener('click', () => {
      state.rankLine = b.dataset.rankLine;
      document.querySelectorAll('[data-rank-line]').forEach((x) => x.classList.toggle('active', x === b));
      renderHeroChart();
    }));

    document.getElementById('publicUrlForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/network-info', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ public_base_url: document.getElementById('publicUrlInput').value.trim() })
        });
        await loadNetworkQr();
        toast('二维码已更新', 'success');
      } catch (err) {
        toast(`更新失败：${err.message}`, 'error');
      }
    });

    document.getElementById('managerSelect')?.addEventListener('change', (e) => { ++workspaceSeq; ++querySeq; state.ws.items = []; state.selectedManager = e.target.value;
      assistant?.clear(); state.ws.page = 1; refreshCurrent(); });
    document.getElementById('quickSimulateBtn')?.addEventListener('click', () => runSimulate());
    document.getElementById('roiRecoverySlider')?.addEventListener('input', updateRoi);

    // Spotlight
    document.getElementById('openSpotlightBtn')?.addEventListener('click', openSpotlight);
    document.getElementById('closeSpotlightBtn')?.addEventListener('click', closeSpotlight);
    document.getElementById('spotlightMask')?.addEventListener('click', closeSpotlight);

    // Workspace search/status
    let sTimer = null;
    document.getElementById('wsSearchInput')?.addEventListener('input', (e) => { clearTimeout(sTimer); sTimer = setTimeout(() => { state.ws.search = e.target.value.trim(); state.ws.page = 1; loadWorkspace(); }, 260); });
    document.getElementById('wsStatusSelect')?.addEventListener('change', (e) => { state.ws.status = e.target.value; state.ws.page = 1; loadWorkspace(); });

    // Drawer
    document.getElementById('closeDrawerBtn')?.addEventListener('click', closeDrawer);
    document.getElementById('drawerBackdrop')?.addEventListener('click', closeDrawer);
    document.getElementById('drwGenAiBtn')?.addEventListener('click', () => generateAiAdvice(true));
    document.getElementById('drwResolveBtn')?.addEventListener('click', () => state.activeAlertId && quickResolve(state.activeAlertId));
    document.getElementById('drwSendNotifBtn')?.addEventListener('click', () => {
      if (!state.activeAlertId) return;
      sendNotifications([state.activeAlertId], document.getElementById('drwChannelSelect').value, document.getElementById('drwRecipientSelect').value, '');
    });

    // Uploads
    document.getElementById('fileUploadInput')?.addEventListener('change', (e) => handleFileSelected(e.target.files?.[0]));
    document.getElementById('confirmUploadBtn')?.addEventListener('click', confirmFileUpload);
    document.getElementById('contactsFileInput')?.addEventListener('change', (e) => handleContactsUpload(e.target.files?.[0]));

    // Rules
    document.getElementById('rulesForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      saveRules({
        billing_day: Number(fd.get('billing_day')), run_day: Number(fd.get('run_day')),
        postpaid_threshold_pct: Number(fd.get('postpaid_threshold_pct')),
        single_card_anomaly_mult: Number(fd.get('single_card_anomaly_mult')),
        single_card_anomaly_share_pct: Number(fd.get('single_card_anomaly_share_pct')),
        overage_price_per_gb: Number(fd.get('overage_price_per_gb')),
        prepaid_first_days: Number(fd.get('prepaid_first_days')),
        prepaid_second_days: Number(fd.get('prepaid_second_days')),
        grace_default_days: Number(fd.get('grace_default_days')),
        grace_advance_months: Number(fd.get('grace_advance_months')),
        recovery_rate_pct: Number(fd.get('recovery_rate_pct')),
        prepaid_skip_auto_renew: Boolean(e.target.elements['prepaid_skip_auto_renew']?.checked)
      });
    });

    // Webhook
    document.getElementById('webhookForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/webhook', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enabled: document.getElementById('whEnabled').checked,
            url: document.getElementById('whUrl').value.trim(),
            provider: document.getElementById('whProvider').value,
            h5_base_url: document.getElementById('whH5Base').value.trim()
          })
        });
        setText('whStatusText', res.configured ? `已配置 (${res.provider}) ${res.url_masked}` : '未配置');
        toast('Webhook 推送配置已保存', 'success');
      } catch (err) { toast(`保存失败：${err.message}`, 'error'); }
    });
    document.getElementById('whTestBtn')?.addEventListener('click', async () => {
      const btn = document.getElementById('whTestBtn');
      btn.disabled = true;
      try {
        const res = await api('/api/webhook/test', { method: 'POST' });
        toast(res.dispatched ? `真实 Webhook 测试推送成功 (${res.provider})！` : `未触发真实发送：${res.reason || '请先启用并填写有效 URL'}`, res.dispatched ? 'success' : 'warn');
      } catch (err) { toast('测试失败。' + err.message, 'error'); }
      finally { btn.disabled = false; }
    });

    // Keyboard shortcuts (Ctrl+K / Cmd+K for Spotlight, ESC to close)
    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSpotlight(); }
      if (e.key === 'Escape' && !e.isComposing && !document.querySelector('dialog[open]')) {
        if (!document.getElementById('spotlightMask').classList.contains('hidden')) closeSpotlight();
        else if (!document.getElementById('qrFullscreenModal').classList.contains('hidden')) closeQrFullscreen();
        else closeDrawer();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    refreshIcons();
    bindEvents();
    document.getElementById('qrAutoTab').onclick = () => showQrMode('Auto');
    document.getElementById('copyAutoQr').onclick = () => copyQrUrl(document.getElementById('autoMobile').href);
    document.getElementById('qrCloudTab').onclick = () => showQrMode('Cloud');
    document.getElementById('qrLocalTab').onclick = () => showQrMode('Local');
    document.getElementById('copyCloudQr').onclick = () => copyQrUrl(document.getElementById('cloudMobile').href);
    initDraggableTongtong();
    startClock();
    const rulesReady = loadRules();
    await Promise.all([loadHealth(), rulesReady, loadOverview(null, rulesReady),
      loadNotificationsCount(), loadQrOrigins().then(()=>loadNetworkQr())]);
    setInterval(checkQrWhileVisible, 5000);
    document.addEventListener('visibilitychange', checkQrWhileVisible);
    window.addEventListener('online', checkQrWhileVisible);
    if (location.hash === '#h5') openQrFullscreen();
  });

  return {
    refreshCurrent, switchNav, openWorkspaceTab, setPrepaidStage, wsPage,
    openDrawer, closeDrawer, openSpotlight, quickResolve, batchNotifyActive,
    runSimulate, triggerAutoDemo, loadAuditLogs, exportCsv, copyAdviceField,
    openQrFullscreen, closeQrFullscreen, copyQrUrl, togglePublicTunnel
  };
})();
