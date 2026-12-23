/* ECharts 5 Apple Health / Stocks 极简高定可视化套件（零重叠、一眼看懂） */
window.RiskCharts = (() => {
  const instances = new Map();

  const COLORS = {
    postpaid_overage: '#FF3B30',
    prepaid_expire: '#FF9500',
    grace_expire: '#007AFF',
    emerald: '#34C759',
    gridLine: 'rgba(29, 29, 31, 0.07)',
    axisLine: 'rgba(29, 29, 31, 0.14)',
    axisText: '#6E6E73',
    ink: '#1D1D1F'
  };

  const RISK_LABELS = {
    postpaid_overage: '后付费超套',
    prepaid_expire: '预付费停用',
    grace_expire: '激活宽限期'
  };

  const TOOLTIP_STYLE = {
    backgroundColor: 'rgba(255, 255, 255, 0.97)',
    borderColor: 'rgba(15, 23, 42, 0.10)',
    borderWidth: 1,
    padding: [10, 14],
    extraCssText: 'border-radius: 14px; box-shadow: 0 14px 34px rgba(15,23,42,0.14); backdrop-filter: blur(12px);',
    textStyle: { color: '#1D1D1F', fontSize: 12 }
  };

  function getOrInit(id) {
    if (typeof echarts === 'undefined') return null;
    const el = document.getElementById(id);
    if (!el) return null;
    let chart = instances.get(id);
    if (chart && chart.getDom() !== el) {
      chart.dispose();
      chart = null;
    }
    if (!chart) {
      chart = echarts.init(el, null, { renderer: 'canvas' });
      instances.set(id, chart);
    }
    return chart;
  }

  function formatWan(val) {
    const n = Number(val || 0);
    if (n >= 10000) return `¥${(n / 10000).toFixed(2)}万`;
    return `¥${n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
  }

  function resizeAll() {
    instances.forEach((chart) => {
      try { chart.resize(); } catch (_) {}
    });
  }

  window.addEventListener('resize', () => {
    clearTimeout(window.__chartResizeTimer);
    window.__chartResizeTimer = setTimeout(resizeAll, 120);
  });

  /**
   * 1. 高危客户 Top 10 横向排行榜（彻底取代重叠散点图，0.5秒看懂谁最危险！）
   *    - 当 lineFilter === 'postpaid_overage' 时按共享池水位(%)排行 + 95% 红线
   *    - 其他模式按风险敞口金额(万元)排行，颜色按三线区分
   */
  function renderTopRiskBarChart(containerId, points, lineFilter = 'all', onBarClick, thresholdPct = 95) {
    const chart = getOrInit(containerId);
    if (!chart) return;

    const raw = Array.isArray(points) ? points : [];
    const filtered = lineFilter === 'all' ? raw : raw.filter((p) => p.risk_type === lineFilter);
    const isPoolPctMode = lineFilter === 'postpaid_overage';

    let picked;
    if (lineFilter === 'all') {
      // Balanced spotlight across all 3 risk lines so red/amber/blue top risks all shine clearly
      const byType = ['postpaid_overage', 'prepaid_expire', 'grace_expire'].flatMap((t) =>
        raw
          .filter((p) => p.risk_type === t)
          .sort((a, b) => (t === 'postpaid_overage' ? Number(b.risk_score || 0) - Number(a.risk_score || 0) : Number(b.at_risk_revenue || 0) - Number(a.at_risk_revenue || 0)))
          .slice(0, 3)
      );
      const seen = new Set(byType.map((x) => x.alert_id));
      const extra = raw
        .filter((p) => !seen.has(p.alert_id))
        .sort((a, b) => Number(b.at_risk_revenue || 0) - Number(a.at_risk_revenue || 0))
        .slice(0, Math.max(0, 10 - byType.length));
      picked = [...byType, ...extra].sort((a, b) => Number(b.at_risk_revenue || 0) - Number(a.at_risk_revenue || 0)).slice(0, 10);
    } else {
      picked = [...filtered]
        .sort((a, b) =>
          isPoolPctMode
            ? Number(b.risk_score || 0) - Number(a.risk_score || 0)
            : Number(b.at_risk_revenue || 0) - Number(a.at_risk_revenue || 0)
        )
        .slice(0, 10);
    }
    const sorted = picked.reverse();

    if (!sorted.length) {
      chart.clear();
      chart.setOption({
        title: { text: '当前筛选分类暂无高危预警账户', left: 'center', top: 'middle', textStyle: { color: '#86868B', fontSize: 13, fontWeight: 500 } }
      });
      return;
    }

    const categories = sorted.map((p) => {
      const name = String(p.customer_name || p.account_id || '--');
      const shortName = name.length > 13 ? name.slice(0, 12) + '…' : name;
      return `${shortName} (${p.account_id})`;
    });

    const data = sorted.map((p) => {
      const baseColor = COLORS[p.risk_type] || '#007AFF';
      const val = isPoolPctMode
        ? Number(p.risk_score || 0)
        : Number(p.at_risk_revenue || 0) / 10000;
      return {
        value: val,
        meta: p,
        itemStyle: {
          borderRadius: [0, 8, 8, 0],
          color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [
            { offset: 0, color: `${baseColor}99` },
            { offset: 1, color: baseColor }
          ])
        }
      };
    });

    const option = {
      backgroundColor: 'transparent',
      grid: { top: 18, left: 215, right: isPoolPctMode ? 195 : 145, bottom: 28 },
      tooltip: {
        ...TOOLTIP_STYLE,
        trigger: 'axis',
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(0, 122, 255, 0.05)' } },
        formatter: (params) => {
          const item = params?.[0]?.data?.meta;
          if (!item) return '';
          return `
            <div style="min-width:220px;line-height:1.65">
              <div style="font-weight:700;color:#1D1D1F;margin-bottom:2px">${echarts.format.encodeHTML(String(item.customer_name))}</div>
              <div style="color:#6E6E73;font-size:11px">${RISK_LABELS[item.risk_type] || item.risk_type} ｜ <span style="color:#007AFF;font-family:monospace">${echarts.format.encodeHTML(String(item.account_id))}</span></div>
              <div style="margin-top:6px;display:flex;justify-content:space-between"><span>预警阶段</span><b style="color:#D70015">${echarts.format.encodeHTML(String(item.stage_tag))}</b></div>
              <div style="display:flex;justify-content:space-between"><span>风险敞口</span><b style="color:#1D1D1F">${formatWan(item.at_risk_revenue)}</b></div>
              <div style="display:flex;justify-content:space-between"><span>涉险卡数</span><b style="color:#007AFF">${Number(item.card_count || 0).toLocaleString()} 张</b></div>
              <div style="margin-top:6px;font-size:11px;font-weight:600;color:#059669">点击此条打开通通助手一户一策 →</div>
            </div>`;
        }
      },
      xAxis: {
        type: 'value',
        name: isPoolPctMode ? '风险/水位指数' : '风险敞口 (万元)',
        nameTextStyle: { color: COLORS.axisText, fontSize: 11 },
        axisLine: { show: false },
        axisLabel: { color: COLORS.axisText, fontSize: 11, formatter: isPoolPctMode ? '{value}%' : '¥{value}万' },
        splitLine: { lineStyle: { color: COLORS.gridLine, type: 'dashed' } }
      },
      yAxis: {
        type: 'category',
        data: categories,
        axisLine: { lineStyle: { color: COLORS.axisLine } },
        axisTick: { show: false },
        axisLabel: { color: '#1D1D1F', fontSize: 11.5, fontWeight: 500, width: 198, overflow: 'truncate', interval: 0 }
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 20,
          data,
          label: {
            show: true,
            position: 'right',
            distance: 8,
            fontFamily: 'SF Mono, JetBrains Mono, monospace',
            fontSize: 11,
            fontWeight: 600,
            color: '#424245',
            formatter: (params) => {
              const m = params.data.meta;
              if (isPoolPctMode) {
                return `${m.stage_tag} · ${formatWan(m.at_risk_revenue)}`;
              }
              return `${formatWan(m.at_risk_revenue)} · ${Number(m.card_count || 0).toLocaleString()}张`;
            }
          },
          markLine: isPoolPctMode
            ? {
                silent: true,
                symbol: 'none',
                lineStyle: { color: '#E60012', type: 'dashed', width: 1.4 },
                label: { formatter: `预警红线 ${thresholdPct}%`, color: '#D70015', fontSize: 10.5, fontWeight: 600 },
                data: [{ xAxis: thresholdPct }]
              }
            : undefined
        }
      ]
    };

    chart.setOption(option, true);
    chart.off('click');
    chart.on('click', (params) => {
      const aid = params?.data?.meta?.alert_id;
      if (aid && typeof onBarClick === 'function') onBarClick(aid);
    });
  }

  /**
   * 2. 未来周期双轨到期波峰图
   */
  function renderExpiryTimelineChart(containerId, timeline) {
    const chart = getOrInit(containerId);
    if (!chart) return;
    const list = Array.isArray(timeline) ? timeline : [];
    const buckets = list.map((x) => x.bucket);
    const prepaid = list.map((x) => Number(x.prepaid_cards || 0));
    const grace = list.map((x) => Number(x.grace_cards || 0));

    chart.setOption(
      {
        backgroundColor: 'transparent',
        tooltip: { ...TOOLTIP_STYLE, trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(0,122,255,0.05)' } } },
        legend: { top: 0, right: 0, itemWidth: 10, itemHeight: 8, textStyle: { color: COLORS.axisText, fontSize: 11.5 } },
        grid: { top: 32, left: 52, right: 20, bottom: 32 },
        xAxis: {
          type: 'category',
          data: buckets,
          axisLine: { lineStyle: { color: COLORS.axisLine } },
          axisLabel: { color: '#1D1D1F', fontSize: 11.5, interval: 0 }
        },
        yAxis: {
          type: 'value',
          axisLabel: { color: COLORS.axisText, fontSize: 11, formatter: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v) },
          splitLine: { lineStyle: { color: COLORS.gridLine } }
        },
        series: [
          {
            name: '预付费到期停用（T-15/T-3）',
            type: 'bar',
            barMaxWidth: 26,
            itemStyle: {
              borderRadius: [7, 7, 2, 2],
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: '#FF9500' }, { offset: 1, color: '#FFCC00' }])
            },
            data: prepaid
          },
          {
            name: 'SIM 卡激活宽限期（提前一自然月）',
            type: 'bar',
            barMaxWidth: 26,
            itemStyle: {
              borderRadius: [7, 7, 2, 2],
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: '#5856D6' }, { offset: 1, color: '#007AFF' }])
            },
            data: grace
          }
        ]
      },
      true
    );
  }

  /**
   * 3. 三线风险敞口结构（Apple Fitness 圆环风格）
   */
  function renderRiskDonutChart(containerId, distribution, totalExposure) {
    const chart = getOrInit(containerId);
    if (!chart) return;
    const list = Array.isArray(distribution) ? distribution : [];
    const data = list.map((d) => ({
      name: d.label || RISK_LABELS[d.risk_type] || d.risk_type,
      value: Math.max(1, Number(d.at_risk_revenue || 0)),
      alertCount: d.alert_count || 0,
      cardCount: d.card_count || 0,
      itemStyle: { color: COLORS[d.risk_type] || '#007AFF' }
    }));

    chart.setOption(
      {
        backgroundColor: 'transparent',
        tooltip: {
          ...TOOLTIP_STYLE,
          trigger: 'item',
          formatter: (p) =>
            `<b style="color:#1D1D1F">${p.name}</b><br/>敞口：<b>${formatWan(p.value)}</b> (${p.percent}%)<br/>预警单：${p.data.alertCount} 单 ｜ 卡数：${Number(p.data.cardCount).toLocaleString()} 张`
        },
        legend: {
          orient: 'vertical',
          right: '14%',
          top: 'middle',
          itemWidth: 12,
          itemHeight: 12,
          itemGap: 16,
          textStyle: { color: '#1D1D1F', fontSize: 13, fontWeight: 500 }
        },
        series: [
          {
            type: 'pie',
            center: ['36%', '50%'],
            radius: ['54%', '78%'],
            itemStyle: { borderRadius: 8, borderColor: '#ffffff', borderWidth: 4 },
            label: {
              show: true,
              position: 'center',
              formatter: `{val|${formatWan(totalExposure)}}\n{lbl|三线总风险敞口}`,
              rich: {
                val: { fontSize: 20, fontWeight: 700, color: '#1D1D1F', fontFamily: 'SF Mono, JetBrains Mono, monospace', lineHeight: 28 },
                lbl: { fontSize: 12, color: '#6E6E73' }
              }
            },
            data
          }
        ]
      },
      true
    );
  }

  /**
   * 4. 抽屉内精密仪表盘
   */
  function renderDrawerGaugeChart(containerId, alert, thresholdPct = 95) {
    const chart = getOrInit(containerId);
    if (!chart || !alert) return;
    const isPostpaid = alert.risk_type === 'postpaid_overage';
    const val = isPostpaid ? Number(alert.metric_primary || 0) : Number(alert.risk_score || 0);
    const maxVal = isPostpaid ? Math.max(120, Math.ceil(val / 20) * 20) : 100;
    const redStop = isPostpaid ? Math.min(0.99, thresholdPct / maxVal) : 0.8;

    chart.setOption(
      {
        backgroundColor: 'transparent',
        series: [
          {
            type: 'gauge',
            startAngle: 200,
            endAngle: -20,
            center: ['50%', '66%'],
            radius: '94%',
            min: 0,
            max: maxVal,
            splitNumber: 4,
            axisLine: { lineStyle: { width: 11, color: [[redStop * 0.85, '#007AFF'], [redStop, '#FF9500'], [1, '#FF3B30']] } },
            pointer: { length: '55%', width: 3.5, itemStyle: { color: '#1D1D1F' } },
            axisTick: { show: false },
            splitLine: { length: 7, lineStyle: { color: 'rgba(29,29,31,0.22)', width: 1 } },
            axisLabel: { color: '#6E6E73', fontSize: 9.5, distance: 15, formatter: (v) => Math.round(v) },
            detail: {
              valueAnimation: true,
              offsetCenter: [0, '24%'],
              fontSize: 17,
              fontWeight: 700,
              fontFamily: 'SF Mono, JetBrains Mono, monospace',
              color: val >= (isPostpaid ? thresholdPct : 80) ? '#D70015' : '#007AFF',
              formatter: isPostpaid ? '{value}%' : '{value}分'
            },
            title: { offsetCenter: [0, '44%'], fontSize: 10.5, color: '#6E6E73' },
            data: [{ value: Number(val.toFixed(1)), name: isPostpaid ? `红线 ${thresholdPct}%` : '综合风险指数' }]
          }
        ]
      },
      true
    );
  }

  /**
   * 5. 抽屉内近 6 个月趋势面积图
   */
  function renderDrawerTrendChart(containerId, trend) {
    const chart = getOrInit(containerId);
    if (!chart) return;
    const list = Array.isArray(trend) ? trend : [];
    const small = list.every(x => x.used_gb == null || Number(x.used_gb) < 1);
    const unit = small ? 'MB' : 'GB';
    const months = list.map((x) => x.month);
    const values = list.map((x) => ({
      value: x.used_gb == null ? null : Number((Number(x.used_gb) * (small ? 1024 : 1)).toFixed(4)),
      itemStyle: x.overage_risk ? { color: '#FF3B30', borderColor: '#fff', borderWidth: 2 } : { color: '#007AFF' }
    }));

    chart.setOption(
      {
        backgroundColor: 'transparent',
        tooltip: { ...TOOLTIP_STYLE, trigger: 'axis' },
        grid: { top: 18, left: 44, right: 14, bottom: 24 },
        xAxis: { type: 'category', data: months, axisLine: { lineStyle: { color: COLORS.axisLine } }, axisLabel: { color: COLORS.axisText, fontSize: 10 } },
        yAxis: { type: 'value', splitNumber: 3, axisLabel: { color: COLORS.axisText, fontSize: 10, formatter: '{value}' + unit }, splitLine: { lineStyle: { color: COLORS.gridLine } } },
        series: [
          {
            name: '月流量 (' + unit + ')',
            type: 'line',
            smooth: true,
            symbolSize: 7,
            lineStyle: { color: '#007AFF', width: 2.5 },
            areaStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: 'rgba(0, 122, 255, 0.24)' }, { offset: 1, color: 'rgba(0, 122, 255, 0.01)' }])
            },
            data: values
          }
        ]
      },
      true
    );
  }

  return {
    renderTopRiskBarChart,
    renderExpiryTimelineChart,
    renderRiskDonutChart,
    renderDrawerGaugeChart,
    renderDrawerTrendChart,
    resizeAll
  };
})();
