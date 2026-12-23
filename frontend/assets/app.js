/* 中国联通 · 通通助手 — Apple Minimalist PC + H5 Dual-End Engine */
window.App = (() => {
  let overviewSeq = 0, topSeq = 0, workspaceSeq = 0, drawerSeq = 0, querySeq = 0, previewSeq = 0;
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
  const fmtInt = (n) => Number(n || 0).toLocaleString('zh-CN');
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
      setText('hdrLlmStatus', h.llm_configured ? '通通助手在线' : '通通助手离线兜底');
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
    const slider = document.getElementById('roiRecoverySlider');
    if (slider) slider.value = state.rules.recovery_rate_pct || 45;
    updateRoi();
  }

  async function loadOverview() {
    const ticket = ++overviewSeq;
    const q = state.selectedManager ? `?manager=${encodeURIComponent(state.selectedManager)}` : '';
    const data = await api(`/api/dashboard/overview${q}`);
    if (ticket !== overviewSeq) return;
    state.overview = data;
    if (data.ref_date) {
      state.refDate = data.ref_date;
      const [y, m] = data.ref_date.split('-').map(Number);
      const ny = m === 12 ? y + 1 : y, nm = String(m === 12 ? 1 : m + 1).padStart(2, '0');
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
    lastSyncedResolved = Number(k.resolved_alerts || 0);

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
    const rate = Number(document.getElementById('roiRecoverySlider')?.value || state.rules.recovery_rate_pct || 45);
    setText('roiSliderVal', `${rate}%`);
    setText('roiSaved', fmtMoney(exp * rate / 100));
  }

  function renderHeroChart() {
    const data = state.overview;
    if (!data || !window.RiskCharts) return;
    const mode = state.chartMode;
    const titles = {
      ranking: ['高危客户 Top 10 风险排行榜', '一行一个脱敏高危账户，点击任意条形直接打开通通助手一户一策'],
      timeline: ['未来周期双轨到期波峰图', '预付费到期停用 vs SIM 卡激活宽限期（严格独立核算）'],
      donut: ['三线风险敞口结构分布', '按业务专线汇总待处理风险敞口与占比']
    };
    setText('heroChartTitle', titles[mode][0]);
    setText('heroChartSub', titles[mode][1]);
    document.getElementById('rankingFilterBar')?.classList.toggle('hidden', mode !== 'ranking');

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

  async function loadOverviewTop() {
    const ticket = ++topSeq;
    const p = new URLSearchParams({ risk_type: 'all', sort_by: 'priority_score', page: '1', page_size: '5', stage_tag: 'actionable' });
    if (state.selectedManager) p.set('manager', state.selectedManager);
    const res = await api(`/api/alerts?${p.toString()}`);
    if (ticket !== topSeq) return;
    const tbody = document.getElementById('overviewTopTableBody');
    if (!tbody) return;
    const items = res.items || [];
    if (!items.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="py-8 text-center text-[#86868B]">当前暂无待处理高危记录</td></tr>';
      return;
    }
    tbody.innerHTML = items.map((a) => `
      <tr class="data-row" onclick="App.openDrawer('${esc(a.alert_id)}')">
        <td class="py-3.5 px-2">
          <div class="flex items-center gap-2">${riskBadge(a.risk_type)}<span class="font-mono text-[#6E6E73]">${esc(a.stage_tag)}</span></div>
        </td>
        <td class="py-3.5 px-2">
          <div class="font-semibold text-[#1D1D1F]">${esc(a.customer_name)}</div>
          <div class="text-[11px] font-mono text-[#86868B]">${esc(a.account_id)} · ${fmtInt(a.card_count)}张卡</div>
        </td>
        <td class="py-3.5 px-2 text-[#424245]">${esc(a.account_manager)}</td>
        <td class="py-3.5 px-2 text-right font-mono font-bold ${a.severity === 'critical' ? 'text-[#D70015]' : 'text-[#1D1D1F]'}">${esc(a.metric_primary)}${esc(a.metric_unit || '')}</td>
        <td class="py-3.5 px-2 text-right font-mono font-bold text-[#1D1D1F]">${fmtMoney(a.at_risk_revenue)}</td>
        <td class="py-3.5 px-2 text-right" onclick="event.stopPropagation()">
          <button onclick="App.openDrawer('${esc(a.alert_id)}', true)" class="px-3 py-1 rounded-full bg-[#007AFF]/10 hover:bg-[#007AFF] text-[#007AFF] hover:text-white font-semibold transition">通通方案</button>
        </td>
      </tr>
    `).join('');
  }

  // ==================== Unified Risk Workspace ====================
  function openWorkspaceTab(subTab) {
    state.wsTab = subTab;
    state.ws.page = 1;
    state.ws.stage_tag = '';
    switchNav('workspace');
  }

  async function loadWorkspace() {
    const ticket = ++workspaceSeq;
    document.querySelectorAll('[data-ws]').forEach((b) => b.classList.toggle('active', b.dataset.ws === state.wsTab));
    state.ws.items = [];
    const showBatch = ['postpaid', 'prepaid', 'grace'].includes(state.wsTab);
    document.getElementById('wsBatchBtn')?.classList.toggle('hidden', !showBatch);
    document.getElementById('wsStatusSelect')?.classList.toggle('hidden', !showBatch);

    renderWsContextStrip();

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
    if (ticket !== workspaceSeq) return;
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
          <b class="text-[#1D1D1F]">后付费灵活共享 · 25 日集中核算</b> — 每月 26 日 00:00 出账，达到 <b class="text-[#D70015] font-mono">${th}%</b> 触发预警并辅助排查异常高耗单卡
        </div>
        <div class="flex items-center gap-3 min-w-[260px]">
          <span class="text-xs text-[#6E6E73] whitespace-nowrap">实时调阈值</span>
          <input id="liveThresholdSlider" type="range" min="80" max="99" step="1" value="${th}" class="apple-slider flex-1" />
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
      strip.innerHTML = `
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <button class="sub-seg ${state.ws.stage_tag === '' ? 'active' : ''}" onclick="App.setPrepaidStage('')">全部到期停用</button>
          <button class="sub-seg ${state.ws.stage_tag === 'T-3' ? 'active' : ''}" onclick="App.setPrepaidStage('T-3')">T-3 二次临期</button>
          <button class="sub-seg ${state.ws.stage_tag === 'T-15' ? 'active' : ''}" onclick="App.setPrepaidStage('T-15')">T-15 首次提前</button>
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
          <b class="text-[#1D1D1F]">客户 360° 续约健康画像</b> — 按客户聚合名下全部账户、三线风险叠加度与 0 流量沉默卡率，分数越低越需优先上门挽留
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
                <button onclick="App.openDrawer('${esc(a.alert_id)}', true)" class="px-3 py-1 rounded-full bg-[#007AFF]/10 hover:bg-[#007AFF] text-[#007AFF] hover:text-white font-semibold transition">通通方案</button>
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
              <button onclick="App.openDrawer('${esc(a.alert_id)}', true)" class="px-3 py-1 rounded-full bg-[#007AFF]/10 hover:bg-[#007AFF] text-[#007AFF] hover:text-white font-semibold transition">通通方案</button>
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
    const res = await api(`/api/customers?${p.toString()}`);
    if (ticket !== workspaceSeq) return;
    state.ws.total = Number(res.total || 0);
    const thead = document.getElementById('wsTableHead');
    const tbody = document.getElementById('wsTableBody');
    thead.innerHTML = `
      <tr class="border-b border-black/[0.06] bg-black/[0.015] text-[#86868B] font-medium">
        <th class="py-3.5 px-5">脱敏客户 / 行业</th>
        <th class="py-3.5 px-3">归属客户经理</th>
        <th class="py-3.5 px-3 text-right">总卡数 / 账户</th>
        <th class="py-3.5 px-3">三线风险叠加</th>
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

  async function loadNotificationsCount() {
    try {
      const r = await api('/api/notifications?page=1&page_size=1');
      setText('wsNotifCount', fmtInt(r.total));
      setText('syncNotifNum', fmtInt(r.total));
    } catch (_) {}
  }

  async function loadNotificationsTable(ticket) {
    const res = await api(`/api/notifications?page=${state.ws.page}&page_size=${state.ws.page_size}`);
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
        <tr class="data-row" onclick="App.openDrawer('${esc(n.alert_id)}')">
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
    setText('drwGenAiBtn', '生成/刷新策略');
    state.activeDetail = detail;
    const a = detail.alert || {};

    document.getElementById('drwRiskBadge').innerHTML = riskBadge(a.risk_type);
    setText('drwStageBadge', a.stage_tag || '--');
    document.getElementById('drwStatusBadge').innerHTML = statusBadge(a.status);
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

    setTimeout(() => {
      if (ticket !== drawerSeq) return;
      RiskCharts?.renderDrawerGaugeChart('chartDrawerGauge', a, Number(state.rules.postpaid_threshold_pct || 95));
      RiskCharts?.renderDrawerTrendChart('chartDrawerTrend', detail.monthly_trend || []);
    }, 100);

    if (detail.ai_advice) {
      renderAiAdvice(detail.ai_advice.advice || detail.ai_advice, detail.ai_advice.mode || 'cached', false);
    } else {
      setText('drwAiModeBadge', '待生成');
      document.getElementById('drwAiContent').innerHTML = '<div class="py-4 text-center text-[#86868B]">点击上方「生成/刷新策略」，由通通助手输出调档测算与外呼话术。</div>';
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
    if (btn) { btn.disabled = true; btn.textContent = '通通推演中...'; }
    if (box) box.innerHTML = '<div class="py-5 text-center text-[#007AFF] font-medium">通通助手正在基于脱敏画像推演一户一策...</div>';
    try {
      const res = await api(`/api/alerts/${encodeURIComponent(state.activeAlertId)}/ai-advice`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force_refresh: forceRefresh })
      });
      if (ticket !== drawerSeq) return;
      if (state.activeDetail) state.activeDetail.ai_advice = res;
      renderAiAdvice(res.advice || res, res.mode || 'offline_fallback', true);
    } catch (e) {
      toast(`生成失败：${e.message}`, 'error');
    } finally {
      if (ticket === drawerSeq && btn) { btn.disabled = false; btn.textContent = '生成/刷新策略'; }
    }
  }

  function renderAiAdvice(advice, mode, animate = false) {
    const badge = document.getElementById('drwAiModeBadge');
    const isOnline = String(mode).includes('online');
    if (badge) {
      badge.textContent = isOnline ? '通通助手 · 在线生成' : '通通助手 · 离线兜底';
      badge.title = isOnline ? 'DeepSeek 在线引擎驱动 · 零 PII 外发' : '本地规则策略兜底';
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
        call: ['30 秒外呼沟通脚本', 'call_script']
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
    navigator.clipboard?.writeText(adv[field] || '').then(() => toast('话术已复制', 'success'));
  }

  // ==================== Resolve, Notify, Simulate, Ingest, Dual-Table, Webhook ====================
  async function quickResolve(alertId) {
    const res = await api(`/api/alerts/${encodeURIComponent(alertId)}/status`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'resolved', note: '已确认调档/续费并自动消警', operator: state.selectedManager || '值班主管' })
    });
    toast(`已完成处理并自动消警${res.cancelled_reminders ? `（取消 ${res.cancelled_reminders} 条二次提醒）` : ''}`, 'success');
    await refreshCurrent();
    if (state.activeAlertId === alertId) openDrawer(alertId, false);
  }

  async function sendNotifications(ids, channel = 'sms', role = 'both', custom = '') {
    if (!ids.length) return toast('当前没有待提醒记录', 'warn');
    const res = await api('/api/notifications/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alert_ids: ids, channel, recipient_role: role, custom_content: custom })
    });
    const whNote = res.webhook?.dispatched ? ' · 已真实推送群机器人！' : '';
    toast(`下发 ${res.sent_count} 条提醒（防重拦截 ${res.dedup_skipped} 条）${whNote}`, res.sent_count > 0 ? 'success' : 'warn');
    await Promise.all([loadNotificationsCount(), refreshCurrent()]);
  }

  function batchNotifyActive() {
    const ids = state.ws.items.filter((a) => a.status !== 'resolved' && a.severity !== 'medium').slice(0, 10).map((a) => a.alert_id);
    sendNotifications(ids, 'sms', 'both', '');
  }

  async function runSimulate(cardCount = 500000) {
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
      setText('lastBenchmarkBox', `✓ 最近压测：${fmtInt(res.card_count)} 张卡 ｜ 三线聚合 ${res.calc_ms} ms ｜ 总计 ${res.total_ms} ms ｜ 命中 ${res.alerts_created} 预警`);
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
      state.rules = { ...state.rules, ...(res.rules || patch) };
      syncRulesUI();
      toast(`规则已生效，秒级重算耗时 ${res.recalc_ms} ms`, 'success');
      await refreshCurrent();
    } catch (e) {
      toast(`规则校验失败：${e.message}`, 'error');
      syncRulesUI();
    }
  }

  async function handleFileSelected(file) {
    const ticket = ++previewSeq;
    if (!file) return;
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
      toast(`解析表头失败：${e.message}`, 'error');
    }
  }

  async function confirmFileUpload() {
    if (!state.pendingUploadFile) return;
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
      box.innerHTML = `✓ 双表融合完成：精准关联 <b>${res.matched_accounts}</b> 个账户 / <b>${fmtInt(res.matched_cards)}</b> 张 SIM 卡的客户经理归属（脱敏 ${res.masked_fields_count} 项，重算 ${res.recalc_ms} ms），已同步派单至对应客户经理独立 H5 移动端！`;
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
      if (h5 && w.h5_base_url) h5.value = w.h5_base_url;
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
  function openSpotlight() {
    document.getElementById('spotlightMask')?.classList.remove('hidden');
    setTimeout(() => document.getElementById('aiQueryInput')?.focus(), 40);
  }
  function closeSpotlight() {
    document.getElementById('spotlightMask')?.classList.add('hidden');
  }

  async function runAiQuery(q) {
    const ticket = ++querySeq;
    if (!q.trim()) return;
    const box = document.getElementById('aiQueryResult');
    box.classList.remove('hidden');
    box.innerHTML = '<div class="text-xs text-[#007AFF] py-2">通通助手正在查数...</div>';
    const res = await api('/api/ai/query', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: q, manager: state.selectedManager })
    });
    if (ticket !== querySeq) return;
    box.innerHTML = `
      <div class="p-3 rounded-2xl bg-[#f5f5f7] text-xs text-[#1D1D1F] leading-relaxed">${esc(res.summary)}</div>
      <div class="space-y-1.5">
        ${(res.items || []).map((a) => `
          <div onclick="App.openDrawer('${esc(a.alert_id)}', true)" class="flex items-center justify-between gap-2 p-2.5 rounded-2xl bg-white hover:bg-blue-50/70 border border-black/[0.06] cursor-pointer text-xs transition">
            <div class="flex items-center gap-2 min-w-0">${riskBadge(a.risk_type)}<span class="font-semibold text-[#1D1D1F] truncate">${esc(a.customer_name)}</span></div>
            <div class="flex items-center gap-2.5 shrink-0 font-mono"><span class="text-[#6E6E73]">${esc(a.stage_tag)}</span><b class="text-[#1D1D1F]">${fmtMoney(a.at_risk_revenue)}</b><span class="text-[#007AFF] font-semibold">处置 ›</span></div>
          </div>`).join('')}
      </div>`;
  }

  // ==================== Standalone H5 QR Modal & On-Demand 5G Tunnel ====================
  let remoteSyncTimer = null;
  let lastSyncedResolved = null;

  function renderNetworkQrInfo(info) {
    state.qrUrl = info.qr_url;
    state.tunnelRunning = Boolean(info.tunnel_running);
    const qrSrc = `/api/qrcode.svg?url=${encodeURIComponent(info.qr_url)}&t=${Date.now()}`;
    const fullImg = document.getElementById('qrFullscreenImg');
    if (fullImg) fullImg.src = qrSrc;
    setText('qrFullscreenUrl', info.qr_url);
    document.getElementById('hdrTunnelDot')?.classList.toggle('hidden', !state.tunnelRunning);
    const badge = document.getElementById('qrModeBadge');
    if (badge) {
      badge.textContent = info.mode === 'public' ? '公网 5G 全员免 Wi-Fi 可扫' : `仅局域网 ${info.lan_ip}（公网已关）`;
      badge.className = `px-3 py-1 rounded-full text-[11px] font-semibold ${
        info.mode === 'public' ? 'bg-blue-50 text-[#007AFF]' : 'bg-black/[0.05] text-[#6E6E73]'
      }`;
    }
    const btn = document.getElementById('toggleTunnelBtn');
    if (btn) {
      btn.disabled = false;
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
      state.tunnelRunning
        ? '公网 HTTPS 通道运行中：评委/客户免连同一 Wi-Fi 扫码即可打开独立 H5 端，手机消警后本后台自动同步；演示结束点上方绿色按钮即可关闭。'
        : '路演或给客户演示时点「开启 5G 公网扫码」，任意手机无需连同一 Wi-Fi 直接扫；演示完一键关闭即可。'
    );
    const inp = document.getElementById('publicUrlInput');
    if (inp) inp.value = info.public_base_url || '';
  }

  async function loadNetworkQr() {
    try {
      const info = await api('/api/network-info');
      renderNetworkQrInfo(info);
    } catch (_) {}
  }

  async function togglePublicTunnel() {
    const btn = document.getElementById('toggleTunnelBtn');
    const stopping = Boolean(state.tunnelRunning);
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span>${stopping ? '正在关闭公网通道...' : '正在打通 5G 公网通道...'}</span>`;
    }
    try {
      const info = await api(stopping ? '/api/tunnel/stop' : '/api/tunnel/start', { method: 'POST' });
      renderNetworkQrInfo(info);
      toast(
        stopping
          ? '公网临时通道已关闭，已切回仅局域网安全模式'
          : '5G 公网扫码通道已开启！现在拿手机直接扫二维码即可体验独立 H5',
        'success'
      );
    } catch (err) {
      await loadNetworkQr();
      toast(`通道切换失败：${err.message}`, 'error');
    }
  }

  function startRemoteH5Sync() {
    if (remoteSyncTimer) clearInterval(remoteSyncTimer);
    let syncing = false;
    remoteSyncTimer = setInterval(async () => {
      if (document.visibilityState !== 'visible' || syncing) return;
      syncing = true;
      const ticket = overviewSeq;
      try {
        const q = state.selectedManager ? `?manager=${encodeURIComponent(state.selectedManager)}` : '';
        const ov = await api(`/api/dashboard/overview${q}`);
        if (ticket !== overviewSeq) return;
        const resCount = Number(ov.kpi?.resolved_alerts || 0);
        if (lastSyncedResolved !== null && resCount > lastSyncedResolved) {
          const delta = resCount - lastSyncedResolved;
          lastSyncedResolved = resCount;
          toast(`外部手机 H5 端已完成 ${delta} 笔消警，PC 后台已自动同步！`, 'success');
          await refreshCurrent();
        } else {
          lastSyncedResolved = resCount;
        }
      } catch (_) {} finally { syncing = false; }
    }, 5000);
  }

  function openQrFullscreen() {
    loadNetworkQr();
    document.getElementById('qrFullscreenModal')?.classList.remove('hidden');
  }
  function closeQrFullscreen() {
    document.getElementById('qrFullscreenModal')?.classList.add('hidden');
  }
  function copyQrUrl() {
    if (!state.qrUrl) return;
    navigator.clipboard?.writeText(state.qrUrl).then(() => toast('独立 H5 扫码链接已复制', 'success'));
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
    state.nav = nav;
    document.querySelectorAll('.view-section').forEach((s) => s.classList.toggle('hidden', s.id !== `view-${nav}`));
    document.querySelectorAll('[data-nav]').forEach((b) => b.classList.toggle('active', b.dataset.nav === nav));
    if (nav === 'overview') {
      loadOverview(); loadOverviewTop();
      setTimeout(() => RiskCharts?.resizeAll(), 80);
    } else if (nav === 'workspace') {
      loadWorkspace();
    } else if (nav === 'settings') {
      loadRules(); loadIngestJobs(); loadWebhook(); loadAuditLogs();
    }
  }

  async function refreshCurrent() {
    await loadOverview();
    if (state.nav === 'overview') await loadOverviewTop();
    if (state.nav === 'workspace') await loadWorkspace();
    await loadNotificationsCount();
  }

  function exportCsv(type = 'all') {
    window.location.href = `/api/export/alerts?risk_type=${encodeURIComponent(type)}`;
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
        toast('路演扫码二维码已更新！', 'success');
      } catch (err) {
        toast(`更新失败：${err.message}`, 'error');
      }
    });

    document.getElementById('managerSelect')?.addEventListener('change', (e) => { ++workspaceSeq; ++topSeq; ++querySeq; state.ws.items = []; state.selectedManager = e.target.value;
      document.getElementById('aiQueryResult').replaceChildren(); state.ws.page = 1; refreshCurrent(); });
    document.getElementById('quickSimulateBtn')?.addEventListener('click', () => runSimulate());
    document.getElementById('roiRecoverySlider')?.addEventListener('input', updateRoi);

    // Spotlight
    document.getElementById('openSpotlightBtn')?.addEventListener('click', openSpotlight);
    document.getElementById('closeSpotlightBtn')?.addEventListener('click', closeSpotlight);
    document.getElementById('spotlightMask')?.addEventListener('click', closeSpotlight);
    document.getElementById('aiQueryForm')?.addEventListener('submit', (e) => { e.preventDefault(); runAiQuery(document.getElementById('aiQueryInput').value); });
    document.querySelectorAll('.ai-chip').forEach((c) => c.addEventListener('click', () => { document.getElementById('aiQueryInput').value = c.dataset.q; runAiQuery(c.dataset.q); }));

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
      const res = await api('/api/webhook/test', { method: 'POST' });
      toast(res.dispatched ? `真实 Webhook 测试推送成功 (${res.provider})！` : `未触发真实发送：${res.reason || '请先启用并填写有效 URL'}`, res.dispatched ? 'success' : 'warn');
    });

    // Keyboard shortcuts (Ctrl+K / Cmd+K for Spotlight, ESC to close)
    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSpotlight(); }
      if (e.key === 'Escape' && !e.isComposing) {
        if (!document.getElementById('spotlightMask').classList.contains('hidden')) closeSpotlight();
        else if (!document.getElementById('qrFullscreenModal').classList.contains('hidden')) closeQrFullscreen();
        else closeDrawer();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    refreshIcons();
    bindEvents();
    initDraggableTongtong();
    startClock();
    await loadHealth();
    await loadRules();
    await Promise.all([loadOverview(), loadOverviewTop(), loadNotificationsCount(), loadNetworkQr()]);
    startRemoteH5Sync();
  });

  return {
    switchNav, openWorkspaceTab, setPrepaidStage, wsPage,
    openDrawer, closeDrawer, quickResolve, batchNotifyActive,
    runSimulate, triggerAutoDemo, loadAuditLogs, exportCsv, copyAdviceField,
    openQrFullscreen, closeQrFullscreen, copyQrUrl, togglePublicTunnel
  };
})();
