/**
 * dsh-remote-anynet — 地址选择接口与引导页
 *
 * 这里注册的都是全新路径（/api/remote-anynet/* 与 /remote-anynet），
 * 与上游既有的 /api/remote-mobile/* 不冲突，可以直接走官方的
 * ctx.webServer.register()，不需要碰响应层。
 *
 * 【可达性】本模块的路径不在门禁的白名单里，因此：
 *   - 本机回环访问：门禁无条件放行（这正是挑选/固定地址的场景）；
 *   - 异地访问：需先通过 /auth 配对，之后携带 Cookie 即可。
 * 这是刻意的姿态 —— 不新增任何未认证的对外入口。
 */

import {
	invalidateResolveCache,
	matchPresetsByIp,
	normalizeCidrList,
	OVERLAY_PRESETS,
	pickAdvertisedAddress,
	presetCidrs,
	resolveOverlayCidrs,
} from '../nets.js';
import { getAllNetworkIps, getLocalLanIp, getLocalMdnsHostname } from '../auth/overlay.js';
import { buildPingPayload, describeLocalInstance, DSH_SERVICE_TYPE, listSubnetCandidates, scanSubnet } from '../discovery.js';

/** 请求体上限：配置项都是小 JSON，超出直接拒绝，避免内存放大。 */
const MAX_BODY_BYTES = 64 * 1024;

/** 插件版本（与 package.json 保持同步）。 */
export const VERSION = '1.3.2';

/** 合法的 prefer 取值。 */
export const PREFER_VALUES = ['auto', 'custom', 'lan', 'public', 'hostname', ...OVERLAY_PRESETS.map((p) => p.id)];

/** 统一 JSON 响应。 */
function json(res, status, data) {
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-cache, no-store, must-revalidate',
	});
	res.end(JSON.stringify(data));
}

/** 读取并解析 JSON 请求体（带大小上限）。 */
async function readJsonBody(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > MAX_BODY_BYTES) throw new Error('请求体过大');
		chunks.push(chunk);
	}
	if (!chunks.length) return {};
	const text = Buffer.concat(chunks).toString('utf8').trim();
	return text ? JSON.parse(text) : {};
}

/** 从 store 的 options 里取出与地址选择相关的部分。 */
function addressOptions(store) {
	const opts = store.getOptions() || {};
	return {
		prefer: typeof opts.prefer === 'string' && PREFER_VALUES.includes(opts.prefer) ? opts.prefer : 'auto',
		pinnedAddress: typeof opts.pinnedAddress === 'string' ? opts.pinnedAddress : '',
		customCidrs: normalizeCidrList(opts.customCidrs).ok,
		overlayCidrs: normalizeCidrList(opts.overlayCidrs).ok,
	};
}

/** 组装完整的地址状态（引导页与 /api/remote-anynet/status 共用）。 */
export function buildAddressStatus(store, lanListeners) {
	const opts = addressOptions(store);
	// 稳定主机名（mDNS）：prefer=hostname 时它就是对外播发的地址。
	// 把它一并传给选址器，否则 pickAdvertisedAddress 拿不到主机名会回落 auto。
	const localHostname = getLocalMdnsHostname();
	// probePeers: 只在展示路径开隧道存活探测 —— 避免把"网卡在但隧道不通"的
	// 死地址播发出去（EasyTier 实测会出现这种状态）。门禁请求路径不碰它。
	const picked = pickAdvertisedAddress({ ...opts, localHostname, probePeers: true });
	const live = store.getOptions() || {};

	return {
		success: true,
		plugin: 'dsh-remote-anynet',
		version: VERSION,
		enabled: true,
		prefer: opts.prefer,
		pinnedAddress: opts.pinnedAddress,
		customCidrs: opts.customCidrs,
		overlayCidrs: opts.overlayCidrs,
		allowOverlay: Boolean(live.allowOverlay),
		allowLan: Boolean(live.allowLan),
		mdnsAdvertise: live.mdnsAdvertise !== false,
		// 稳定的 mDNS 主机名：二维码/链接可以用它代替会变的 IP，origin 不变则凭据存活
		localHostname,
		hostnameAvailable: Boolean(localHostname),
		mdnsServiceType: `${DSH_SERVICE_TYPE}.local`,
		address: picked.address,
		via: picked.via,
		reason: picked.reason,
		// 额外监听面：手机能连与否取决于这里，出问题时先看它
		lanListen: lanListeners?.getState?.() || { enabled: false, port: 0, listeners: [], failures: [] },
		lanAddress: getLocalLanIp(),
		candidates: picked.candidates.map((c) => ({
			name: c.name,
			address: c.address,
			onlinkCidr: c.onlinkCidr,
			peer: c.peer,
			// 对端是否存活：null=未探测，true/false=探测结果。
			// 界面据此把"网卡在但隧道不通"标成不可用，而不是当成可用地址展示。
			peerAlive: c.peerAlive ?? null,
			virtual: c.virtual,
			physical: c.physical,
			presets: c.presets,
			score: c.score,
			reasons: c.reasons,
			eligible: c.eligible,
			selected: c.address === picked.address,
		})),
		networkIps: getAllNetworkIps(),
		effectiveOverlayCidrs: resolveOverlayCidrs({ ...opts, overlayCidrs: opts.overlayCidrs }),
		presets: OVERLAY_PRESETS.map((p) => ({
			id: p.id,
			label: p.label,
			cidrs: p.cidrs,
			note: p.note,
		})),
	};
}

/** 引导页：自包含单文件页面，数据在浏览器端从本模块的接口拉取。 */
function guidePageHtml() {
	return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>远程接入地址 · dsh-remote-anynet</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;padding:20px;background:#0f1115;color:#e6e8eb;
  font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
main{max-width:840px;margin:0 auto}
h1{font-size:19px;margin:0 0 4px}
h2{font-size:14px;margin:26px 0 10px;color:#9aa4b2;font-weight:600;letter-spacing:.02em}
.sub{color:#8b95a3;font-size:12.5px;margin-bottom:18px}
.card{background:#171a20;border:1px solid #262b34;border-radius:10px;padding:14px 16px;margin-bottom:10px}
.hero{background:linear-gradient(180deg,#1b2130,#171a20);border-color:#2b3648}
.addr{font:600 24px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;color:#7dd3fc;word-break:break-all}
.reason{color:#8b95a3;font-size:12.5px;margin-top:6px}
.row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.row+.row{margin-top:8px}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
button{background:#2a3038;color:#e6e8eb;border:1px solid #39404b;border-radius:7px;
  padding:6px 11px;font-size:12.5px;cursor:pointer;white-space:nowrap}
button:hover{background:#333a44}
button.primary{background:#2563eb;border-color:#2563eb;color:#fff}
button.primary:hover{background:#1d4ed8}
select,input[type=text]{background:#0f1115;color:#e6e8eb;border:1px solid #39404b;
  border-radius:7px;padding:6px 9px;font-size:12.5px;font-family:inherit}
input[type=text]{flex:1;min-width:150px}
label.sw{display:inline-flex;align-items:center;gap:7px;cursor:pointer;font-size:12.5px}
.badge{display:inline-block;padding:1px 7px;border-radius:20px;font-size:11px;
  background:#23303f;color:#8ec5ff;border:1px solid #2f4358;margin-right:4px}
.badge.g{background:#1d3328;color:#86efac;border-color:#2a4a37}
.badge.o{background:#33291d;color:#fdba74;border-color:#4a3a26}
.badge.r{background:#3a2124;color:#fca5a5;border-color:#552e33}
.dim{color:#7c8695;font-size:12px}
code{background:#0f1115;border:1px solid #262b34;border-radius:5px;padding:1px 5px;
  font-family:ui-monospace,Menlo,monospace;font-size:12px}
.err{background:#3a2124;border:1px solid #552e33;color:#fca5a5;border-radius:8px;padding:10px 12px}
table{width:100%;border-collapse:collapse;font-size:12.5px}
th,td{text-align:left;padding:7px 8px;border-bottom:1px solid #22262e;vertical-align:top}
th{color:#8b95a3;font-weight:600;font-size:11.5px;text-transform:uppercase;letter-spacing:.03em}
tr.sel td{background:#15251c}
.toast{position:fixed;left:50%;transform:translateX(-50%);bottom:24px;background:#1d3328;
  border:1px solid #2a4a37;color:#86efac;padding:8px 16px;border-radius:8px;font-size:12.5px;
  opacity:0;transition:opacity .2s;pointer-events:none}
.toast.on{opacity:1}
</style>
</head>
<body>
<main>
  <h1>远程接入地址</h1>
  <div class="sub">决定 DSH 对外播发哪个地址（二维码 / 复制链接都取自它）。<strong>建议在本机浏览器打开</strong>。</div>
  <div id="root"><div class="card dim">加载中…</div></div>
</main>
<div class="toast" id="toast"></div>
<script>
const $ = (s, c) => (c || document).querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

let S = null;
let toastTimer = null;
function toast(msg){
  const el = $('#toast'); el.textContent = msg; el.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), 1800);
}
async function jget(u){ const r = await fetch(u, {headers:{Accept:'application/json'}}); return r.json(); }
async function jpost(u, b){
  const r = await fetch(u, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})});
  return r.json();
}

function render(){
  const st = S;
  const port = location.port || '3080';
  const link = st.address ? ('http://' + st.address + ':' + port + '/auth') : '';

  const candRows = (st.candidates || []).map(c => {
    const badges = []
      .concat((c.presets || []).map(p => '<span class="badge g">' + esc(p) + '</span>'))
      .concat(c.virtual ? ['<span class="badge">隧道网卡</span>'] : [])
      .concat(c.physical ? ['<span class="badge o">物理网卡</span>'] : [])
      .concat(c.eligible ? [] : ['<span class="badge r">不可用</span>'])
      .join('');
    return '<tr class="' + (c.selected ? 'sel' : '') + '">'
      + '<td class="mono">' + esc(c.name) + '</td>'
      + '<td class="mono">' + esc(c.address) + '</td>'
      + '<td>' + badges + '<div class="dim">' + esc((c.reasons || []).join('；')) + '</div></td>'
      + '<td>' + (c.selected ? '<span class="badge g">当前播发</span>'
          : '<button data-pin="' + esc(c.address) + '">固定</button>') + '</td></tr>';
  }).join('');

  const preferOpts = [['auto','自动（按分值）'],['hostname','主机名（稳定，IP 变了也不用重扫）'],
      ['easytier','EasyTier'],['openvpn','OpenVPN'],
      ['wireguard','WireGuard'],['zerotier','ZeroTier'],['netbird','NetBird'],
      ['custom','仅自定义网段'],['lan','仅局域网'],['public','仅公网地址']]
    .map(([v,l]) => '<option value="' + v + '"' + (st.prefer === v ? ' selected' : '') + '>' + l + '</option>').join('');

  $('#root').innerHTML = \`
  <div class="card hero">
    <div class="dim">当前对外播发地址</div>
    <div class="addr">\${esc(st.address || '（未找到可用地址）')}</div>
    <div class="reason">\${esc(st.reason || '')} · 来源：\${esc(st.via)}\${st.pinnedAddress ? ' · 已固定' : ''}</div>
    <div class="row" style="margin-top:12px">
      <input type="text" id="link" readonly value="\${esc(link)}">
      <button class="primary" id="copy">复制地址</button>
      <button id="openUpstream">打开插件设置页</button>
    </div>
    <div class="dim" style="margin-top:8px">二维码在「设置 → 远程与移动端 → 访问」里，它渲染的就是上面这个地址。</div>
  </div>
    <div class="dim" style="margin-top:8px">\${st.localHostname ? '稳定主机名：<code>' + esc(st.localHostname) + '</code>（IP 变了它不变，已配对设备无需重扫）' : '未取到本机 mDNS 主机名'}</div>

  <h2>播发策略</h2>
  <div class="card">
    <div class="row">
      <span style="min-width:76px">优先级</span>
      <select id="prefer">\${preferOpts}</select>
      <span class="dim">自动＝按网卡名 / 网段 / 对端提示综合判定</span>
    </div>
    <div class="row">
      <span style="min-width:76px">固定地址</span>
      <input type="text" id="pinned" placeholder="留空＝自动（例：10.126.126.11）" value="\${esc(st.pinnedAddress)}">
    </div>
    <div class="row">
      <span style="min-width:76px">自定义网段</span>
      <input type="text" id="cidrs" placeholder="逗号分隔，例：10.126.0.0/16, 10.8.0.0/24" value="\${esc((st.customCidrs || []).join(', '))}">
    </div>
    <div class="row">
      <button class="primary" id="save">保存</button>
      <button id="reset">恢复默认</button>
    </div>
  </div>

  <h2>本机候选地址</h2>
  <div class="card" style="padding:4px 6px">
    <table><thead><tr><th>网卡</th><th>地址</th><th>判定</th><th>操作</th></tr></thead>
    <tbody>\${candRows || '<tr><td colspan="4" class="dim">无候选</td></tr>'}</tbody></table>
  </div>
  <h2>局域网自动发现</h2>
  <div class="card">
    <div class="row">
      <label class="sw"><input type="checkbox" id="mdnsAdvertise"\${st.mdnsAdvertise !== false ? ' checked' : ''}>广播本机为 <code>\${esc(st.mdnsServiceType || '_dsh._tcp.local')}</code></label>
      <span class="dim">同局域网设备可自动浏览到本机</span>
    </div>
    <div class="row" style="margin-top:8px">
      <button id="scan">扫描局域网实例</button>
      <span class="dim" id="scanHint">在当前网段内查找 DSH 实例（适用于手机不支持 .local 解析的情况）</span>
    </div>
    <div id="scanResult" style="margin-top:8px"></div>
  </div>

  <h2>对外可达监听</h2>
  <div class="card">
    <div class="row">
      <label class="sw"><input type="checkbox" id="lanListen"\${st.lanListen && st.lanListen.enabled ? ' checked' : ''}>在局域网与虚拟网卡上追加监听</label>
      <span class="dim">不勾选时只有本机回环能连，手机连不上</span>
    </div>
    <div class="dim" style="margin-top:8px">
      已监听：<code>\${esc((((st.lanListen || {}).listeners) || []).map(l => 'http://' + l.address + ':' + st.lanListen.port).join('  ') || '（无）')}</code>
      \${(((st.lanListen || {}).failures) || []).length ? '<br>绑定失败：<code>' + esc(st.lanListen.failures.map(f => f.address + ' (' + f.code + ')').join(', ')) + '</code>' : ''}
    </div>
  </div>

  <h2>虚拟网免密直连</h2>
  <div class="card">
    <div class="row">
      <label class="sw">上游开关：<strong>\${st.allowOverlay ? '已开启' : '已关闭'}</strong></label>
      <span class="dim">在「设置 → 远程与移动端 → 访问」里切换</span>
    </div>
    <div class="row">
      <span style="min-width:76px">放行网段</span>
      <input type="text" id="overlayCidrs" placeholder="留空＝自动用当前地址所属的预设网段" value="\${esc((st.overlayCidrs || []).join(', '))}">
    </div>
    <div class="dim" style="margin-top:8px">
      实际放行：<code>\${esc((st.effectiveOverlayCidrs || []).join(', ') || '（空，不会放行任何来源）')}</code><br>
      留空时会自动收窄到当前地址所属的虚拟网段（例如播发 10.126.126.11 就只放行 10.126.0.0/16），
      不像"局域网免密"那样一次放开整片 RFC1918。
    </div>
  </div>

  <h2>全部网卡</h2>
  <div class="card" style="padding:4px 6px">
    <table><thead><tr><th>网卡</th><th>IP</th><th>直连网段</th><th>归属</th></tr></thead><tbody>
    \${(st.networkIps || []).map(n => '<tr><td class="mono">' + esc(n.name) + '</td><td class="mono">' + esc(n.ip)
      + '</td><td class="mono dim">' + esc(n.onlinkCidr || '—') + '</td><td class="dim">'
      + esc((n.presets || []).join(', ') || (n.physical ? '物理局域网' : '未知')) + '</td></tr>').join('')}
    </tbody></table>
  </div>
  \`;

  $('#copy').onclick = () => { const i = $('#link'); i.select(); navigator.clipboard?.writeText(i.value).catch(()=>{}); toast('已复制'); };
  $('#openUpstream').onclick = () => toast('在 DSH 里打开：设置 → 远程与移动端');
  document.querySelectorAll('[data-pin]').forEach(b => {
    b.onclick = async () => { await jpost('/api/remote-anynet/config', { pinnedAddress: b.dataset.pin }); await load(); toast('已固定 ' + b.dataset.pin); };
  });
  $('#scan').onclick = async () => {
    const btn = $('#scan'); btn.disabled = true;
    $('#scanHint').textContent = '正在扫描当前网段…';
    try {
      const r = await jget('/api/remote-anynet/discover');
      const list = (r && r.instances) || [];
      $('#scanResult').innerHTML = list.length
        ? list.map(i => '<div class="row" style="margin-top:6px"><code>http://' + esc(i.host) + ':' + esc(i.port) + '</code>'
            + (i.hostname ? '<span class="dim">' + esc(i.hostname) + '</span>' : '')
            + '<span class="dim">v' + esc(i.version || '?') + '</span></div>').join('')
        : '<div class="dim">未发现其他实例。</div>';
      $('#scanHint').textContent = list.length ? ('找到 ' + list.length + ' 个实例') : '当前网段内未发现其他 DSH 实例';
    } catch (e) {
      $('#scanHint').textContent = '扫描失败：' + esc(e && e.message || e);
    } finally { btn.disabled = false; }
  };
  $('#save').onclick = async () => {
    await jpost('/api/remote-anynet/config', {
      prefer: $('#prefer').value,
      pinnedAddress: $('#pinned').value.trim(),
      customCidrs: $('#cidrs').value.split(',').map(s => s.trim()).filter(Boolean),
      overlayCidrs: $('#overlayCidrs').value.split(',').map(s => s.trim()).filter(Boolean),
      mdnsAdvertise: $('#mdnsAdvertise').checked,
      lanListen: $('#lanListen').checked,
    });
    await load(); toast('已保存');
  };
  $('#reset').onclick = async () => { await jpost('/api/remote-anynet/reset', {}); await load(); toast('已恢复默认'); };
}

async function load(){
  try { S = await jget('/api/remote-anynet/status'); render(); }
  catch (e) { $('#root').innerHTML = '<div class="err">加载失败：' + esc(e?.message || e) + '</div>'; }
}

load();
setInterval(load, 15000);
</script>
</body>
</html>`;
}

/**
 * 构造本模块的路由列表。
 * @param {object} deps { store }
 */
export function createAnyNetRoutes({ store, lanListeners, advertiser, hostPort }) {
	return [
		{
			kind: 'exact',
			method: 'GET',
			path: '/api/remote-anynet/ping',
			handler: (_req, res) => {
				// 公开探测端点：只回实例名/版本等非敏感信息，供局域网扫描识别实例。
				// 真正的访问仍需过门禁（配对码 / 长期密码 / 虚拟网免密）。
				//
				// 这里必须发 CORS 头：手机浏览器里的 JS 要去扫同网段的其它 IP，
				// 那是跨源请求，没有 Access-Control-Allow-Origin 就会被浏览器拦掉。
				// 只回非敏感信息，且不携带任何凭据，因此放开跨域读取是安全的。
				res.setHeader('Access-Control-Allow-Origin', '*');
				res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
				res.setHeader('Access-Control-Max-Age', '600');
				const localHostname = getLocalMdnsHostname();
				json(res, 200, {
					...buildPingPayload(VERSION),
					hostname: localHostname,
				});
			},
		},
		{
			kind: 'exact',
			method: 'GET',
			path: '/api/remote-anynet/discover',
			handler: async (_req, res) => {
				// 扫描当前局域网网段，找出其它 DSH 实例。
				// 扫描在服务端发起（浏览器无法直接访问局域网其它主机）。
				// 返回的只是实例地址与版本，不含任何凭据。
				try {
					const scanPort = Number(hostPort) || 3080;
					const lanIp = getLocalLanIp();
					if (!lanIp) {
						return json(res, 200, { success: false, reason: '未找到局域网地址，无法扫描', instances: [] });
					}
					const candidates = listSubnetCandidates(lanIp);
					const found = await scanSubnet({ candidates, port: scanPort });
					json(res, 200, {
						success: true,
						scannedSubnet: lanIp.split('.').slice(0, 3).join('.') + '.0/24',
						instances: found.map((item) => ({
							host: item.ip,
							port: item.port,
							hostname: item.payload?.hostname || '',
							version: item.payload?.version || '',
						})),
					});
				} catch (error) {
					json(res, 500, { success: false, reason: error?.message || String(error), instances: [] });
				}
			},
		},
		{
			kind: 'exact',
			method: 'GET',
			path: '/api/remote-anynet/status',
			handler: (_req, res) => {
				try {
					json(res, 200, buildAddressStatus(store, lanListeners));
				} catch (error) {
					json(res, 500, { success: false, reason: error?.message || String(error) });
				}
			},
		},
		{
			kind: 'exact',
			method: 'POST',
			path: '/api/remote-anynet/config',
			handler: async (req, res) => {
				try {
					const body = await readJsonBody(req);
					const patch = {};

					if (typeof body.prefer === 'string') {
						patch.prefer = PREFER_VALUES.includes(body.prefer) ? body.prefer : 'auto';
					}
					if ('pinnedAddress' in body) {
						const raw = typeof body.pinnedAddress === 'string' ? body.pinnedAddress.trim() : '';
						// 只接受合法 IPv4；其余归为"不固定"，避免脏值落盘
						patch.pinnedAddress = /^\d{1,3}(\.\d{1,3}){3}$/.test(raw) ? raw : '';
					}
					if ('customCidrs' in body) patch.customCidrs = normalizeCidrList(body.customCidrs).ok;
					if ('overlayCidrs' in body) patch.overlayCidrs = normalizeCidrList(body.overlayCidrs).ok;
					if (typeof body.allowOverlay === 'boolean') patch.allowOverlay = body.allowOverlay;
					if (typeof body.lanListen === 'boolean') patch.lanListen = body.lanListen;
					if (typeof body.mdnsAdvertise === 'boolean') patch.mdnsAdvertise = body.mdnsAdvertise;

					if (patch.pinnedAddress && !patch.pinnedAddress.split('.').every((p) => Number(p) <= 255)) {
						patch.pinnedAddress = '';
					}

					store.updateOptions(patch);
					// 配置变了，探测缓存必须立刻失效，否则界面要等 TTL 才更新
					invalidateResolveCache();
					// 开关变了要立刻重扫：开→马上绑，关→马上撤，不让用户重启
					lanListeners?.rescan?.();
					// 广播开关变了要立刻生效：开→马上广播，关→马上停
					if (typeof patch.mdnsAdvertise === 'boolean') {
						advertiser?.setEnabled?.(patch.mdnsAdvertise);
					}

					json(res, 200, { success: true, changed: Object.keys(patch), ...buildAddressStatus(store, lanListeners) });
				} catch (error) {
					json(res, 400, { success: false, reason: error?.message || String(error) });
				}
			},
		},
		{
			kind: 'exact',
			method: 'POST',
			path: '/api/remote-anynet/reset',
			handler: (_req, res) => {
				try {
					store.updateOptions({ prefer: 'auto', pinnedAddress: '', customCidrs: [], overlayCidrs: [] });
					invalidateResolveCache();
					json(res, 200, buildAddressStatus(store, lanListeners));
				} catch (error) {
					json(res, 500, { success: false, reason: error?.message || String(error) });
				}
			},
		},
		{
			kind: 'exact',
			method: 'GET',
			path: '/remote-anynet',
			handler: (_req, res) => {
				res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
				res.end(guidePageHtml());
			},
		},
	];
}
