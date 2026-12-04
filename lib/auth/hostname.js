/**
 * dsh-remote-anynet — 本机稳定主机名（mDNS / Bonjour）
 *
 * 【为什么需要这个模块】
 * 二维码里写死的是 IP，而浏览器的 Cookie 与 localStorage 都是**按 origin 隔离**的：
 * 手机在 http://192.168.1.6:3080 配对后拿到的是 host-only Cookie，
 * 家里路由器重新分配了地址变成 192.168.1.7 后，浏览器不会把旧 Cookie 发给新 origin，
 * 于是 401 → 只能重新扫码。服务端本身并不绑定来源 IP，纯粹是 origin 变了。
 *
 * 而 mDNS 主机名（<机器名>.local）是**稳定的**：Bonjour 在同一局域网内广播它，
 * IP 怎么变，名字不变，origin 就不变，365 天的长效会话自然存活。
 * 实测同一台 MacBook 上 http://sonomadeMacBook-Pro.local:3080 直接可达。
 *
 * 注意：
 * - 该名字只在**同一局域网**内有效（mDNS 是链路本地协议），跨隧道不可用；
 * - Android 12+ 与 iOS 系统自带 mDNS 解析器，可直接当域名使用；
 *   Android 11 及以下系统不解析 .local，需要走局域网扫描（见 lib/discovery.js）。
 */

/** 主机名总长度上限（RFC 1035）。 */
const MAX_HOSTNAME_LENGTH = 63;

/** 允许的单个 DNS 标签：字母数字开头结尾，中间可含连字符。 */
const LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

/**
 * 校验一个主机名标签是否合法（不含点、不含协议前缀、不含非法字符）。
 *
 * 安全约束：主机名会拼进 URL 与 Host 头，必须排除能改变解析结果的字符
 * （斜杠、@、冒号、空格、百分号编码等），否则会造成 Host 头注入。
 *
 * @param {string} label 候选标签
 * @returns {boolean}
 */
export function isValidHostnameLabel(label) {
	if (typeof label !== 'string') return false;
	if (!label || label.length > MAX_HOSTNAME_LENGTH) return false;
	if (!LABEL_RE.test(label)) return false;
	// 主机名不能以连字符开头或结尾（上面的正则已覆盖），也不能是全数字——
	// 全数字标签会被浏览器当成 IPv4 片段解析，语义完全不同。
	if (/^\d+(\.\d+)*$/.test(label)) return false;
	return true;
}

/**
 * 从 os.hostname() 推导本机的 mDNS 主机名（不含 .local 后缀）。
 *
 * macOS 的 os.hostname() 已经返回 "Foo.local"；Linux/Windows 通常返回裸机器名，
 * 此时补 ".local" 才是 mDNS 规范名。
 *
 * @param {string} [raw] os.hostname() 的结果，便于测试注入
 * @returns {string} 合法的主机名标签；无法推导时返回空串
 */
export function deriveHostnameLabel(raw) {
	const source = typeof raw === 'string' ? raw.trim() : '';
	if (!source) return '';
	// 去掉已有的 .local 后缀，避免拼成 "Foo.local.local"
	const base = source.replace(/\.local$/i, '');
	// 只取第一段：FQDN 形式（Foo.local.domain）在本场景无意义
	const label = base.split('.')[0];
	return isValidHostnameLabel(label) ? label : '';
}

/**
 * 本机的完整 mDNS 主机名，例如 "sonomadeMacBook-Pro.local"。
 *
 * @param {string} [raw] os.hostname() 的结果，便于测试注入
 * @returns {string} 形如 "<label>.local"；无法推导时返回空串
 */
export function getLocalHostname(raw) {
	const label = deriveHostnameLabel(raw);
	return label ? `${label}.local` : '';
}

/**
 * 从 URL 或裸主机串里提取主机名标签（去掉端口与 .local 后缀）。
 *
 * 用于把用户手工输入 / 扫码得到的地址归一成可比较的形式。
 *
 * @param {string} value 形如 "http://Foo.local:3080/x" 或 "Foo.local"
 * @returns {string} 标签；解析不出时返回空串
 */
export function extractHostnameLabel(value) {
	if (typeof value !== 'string' || !value.trim()) return '';
	let host = value.trim();
	// 带协议时用 URL 解析，顺手去掉用户信息与端口。
	// 注意：WHATWG URL 会把主机名小写化，而 mDNS 主机名（macOS 的机器名）带大小写，
	// 因此这里只借 URL 定位主机段，标签本身仍从原始串里取。
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) {
		let parsed;
		try {
			parsed = new URL(host);
		}
		catch {
			return '';
		}
		// 从原始串里回取主机段（保留大小写）：去掉协议与用户信息，再取第一段
		const afterScheme = host.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
		const afterUserinfo = afterScheme.slice(afterScheme.indexOf('@') + 1);
		const rawHost = afterUserinfo.split('/')[0].split('?')[0].split('#')[0];
		const colon = rawHost.lastIndexOf(':');
		host = colon > -1 && /^\d+$/.test(rawHost.slice(colon + 1))
			? rawHost.slice(0, colon)
			: rawHost;
		// IPv6 字面量不带主机名语义
		if (parsed.hostname.startsWith('[')) return '';
	}
	else {
		// 裸主机串：去掉路径、查询与端口
		host = host.split('/')[0].split('?')[0].split('#')[0];
		const colon = host.lastIndexOf(':');
		if (colon > -1 && /^\d+$/.test(host.slice(colon + 1))) host = host.slice(0, colon);
	}
	// IPv6 字面量与纯 IP 不是主机名
	if (!host || host.startsWith('[') || /^\d+(\.\d+)*$/.test(host)) return '';
	return deriveHostnameLabel(host);
}
