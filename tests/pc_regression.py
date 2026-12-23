"""Run python tests/pc_regression.py with Playwright and Chrome, outside the live demo.

Single-use server, disposable SQLite, no real LLM, bot, SMS, or public tunnel.
"""
import csv
import io
import os
import socket
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import httpx
import uvicorn
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
CASES = []
received = []


class Receiver(BaseHTTPRequestHandler):
    def do_POST(self):
        received.append(self.rfile.read(int(self.headers["Content-Length"])))
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"errcode":1}' if self.path.endswith('/reject') else b'{"code":0}')

    def log_message(self, *_):
        pass


def case(test):
    CASES.append(test)
    return test


def nav(p, view):
    p.locator(f'[data-nav="{view}"]').click()
    expect(p.locator('#view-' + view)).to_be_visible()


def workspace(p, tab):
    nav(p, 'workspace')
    p.locator(f'[data-ws="{tab}"]').click()
    expect(p.locator('#wsContextStrip')).not_to_be_empty()
    if tab == 'notifications':
        expect(p.locator('#wsTableHead')).to_contain_text('发送时间')
    else:
        expect(p.locator('#wsTableBody .data-row').first).to_be_visible()


def action(p, name):
    area=p.locator('#dcModal') if p.locator('#dcModal[open]').count() else p
    area.locator(f'[data-do="{name}"]:visible').first.click()


def download(p, selector):
    with p.expect_download() as f:
        p.locator(selector).first.click()
    return f.value.path().read_text(encoding='utf-8-sig')


def click_request(p, selector, path, method='POST', expected=200):
    with p.expect_response(lambda r: r.request.method == method and path in r.url, timeout=45000) as event:
        p.locator(selector).first.click()
    r = event.value
    assert r.status == expected, (r.status, r.text()[:150])
    return r.json()


def overview(p):
    p.goto(base)
    expect(p.locator('.dc-item').first).to_be_visible()
    expect(p.locator('#dcDetail .pt-web')).to_be_visible()


@case
def layouts(p):
    for width, height in [(1920,1080), (1440,900), (1280,720), (1024,768), (1366,768)]:
        p.set_viewport_size({'width':width,'height':height})
        for view in ('settings','workspace','overview'):
            nav(p, view)
            p.wait_for_timeout(180)
            overflow = p.evaluate('document.documentElement.scrollWidth - innerWidth')
            assert overflow <= 1, (view,width,overflow)
    for label in ['纳管 SIM 卡','高流失风险','扩容机会','待处理预警','风险敞口']:
        expect(p.locator('.dc-metrics')).to_contain_text(label)



@case
def portraits(p):
    expect(p.locator('.pt-web [role="button"]')).to_have_count(6)
    p.locator('.pt-web [role="button"]').first.press('Enter')
    expect(p.locator('.pt-explain .selected')).to_contain_text('商业价值')
    action(p,'close')
    action(p,'group-expand')
    expect(p.locator('.dc-tag.expand')).to_be_visible()
    action(p,'group-expand')
    expect(p.locator('.dc-tabs .on')).to_contain_text('待办')
    action(p,'pane-events')
    expect(p.locator('#dcDetail .pt-timeline')).to_be_visible()
    action(p,'pane-trend')
    expect(p.locator('#dcDetail .dc-plot')).to_be_visible()
    action(p,'pane-why')
    expect(p.locator('.pt-factor').first).to_be_visible()
    action(p,'call')
    expect(p.locator('#ptScript')).not_to_be_empty()
    action(p,'close')
    name=p.locator('.dc-item.picked b').inner_text()
    p.locator('[data-nav=portrait]').click()
    expect(p.locator('#ptReport .dc-plot')).to_be_visible()
    expect(p.locator('#ptReport .pt-timeline')).to_be_visible()
    expect(p.locator('#dcDetail')).to_contain_text(name)
    expect(p.locator('#riskAnchor')).to_be_hidden()
    p.locator('#reviewNav').click()
    expect(p.locator('#dcTitle')).to_contain_text('跟进结果')
    action(p,'close')
    action(p,'back')
    expect(p.locator('.dc-metrics')).to_be_visible()



@case
def portfolio(p):
    expect(p.locator('#dcDetail .xp-insight')).to_contain_text('沟通顺序')
    action(p,'priority')
    expect(p.locator('#dcModal')).to_contain_text('月费权重')
    action(p,'close')
    for order in ('value','risk','due','priority'):
        first=client.get('/api/retention',params={'order':order}).json()['items'][0]
        old=p.locator('#xpOrder').element_handle()
        p.locator('#xpOrder').select_option(order)
        old.wait_for_element_state('hidden')
        expect(p.locator('#xpOrder')).to_have_value(order)
        expect(p.locator('.dc-item.picked')).to_contain_text(first['name'].split('_')[-1])
    action(p,'next')
    expect(p.locator('.dc-page')).to_contain_text('2 /')
    action(p,'prev')
    expect(p.locator('.dc-page')).to_contain_text('1 /')
    action(p,'row-1')
    expect(p.locator('#dcDetail')).to_contain_text(p.locator('.dc-item.picked b').first.inner_text())
    action(p,'search')
    p.locator('#dcSearch input').fill('不存在的测试客户')
    p.locator('#dcSearch input').press('Enter')
    expect(p.locator('#dcDetail')).to_contain_text('当前没有')
    action(p,'reset')
    expect(p.locator('.dc-score')).to_be_visible()
    for tab in ['high','expand','assigned','done','all','open']:
        action(p,'tab-'+tab)
        expect(p.locator(f'.dc-tabs [data-do="tab-{tab}"].on')).to_be_visible()


@case
def guide(p):
    writes=[]
    def monitor(r):
        if r.method not in ('GET','HEAD','OPTIONS'):
            writes.append(r.url)
    p.on('request',monitor)
    action(p,'guide')
    story=p.locator('#story')
    story.locator('[data-story=pause]').click()
    for i in range(6):
        expect(story).to_contain_text(f'0{i+1} / 06')
        if i==2:
            story.locator('[data-plan=price]').click()
            expect(story).to_contain_text('两件工单仍未结')
            story.locator('[data-plan=repair]').click()
        if i<5:
            story.locator('[data-story=next]').click()
    expect(story).to_contain_text('¥86,000')
    expect(story).to_contain_text('85')
    story.locator('[data-story=review]').click()
    expect(p.locator('#dcTitle')).to_contain_text('跟进结果')
    p.locator('#dcModal input[type=range]').press('ArrowRight')
    expect(p.locator('#dcGain')).to_contain_text('11 人时')
    action(p,'brief')
    expect(p.locator('[data-do=brief]')).to_contain_text('已复制')
    assert '策略' in download(p, '#dcModal a[download]')
    p.keyboard.press('Escape')
    action(p,'guide')
    story.locator('[data-step="3"]').click()
    p.keyboard.press('ArrowLeft')
    expect(story).to_contain_text('03 / 06')
    story.locator('[data-story=restart]').click()
    expect(story).to_contain_text('01 / 06')
    p.keyboard.press('Escape')
    expect(story).to_have_count(0)
    action(p,'guide')
    story.locator('[data-story=live]').click()
    expect(p.locator('#dcModal [data-do=send]')).to_be_visible()
    assert not writes
    p.remove_listener('request',monitor)


@case
def playbook(p):
    action(p,'playbook')
    old = p.locator('#dcEstimate').inner_text()
    for x in p.locator('#dcModal input[type=checkbox]').all():
        x.check()
    assert old != p.locator('#dcEstimate').inner_text()
    answers = set()
    for btn in p.locator('[data-choice]').all():
        btn.click()
        answers.add(p.locator('#dcReply').inner_text())
    assert len(answers)==3
    action(p,'facts')
    action(p,'alert')
    expect(p.locator('#aiTabsBar')).to_be_visible()
    p.keyboard.press('Escape')
    action(p,'tab-expand')
    expect(p.locator('.dc-tag.expand').first).to_be_visible()
    action(p,'playbook')
    p.locator('#dcPrice').fill('120')
    expect(p.locator('#dcScenario')).to_contain_text('若本期生效')
    action(p,'close')


@case
def charts(p):
    p.locator('#roiRecoverySlider').press('ArrowRight')
    expect(p.locator('#roiSliderVal')).to_have_text('46%')
    action(p,'risk')
    for kind in ['timeline','donut','ranking']:
        p.locator(f'[data-chart-mode={kind}]').click()
        expect(p.locator('#chartHeroStage canvas').first).to_be_visible()
    for line in ['postpaid_overage','prepaid_expire','grace_expire','all']:
        p.locator(f'[data-rank-line={line}]').click()
        expect(p.locator(f'[data-rank-line={line}].active')).to_be_visible()
    p.wait_for_timeout(850)
    chart = p.locator('#chartHeroStage')
    chart.scroll_into_view_if_needed()
    coord = chart.evaluate("""el=>{
      const c=echarts.getInstanceByDom(el);
      const opt=c.getOption();
      const n=opt.series[0].data.length;
      return [n,c.convertToPixel({xAxisIndex:0},0)+15,c.convertToPixel({yAxisIndex:0},0)]
    }""")
    assert coord[0] == 10, coord
    chart.click(position={'x':coord[1],'y':coord[2]})
    expect(p.locator('#drawerBackdrop')).to_be_visible()
    p.keyboard.press('Escape')
    expect(p.locator('#drawerBackdrop')).to_be_hidden()


@case
def assistant(p):
    ball=p.locator('#tongtongFab')
    r=ball.bounding_box()
    p.mouse.move(r['x']+25,r['y']+25)
    p.mouse.down()
    p.mouse.move(100,380,steps=12)
    p.mouse.up()
    assert ball.bounding_box()['x'] < 130
    expect(p.locator('#spotlightMask')).to_be_hidden()
    overview(p)
    assert ball.bounding_box()['x'] < 130
    ball.press('Enter')
    p.locator('#closeSpotlightBtn').click()
    ball.click()
    for i in [1,2,3,4,0]:
        p.locator('#tcClear').click()
        with p.expect_response('**/api/ai/query') as r:
            p.locator('.ai-chip').nth(i).click()
        d=r.value.json()
        assert d['matched_count'] > 0, (i,d['summary'])
        expect(p.locator('#aiQueryResult')).to_contain_text(d['summary'])
    cust=p.locator('#aiQueryResult [data-task]').first
    name=cust.locator('b').inner_text().split(' · ')[0].replace('_',' · ')
    cust.click()
    expect(p.locator('#dcDetail')).to_contain_text(name)
    p.keyboard.press('Control+k')
    p.locator('#aiQueryInput').fill('预付费 T-3 Top 3')
    p.locator('#aiQueryInput').press('Enter')
    p.locator('#aiQueryResult [data-alert]').first.click()
    expect(p.locator('#aiTabsBar')).to_be_visible()
    expect(p.locator('#spotlightMask')).to_be_hidden()
    p.keyboard.press('Escape')


@case
def mobile_qr(p):
    p.locator('#openQrModalBtn').click()
    expect(p.locator('#qrCloudPanel')).to_be_visible()
    expect(p.locator('#qrLocalPanel')).to_be_hidden()
    expect(p.locator('#cloudMobile')).to_have_attribute('href','https://cloud.example.invalid/m')
    expect(p.locator('#cloudDesk')).to_have_attribute('href','https://cloud.example.invalid/desk')
    p.wait_for_function("document.getElementById('cloudQrImg').naturalWidth > 0")
    p.locator('#copyCloudQr').click()
    expect(p.locator('#toastContainer')).to_contain_text('已复制')
    p.locator('#qrLocalTab').click()
    expect(p.locator('#qrCloudPanel')).to_be_hidden()
    expect(p.locator('#qrFullscreenUrl')).to_contain_text(':'+str(port)+'/m')
    expect(p.locator('#qrFullscreenImg')).to_be_visible()
    p.locator('[onclick*="copyQrUrl"]').click()
    expect(p.locator('#toastContainer')).to_contain_text('已复制')
    p.locator('#qrFullscreenModal summary').click()
    live_url=p.locator('#qrAutoTab').get_attribute('data-live-url').removesuffix('/m')
    for val in ['https://demo.invalid','https://tongtong--demo.uua2a.ai',live_url,'']:
        p.locator('#publicUrlInput').fill(val)
        click_request(p,'#publicUrlForm button','/api/network-info','PUT')
        expect(p.locator('#qrFullscreenUrl')).to_contain_text(val+'/m' if val else ':'+str(port)+'/m')
        if val.endswith('.uua2a.ai'):
            expect(p.locator('#qrModeBadge')).to_contain_text('UUMit')
            expect(p.locator('#toggleTunnelBtn')).to_be_hidden()
            expect(p.locator('#openNetworkH5')).to_have_attribute('href',val+'/m')
            p.keyboard.press('Escape')
            p.locator('#openQrModalBtn').click()
            if val == live_url:
                expect(p.locator('#qrAutoPanel')).to_be_visible()
                p.wait_for_function("document.getElementById('autoQrImg').naturalWidth > 0")
                expect(p.locator('#autoMobile')).to_have_attribute('href','https://cloud.example.invalid/go')
                p.locator('#copyAutoQr').click()
                p.locator('#qrLocalTab').click()
            expect(p.locator('#qrLocalPanel')).to_be_visible()
    for endpoint,label in [('start','公网已开启'),('stop','开启 5G')]:
        click_request(p,'#toggleTunnelBtn','/api/tunnel/'+endpoint)
        expect(p.locator('#toggleTunnelBtn')).to_contain_text(label)
    p.keyboard.press('Escape')
    expect(p.locator('#qrFullscreenModal')).to_be_hidden()


@case
def manager_export(p):
    m=p.locator('#managerSelect option').nth(1).get_attribute('value')
    p.locator('#managerSelect').select_option(m)
    expect(p.locator('.dc-item small').first).to_contain_text(m)
    content=download(p,'#view-overview button[onclick*="exportCsv"]')
    owners={r['account_manager'] for r in csv.DictReader(io.StringIO(content))}
    assert owners=={m}, (m,owners)


@case
def exact_ranking(p):
    data=client.get('/api/dashboard/overview').json()['matrix_points']
    for line in ['all','postpaid_overage']:
        p.locator(f'[data-rank-line={line}]').click()
        # Charts are lazy. Check the rendered series, not the timing of the vendor script.
        expect(p.locator('#chartHeroStage canvas').first).to_be_visible()
        vals=p.locator('#chartHeroStage').evaluate("el=>echarts.getInstanceByDom(el).getOption().series[0].data.map(x=>x.value).reverse()")
        if line=='all':
            expected=sorted([item['at_risk_revenue']/10000 for item in data],reverse=True)[:10]
        else:
            rows=client.get('/api/alerts?risk_type=postpaid_overage&page_size=1000').json()['items']
            expected=sorted([r['metric_primary'] for r in rows if r['severity']!='medium' and r['status']!='resolved'],reverse=True)[:10]
        assert vals==expected,(line,vals,expected)


@case
def risk_tabs(p):
    for name in ['postpaid','prepaid','grace']:
        p.locator(f'[onclick*="openWorkspaceTab"][onclick*="{name}"]').click()
        expect(p.locator(f'[data-ws={name}].active')).to_be_visible()
        expect(p.locator('#wsTableBody .data-row').first).to_be_visible()
        if name=='prepaid':
            for stage in ['T-15','T-3']:
                p.locator(f'#wsContextStrip button[onclick*="{stage}"]').click()
                expect(p.locator('#wsTableBody tr').first).to_contain_text(stage)
        p.locator('#wsPager button').last.click()
        expect(p.locator('#wsPager')).to_contain_text('第 2 /')
        p.locator('#wsPager button').first.click()
        expect(p.locator('#wsPager')).to_contain_text('第 1 /')
        p.locator('#wsSearchInput').fill('不存在的测试行业')
        expect(p.locator('#wsTableBody .data-row')).to_have_count(0)
        p.locator('#wsSearchInput').fill('')
        expect(p.locator('#wsTableBody .data-row').first).to_be_visible()
        nav(p,'overview')
    workspace(p,'customers')
    expect(p.locator('#wsTableBody button').first).to_be_visible()
    p.locator('#wsTableBody button').first.click()
    expect(p.locator('#aiTabsBar')).to_be_visible()
    p.locator('#closeDrawerBtn').click()


@case
def reminders(p):
    action(p,'facts')
    action(p,'alert')
    expect(p.locator('#aiTabsBar')).to_be_visible()
    click_request(p,'#drwGenAiBtn','/ai-advice')
    expect(p.locator('#drwAiModeBadge')).to_contain_text('本地建议')
    for tab in ['manager','customer','call','diagnosis']:
        p.locator(f'[data-tab={tab}]').click()
        if tab!='diagnosis':
            p.locator('#aiTabContent button').click()
            expect(p.locator('#toastContainer')).to_contain_text('已复制')
    for channel,role,n in [('sms','both',2),('sms','both',0),('voice','customer',1),('wecom','manager',1)]:
        p.locator('#drwChannelSelect').select_option(channel)
        p.locator('#drwRecipientSelect').select_option(role)
        r=click_request(p,'#drwSendNotifBtn','/notifications/send')
        assert r['sent_count']==n,r
    expect(p.locator('#drwStatusBadge')).to_contain_text('已提醒')
    click_request(p,'#drwResolveBtn','/status','PATCH')
    expect(p.locator('#drwStatusBadge')).to_contain_text('已消警')
    expect(p.locator('#drwResolveBtn')).to_be_disabled()
    expect(p.locator('#drwSendNotifBtn')).to_be_disabled()


@case
def notification_scope(p):
    workspace(p,'postpaid')
    r=click_request(p,'#wsBatchBtn','/notifications/send')
    assert r['sent_count']>0
    p.locator('[data-ws=notifications]').click()
    expect(p.locator('#wsTableHead')).to_contain_text('发送时间')
    m=p.locator('#managerSelect option').nth(1).get_attribute('value')
    with p.expect_response(lambda r:'/api/notifications?' in r.url):
        p.locator('#managerSelect').select_option(m)
    records=client.get('/api/notifications?page_size=1000').json()['items']
    ids={r['alert_id'] for r in client.get('/api/alerts',params={'manager':m,'page_size':1000}).json()['items']}
    count=sum(row['alert_id'] in ids for row in records)
    expect(p.locator('#wsNotifCount')).to_have_text(str(count))
    assert {x['alert_id'] for x in client.get('/api/notifications',params={'manager':m}).json()['items']} <= ids
    p.locator('#wsSearchInput').fill('不存在的测试行业')
    expect(p.locator('#wsTableBody .data-row')).to_have_count(0)


@case
def filtered_status(p):
    workspace(p,'prepaid')
    p.locator('#wsStatusSelect').select_option('pending')
    click_request(p,'#wsTableBody button[onclick*="quickResolve"]','/status','PATCH')
    p.locator('#wsStatusSelect').select_option('resolved')
    expect(p.locator('#wsTableBody tr').first).to_contain_text('已消警')
    p.locator('#wsTableBody tr').first.click()
    expect(p.locator('#drwStatusBadge')).to_contain_text('已消警')
    p.locator('#drawerBackdrop').click(position={'x':30,'y':220})
    expect(p.locator('#drawerBackdrop')).to_be_hidden()


@case
def manager_workflow(p):
    d=client.get('/api/retention?size=20').json()
    row=next(x for x in d['items'] if x['risk']=='prepaid_expire' and not x['seq'])
    action(p,'search')
    p.locator('#dcSearch input').fill(row['account'])
    p.locator('#dcSearch input').press('Enter')
    expect(p.locator('.dc-item')).to_have_count(1)
    action(p,'assign')
    p.locator('#dcPlan').select_option('renew')
    action(p,'send')
    expect(p.locator('#dcQr a')).to_have_attribute('href', client.get('/api/network-info').json()['qr_url']+'?task='+row['task'])
    expect(p.locator('#dcQr img')).to_be_visible()
    action(p,'close')
    expect(p.locator('.dc-stream')).to_contain_text('已派单')
    action(p,'record')
    expect(p.locator('#dcVisit [name=strategy]')).to_have_value('renew')
    p.locator('#dcVisit [name=outcome]').select_option('promised')
    p.locator('#dcVisit button').click()
    expect(p.locator('#dcVisit')).to_be_visible()
    p.locator('#dcVisit [name=next_date]').fill(d['today'])
    click_request(p,'#dcVisit button','/visit')
    expect(p.locator('.dc-stream')).to_contain_text('承诺续约')
    action(p,'record')
    p.locator('#dcVisit [name=outcome]').select_option('renewed')
    p.locator('#dcVisit [name=amount]').fill('86000')
    p.locator('#dcVisit [name=resolve]').check()
    click_request(p,'#dcVisit button','/visit')
    expect(p.locator('.dc-metrics')).to_contain_text('8.60万')
    assert client.get('/api/alerts/'+row['alert_id']).json()['alert']['status']=='resolved'
    action(p,'tab-done')
    expect(p.locator('.dc-item').first).to_contain_text('已续约')
    action(p,'record')
    expect(p.locator('#dcModal')).to_contain_text('已消警')
    action(p,'close')
    action(p,'impact')
    sample=download(p,'#dcModal a[download]')
    assert '已续约' in sample and row['name'] not in sample
    action(p,'close')
    action(p,'tab-high')
    expect(p.locator('[data-do="tab-high"].on')).to_be_visible()
    action(p,'dispatch')
    ok=click_request(p,'#dcModal .dc-main','/dispatch')
    assert 0 < ok['assigned'] <= 6
    expect(p.locator('[data-do="tab-assigned"].on')).to_be_visible()


@case
def remote_receipt(p):
    item=next(x for x in client.get('/api/retention?size=20').json()['items'] if not x['seq'] and x['risk']=='prepaid_expire')
    action(p,'search')
    p.locator('#dcSearch input').fill(item['account'])
    p.locator('#dcSearch input').press('Enter')
    expect(p.locator('.dc-item')).to_have_count(1)
    action(p,'assign')
    action(p,'send')
    link=p.locator('#dcQr a').get_attribute('href')
    assert item['task'] in link
    mobile=p.context.browser.new_page(viewport={'width':390,'height':844},has_touch=True,is_mobile=True)
    try:
        mobile.goto(base+'/m?'+link.split('?')[1])
        mobile.locator('#mvForm select[name=outcome]').select_option('renewed')
        mobile.locator('#mvForm input[name=amount]').fill('30000')
        mobile.locator('#mvForm input[name=resolve]').check()
        mobile.locator('#mvForm .mv-submit').click()
        expect(mobile.locator('#mvDialog')).not_to_be_visible(timeout=8000)
        expect(p.locator('#dcModal')).not_to_be_visible(timeout=10000)
        expect(p.locator('.dc-stream')).to_contain_text('已续约 · H5')
        expect(p.locator('.pt-result')).to_contain_text('30,000')
        expect(p.locator('.pt-result')).to_contain_text('已消警')
        expect(p.locator('.dc-person')).to_contain_text(item['name'].replace('_',' · '))
        assert client.get('/api/alerts/'+item['alert_id']).json()['alert']['status']=='resolved'
    finally:
        mobile.close()


@case
def integration_settings(p):
    nav(p,'settings')
    assert '运营商账户ID' in download(p,'a[href*="contacts-template"]')
    for scenario in ['normal_25th','captcha_blocked']:
        job=click_request(p,f'button[onclick*="{scenario}"]','trigger-auto-demo')
        expect(p.locator('#ingestJobsList')).to_contain_text(job['message'])
    p.locator('button[onclick*="loadAuditLogs"]').click()
    expect(p.locator('#auditLogsList')).not_to_be_empty()
    r=click_request(p,'#whTestBtn','/webhook/test')
    assert not r['dispatched']
    expect(p.locator('#whH5Base')).to_have_value(base)
    p.locator('#whEnabled').check()
    p.locator('#whUrl').fill(hook_url+'/reject')
    click_request(p,'#webhookForm button[type=submit]','/webhook','PUT')
    assert not click_request(p,'#whTestBtn','/webhook/test')['dispatched']
    p.locator('#whUrl').fill(hook_url)
    p.locator('#whH5Base').fill(base)
    try:
        for provider in ['wecom','feishu','dingtalk','auto']:
            p.locator('#whProvider').select_option(provider)
            click_request(p,'#webhookForm button[type=submit]','/webhook','PUT')
            r=click_request(p,'#whTestBtn','/webhook/test')
            assert r['dispatched'] and (base+'/m').encode() in received[-1], r
        workspace(p,'prepaid')
        p.locator('#wsTableBody .data-row').filter(has_text='待提醒').first.click()
        expect(p.locator('#drwStatusBadge')).not_to_be_empty()
        p.locator('#drwChannelSelect').select_option('wecom')
        sent=click_request(p,'#drwSendNotifBtn','/notifications/send')
        assert sent['webhook']['dispatched'] and b'?alert_id=' in received[-1],sent
        p.keyboard.press('Escape')
        nav(p,'settings')
        expect(p.locator('#whEnabled')).to_be_checked()
        p.locator('#whEnabled').uncheck()
        click_request(p,'#webhookForm button[type=submit]','/webhook','PUT')
    finally:
        client.put('/api/webhook',json={'enabled':False})


@case
def rules_form(p):
    nav(p,'settings')
    f=p.locator('#rulesForm')
    expect(f.locator('[name=prepaid_skip_auto_renew]')).to_be_disabled()
    f.locator('[name=prepaid_second_days]').fill('16')
    click_request(p,'#rulesForm button[type=submit]','/rules','PUT',422)
    expect(p.locator('#toastContainer')).to_contain_text('二次提醒天数')
    expect(f.locator('[name=prepaid_second_days]')).to_have_value('3')
    f.locator('[name=recovery_rate_pct]').fill('0')
    f.locator('[name=postpaid_threshold_pct]').fill('94')
    click_request(p,'#rulesForm button[type=submit]','/rules','PUT')
    expect(p.locator('#kpiThresholdLabel')).to_have_text('94%')
    expect(p.locator('#roiSliderVal')).to_have_text('0%')
    workspace(p,'postpaid')
    with p.expect_response(lambda r:r.request.method=='PUT' and r.url.endswith('/rules'),timeout=12000):
        p.locator('#liveThresholdSlider').press('ArrowRight')
        p.locator('#liveThresholdSlider').press('ArrowRight')
    expect(p.locator('#liveThresholdVal')).to_have_text('95%')
    nav(p,'settings')
    f.locator('[name=recovery_rate_pct]').fill('45')
    click_request(p,'#rulesForm button[type=submit]','/rules','PUT')


@case
def account_lookup(p):
    alert=client.get('/api/alerts?stage_tag=actionable&page_size=1').json()['items'][0]
    workspace(p,'customers')
    with p.expect_response(lambda r: '/api/customers?' in r.url and 'search=' in r.url):
        p.locator('#wsSearchInput').fill(alert['account_id'])
    expect(p.locator('#wsTableBody')).to_contain_text(alert['customer_name'])
    expect(p.locator('#wsTableBody .data-row')).to_have_count(1)
    nav(p,'overview')
    p.locator('[onclick*="openWorkspaceTab"][onclick*="prepaid"]').click()
    expect(p.locator('#wsSearchInput')).to_have_value('')
    expect(p.locator('#wsTableBody .data-row')).to_have_count(15)


@case
def errors_and_retry(p):
    p.keyboard.press('Control+k')
    expect(p.locator('#tcPanel')).to_be_visible()
    p.locator('#aiQueryInput').press('Enter')
    expect(p.locator('#aiQueryResult')).to_contain_text('请输入问题')
    p.locator('#aiQueryInput').fill('测'*501)
    p.locator('#aiQueryInput').press('Enter')
    expect(p.locator('#aiQueryResult')).to_contain_text('500')
    p.route('**/api/ai/query',lambda route:route.abort(),times=1)
    p.locator('#tcClear').click()
    p.locator('.ai-chip').first.click()
    expect(p.locator('#aiQueryResult')).to_contain_text('暂时查不到记录')
    p.locator('#aiQueryResult [data-question]').last.click()
    expect(p.locator('#aiQueryResult [data-task]').first).to_be_visible()
    p.keyboard.press('Escape')
    p.route('**/api/alerts?**',lambda route:route.abort(),times=1)
    nav(p,'workspace')
    expect(p.locator('#wsTableBody')).to_contain_text('列表读取失败')
    p.locator('[data-ws=prepaid]').click()
    expect(p.locator('#wsTableBody .data-row').first).to_be_visible()
    p.route('**/ai-advice',lambda route:route.abort(),times=1)
    p.locator('#wsTableBody .data-row').first.click()
    p.locator('#drwGenAiBtn').click()
    expect(p.locator('#drwAiContent')).to_contain_text('方案暂不可用')
    p.locator('#drwGenAiBtn').click()
    expect(p.locator('#aiTabsBar')).to_be_visible()


@case
def import_and_merge(p):
    nav(p,'settings')
    file=p.locator('#fileUploadInput')
    file.set_input_files({'name':'bad.csv','mimeType':'text/csv','buffer':b'bad\nabc\n'})
    expect(p.locator('#confirmUploadBtn')).to_be_enabled()
    click_request(p,'#confirmUploadBtn','/ingest/upload',expected=422)
    expect(p.locator('#toastContainer')).to_contain_text('导入失败')
    data='ICCID,运营商账户ID,套餐到期日,续约模式,客户经理,周期累计用量(MB)\n8986000000000000001,ACC_0001,2026-07-28,到期停用,模拟经理甲,0\n8986000000000000002,ACC_0002,2026-07-28,自动续约,模拟经理乙,20\n'
    file.set_input_files({'name':'demo.csv','mimeType':'text/csv','buffer':data.encode('gb18030')})
    expect(p.locator('select[data-mk=iccid]')).to_have_value('ICCID')
    p.locator('select[data-mk=account_id]').select_option('运营商账户ID')
    result=click_request(p,'#confirmUploadBtn','/ingest/upload')
    assert result['card_count']==2, result
    expect(p.locator('#uploadQualityReport')).to_contain_text('成功入库 2 张卡')
    mapping='运营商账户ID,客户经理,所属行业\nACC_0001,归属经理甲,工业网关\n'
    p.locator('#contactsFileInput').set_input_files({'name':'owner.csv','mimeType':'text/csv','buffer':mapping.encode('utf-8-sig')})
    expect(p.locator('#contactsMergeReport')).to_contain_text('精准关联 1 个账户')
    nav(p,'overview')
    expect(p.locator('#kpiTotalCards')).to_have_text('2')
    expect(p.locator('#kpiAutoRenewSkipped')).to_have_text('1')
    expect(p.locator('#kpiPrepaidAccounts')).to_have_text('1')
    expect(p.locator('#dcDetail')).to_contain_text('未接入历史账单和工单')
    action(p,'pane-trend')
    expect(p.locator('#dcDetail')).to_contain_text('未生成模拟趋势')
    expect(p.locator('.dc-list')).to_contain_text('归属经理甲')


@case
def simulations(p):
    nav(p,'settings')
    for n in [10000,50000,100000,200000,500000]:
        selector=f'#view-settings button[onclick="App.runSimulate({n})"]'
        r=click_request(p,selector,'/api/ingest/simulate')
        expect(p.locator('#scanOverlay')).to_be_hidden(timeout=10000)
        expect(p.locator('#lastBenchmarkBox')).to_contain_text(f'{n:,} 张卡')
        expect(p.locator('#kpiTotalCards')).to_have_text(f'{n:,}')
        assert r['card_count']==n
    nav(p,'overview')
    r=click_request(p,'#quickSimulateBtn','/api/ingest/simulate')
    expect(p.locator('#scanOverlay')).to_be_hidden(timeout=10000)
    expect(p.locator('.dc-metrics')).to_contain_text('500,000')
    print('500k scan and total ms',r['calc_ms'],r['total_ms'],flush=True)


def run():
    global base, port, client, hook_url
    import traceback
    with tempfile.TemporaryDirectory() as temp, socket.socket() as listener, \
         ThreadingHTTPServer(('127.0.0.1', 0), Receiver) as receiver:
        listener.bind(('127.0.0.1',0))
        port = listener.getsockname()[1]
        base = f'http://127.0.0.1:{port}'
        hook_url = f'http://127.0.0.1:{receiver.server_port}/hook'
        os.environ.update(TONGTONG_LIVE_ORIGIN='https://mobile-demo.uua2a.ai',TONGTONG_CLOUD_ORIGIN='https://cloud.example.invalid',TONGTONG_MODEL_ENV='',LLM_API_KEY='',OFFLINE_FALLBACK='true',DEMO_PORT=str(port),DEMO_500K='0',NO_PROXY='127.0.0.1,localhost')
        from backend import db
        db.DB=Path(temp)/'pc.db'
        from backend import app
        server=uvicorn.Server(uvicorn.Config(app.app,log_level='warning',access_log=False))
        thread=threading.Thread(target=server.run,kwargs={'sockets':[listener]},daemon=True)
        thread.start()
        threading.Thread(target=receiver.serve_forever,daemon=True).start()
        for _ in range(250):
            if server.started:
                break
            time.sleep(.1)
        assert server.started
        fails=[]
        try:
            with httpx.Client(base_url=base,trust_env=False,timeout=40) as client, sync_playwright() as pw, \
                    patch.object(app._tunnel,'start') as start, patch.object(app._tunnel,'current_url') as origin:
                origin.return_value=''
                start.side_effect=lambda **kw: setattr(origin,'return_value','https://mobile.invalid')
                with patch.object(app._tunnel,'stop',side_effect=lambda **kw:setattr(origin,'return_value','')):
                    b=pw.chromium.launch(channel=os.getenv('PC_BROWSER','chrome'),headless=True)
                    for test in CASES:
                        if len(sys.argv)>1 and test.__name__ not in sys.argv[1:]:
                            continue
                        p=b.new_page(viewport={'width':1366,'height':810})
                        p.set_default_timeout(5000)
                        errors=[]
                        p.on('pageerror',lambda e:errors.append(str(e)))
                        p.on('response',lambda r:errors.append((r.status,r.url)) if r.status>=500 else None)
                        try:
                            overview(p)
                            test(p)
                            assert not errors,errors
                            print('PASS',test.__name__,flush=True)
                        except Exception as exc:
                            fails.append(test.__name__)
                            print('FAIL',test.__name__,traceback.extract_tb(exc.__traceback__)[-1],str(exc)[:550],errors,flush=True)
                        finally:
                            p.close()
                    b.close()
        finally:
            server.should_exit=True
            thread.join(timeout=10)
            receiver.shutdown()
            db.close_reader()
        print('Failed:',fails)
        return int(bool(fails))


if __name__ == '__main__':
    sys.exit(run())
