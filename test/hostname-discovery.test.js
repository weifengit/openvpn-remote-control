/**
 * 稳定主机名（mDNS）与局域网自动发现的测试
 *
 * 背景：二维码里写死的是 IP，而浏览器 Cookie / localStorage 按 origin 隔离。
 * IP 一变 → origin 变 → 已配对设备的凭据不再被发送 → 只能重新扫码。
 * 稳定主机名（<机器名>.local）让 origin 不变，IP 变化不再影响已配对设备。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	deriveHostnameLabel,
	extractHostnameLabel,
	getLocalHostname,
	isValidHostnameLabel,
} from '../lib/auth/hostname.js';
import {
	buildPingPayload,
	decodeChunkedBody,
	isAnyNetPing,
	listSubnetCandidates,
	resolveAdvertiserCommand,
} from '../lib/discovery.js';
import { invalidateResolveCache, pickAdvertisedAddress } from '../lib/nets.js';

/* ------------------------------------------------------------------ *
 * 主机名推导
 * ------------------------------------------------------------------ */

test('deriveHostnameLabel：macOS 的 os.hostname() 已带 .local，不应拼成 .local.local', () => {
	assert.equal(deriveHostnameLabel('sonomadeMacBook-Pro.local'), 'sonomadeMacBook-Pro');
	assert.equal(getLocalHostname('sonomadeMacBook-Pro.local'), 'sonomadeMacBook-Pro.local');
});

test('deriveHostnameLabel：Linux/Windows 的裸机器名补上 .local', () => {
	assert.equal(deriveHostnameLabel('my-box'), 'my-box');
	assert.equal(getLocalHostname('my-box'), 'my-box.local');
});

test('deriveHostnameLabel：空值与非法字符一律返回空串（不得把脏值拼进 URL 或 Host 头）', () => {
	assert.equal(deriveHostnameLabel(''), '');
	assert.equal(deriveHostnameLabel('   '), '');
	assert.equal(deriveHostnameLabel(undefined), '');
	assert.equal(deriveHostnameLabel('has space'), '');
	assert.equal(deriveHostnameLabel('evil/../x'), '');
	assert.equal(deriveHostnameLabel('-leading-hyphen'), '');
	assert.equal(deriveHostnameLabel('trailing-hyphen-'), '');
	assert.equal(deriveHostnameLabel('a'.repeat(64)), '');
});

test('isValidHostnameLabel：拒绝纯数字（会被浏览器当成 IPv4 片段解析）', () => {
	assert.equal(isValidHostnameLabel('12345'), false);
	assert.equal(isValidHostnameLabel('1.2.3.4'), false);
	assert.equal(isValidHostnameLabel('host1'), true);
	assert.equal(isValidHostnameLabel('my-host'), true);
});

test('extractHostnameLabel：从 URL / 裸主机串里提取标签', () => {
	assert.equal(extractHostnameLabel('http://Foo.local:3080/auth?token=x'), 'Foo');
	assert.equal(extractHostnameLabel('Foo.local'), 'Foo');
	assert.equal(extractHostnameLabel('Foo.local:3080'), 'Foo');
	assert.equal(extractHostnameLabel('192.168.1.6'), '');
	assert.equal(extractHostnameLabel(''), '');
});

/* ------------------------------------------------------------------ *
 * prefer=hostname：播发稳定主机名而不是会变的 IP
 * ------------------------------------------------------------------ */

/** 与 detectCandidates 期望一致的网卡快照（含 presets / onlinkCidr 等派生字段）。 */
const IFACES = [
	{
		name: 'en0',
		address: '192.168.1.6',
		netmask: '255.255.255.0',
		prefix: 24,
		onlinkCidr: '192.168.1.0/24',
		virtual: false,
		physical: true,
		presets: [],
	},
	{
		name: 'utun4',
		address: '10.8.0.2',
		netmask: '255.255.255.0',
		prefix: 24,
		onlinkCidr: '10.8.0.0/24',
		virtual: true,
		physical: false,
		presets: ['openvpn'],
	},
];

test('prefer=hostname：播发主机名而不是 IP，且来源标记为 hostname', () => {
	invalidateResolveCache();
	const picked = pickAdvertisedAddress({
		prefer: 'hostname',
		localHostname: 'mybox.local',
		interfaces: IFACES,
		peers: new Map(),
	});
	assert.equal(picked.address, 'mybox.local');
	assert.equal(picked.via, 'hostname');
});

test('prefer=hostname：取不到主机名时明确回落并说明原因（不静默播发错地址）', () => {
	invalidateResolveCache();
	const picked = pickAdvertisedAddress({
		prefer: 'hostname',
		localHostname: '',
		interfaces: [{ name: 'en0', address: '192.168.1.6', netmask: '255.255.255.0', internal: false, virtual: false, physical: true, presets: [], onlinkCidr: '192.168.1.0/24' }],
		peers: new Map(),
	});
	assert.equal(picked.address, '192.168.1.6');
	assert.equal(picked.via, 'auto-fallback');
	assert.match(picked.reason, /主机名/);
});

/* ------------------------------------------------------------------ *
 * 局域网发现
 * ------------------------------------------------------------------ */

test('listSubnetCandidates：列出 /24 内全部可用地址（排除网络号与广播号）', () => {
	const list = listSubnetCandidates('192.168.1.6');
	assert.equal(list.length, 254);
	assert.ok(list.includes('192.168.1.1'));
	assert.ok(list.includes('192.168.1.6'));
	assert.ok(list.includes('192.168.1.254'));
	assert.ok(!list.includes('192.168.1.0'));
	assert.ok(!list.includes('192.168.1.255'));
	assert.ok(!list.some((ip) => ip.startsWith('192.168.2.')));
});

test('listSubnetCandidates：非法 IP 返回空数组', () => {
	assert.deepEqual(listSubnetCandidates('not-an-ip'), []);
	assert.deepEqual(listSubnetCandidates(''), []);
	assert.deepEqual(listSubnetCandidates('999.1.1.1'), []);
});

test('ping 载荷：只回非敏感信息，且能识别出本插件实例', () => {
	const payload = buildPingPayload('1.2.3');
	assert.equal(payload.success, true);
	assert.equal(payload.service, 'dsh-remote-anynet');
	assert.equal(payload.version, '1.2.3');
	// 绝不能泄露凭据
	assert.equal(payload.token, undefined);
	assert.equal(payload.devices, undefined);
	assert.ok(isAnyNetPing(payload));
	assert.equal(isAnyNetPing({ service: 'something-else' }), false);
	assert.equal(isAnyNetPing(null), false);
});

test('静默模式下 peerAlive 为 null，不因未探测就判定死隧道（保旧行为）', async () => {
	const { detectCandidates } = await import('../lib/nets.js');
	invalidateResolveCache();
	const rows = detectCandidates({ interfaces: IFACES, peers: new Map([['utun4', '10.8.8.8']]) });
	const utun = rows.find((r) => r.name === 'utun4');
	assert.equal(utun.peerAlive, null, '未开 probePeers 时不应声称知道对端状态');
	assert.equal(utun.eligible, true, '未探测不能把隧道判成不可用');
});

test('probePeerLiveness 导出可用（对端探测的入口）', async () => {
	const { probePeerLiveness } = await import('../lib/nets.js');
	assert.equal(typeof probePeerLiveness, 'function');
	// 空表不发任何探测，直接返回空 Map
	assert.equal(probePeerLiveness(new Map()).size, 0);
});

test('isTunnelAlive：网关可达但 ifconfig 对端不可达，仍应判为健康（EasyTier 实况）', async () => {
	const { isTunnelAlive } = await import('../lib/nets.js');
	// 真实场景：EasyTier 拿到 10.126.126.11，ifconfig 写对端 10.8.8.8（永远不通），
	// 但网段网关 10.126.126.1 是可达的。
	const easyTier = { name: 'utun4', address: '10.126.126.11', onlinkCidr: '10.126.126.0/24' };
	// 模拟：只探到网关 10.126.126.1 在通
	const gwAlive = (ip) => ip === '10.126.126.1';
	assert.equal(isTunnelAlive(easyTier, '10.8.8.8', gwAlive), true, '网关活 => 隧道活（不得误杀）');
	// 对照：两个都不通才算死
	const allDead = () => false;
	assert.equal(isTunnelAlive(easyTier, '10.8.8.8', allDead), false);
	// 对照：OpenVPN 这种点对点，对端活就够
	const ovpn = { name: 'utun4', address: '10.8.0.2', onlinkCidr: '10.8.0.0/24' };
	assert.equal(isTunnelAlive(ovpn, '10.8.0.1', (ip) => ip === '10.8.0.1'), true);
	// 没有任何可探目标时返回 null（"不知道"，不能当作死）
	assert.equal(isTunnelAlive({ name: 'x', address: '10.0.0.1', onlinkCidr: null }, '', allDead), null);
});


test('prefer=hostname 不得影响虚拟网：隧道地址仍在列表里，免密网段不被清空', async () => {
	const { listOverlayAddresses } = await import('../lib/auth/overlay.js');
	const { resolveOverlayCidrs } = await import('../lib/nets.js');
	invalidateResolveCache();

	// 回归用例：prefer=hostname 曾被误当成"只放行 hostname 这一类组网"，
	// 导致隧道地址从地址表消失、免密放行网段被清空 —— 异地接入直接失效。
	const opts = { prefer: 'hostname', localHostname: 'mybox.local', interfaces: IFACES, peers: new Map() };
	const rows = listOverlayAddresses(opts);
	assert.ok(rows.some((r) => r.address === '10.8.0.2'), '隧道地址必须仍在地址表里');

	invalidateResolveCache();
	const cidrs = resolveOverlayCidrs(opts);
	assert.ok(cidrs.length > 0, '虚拟网免密放行网段不能被清空');
	assert.ok(cidrs.includes('10.8.0.0/24'), `应包含 OpenVPN 网段，实际：${cidrs}`);

	// 与 prefer=auto 的行为必须一致（hostname 只影响播发地址，不改变隧道处理）
	invalidateResolveCache();
	const autoCidrs = resolveOverlayCidrs({ prefer: 'auto', interfaces: IFACES, peers: new Map() });
	assert.deepEqual(cidrs, autoCidrs, 'prefer=hostname 与 auto 的免密网段应一致');
});

test('decodeChunkedBody：还原 chunked 响应体（Node http.Server 默认就是 chunked）', () => {
	const payload = '{"success":true,"service":"dsh-remote-anynet"}';
	const raw = `${payload.length.toString(16)}\r\n${payload}\r\n0\r\n\r\n`;
	const body = decodeChunkedBody(raw);
	assert.equal(body, '{"success":true,"service":"dsh-remote-anynet"}');
	// 解码后必须能直接 JSON.parse
	assert.equal(JSON.parse(body).service, 'dsh-remote-anynet');
});

test('decodeChunkedBody：多个分块与空输入', () => {
	assert.equal(decodeChunkedBody('5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n'), 'hello world');
	assert.equal(decodeChunkedBody(''), '');
	assert.equal(decodeChunkedBody(undefined), '');
});
test('resolveAdvertiserCommand：macOS 用 dns-sd，Linux 用 avahi-publish，其它平台返回 null', () => {
	const original = process.platform;
	try {
		Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
		assert.equal(resolveAdvertiserCommand().cmd, 'dns-sd');
		Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
		assert.equal(resolveAdvertiserCommand().cmd, 'avahi-publish');
		Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
		assert.equal(resolveAdvertiserCommand(), null);
	}
	finally {
		Object.defineProperty(process, 'platform', { value: original, configurable: true });
	}
});
