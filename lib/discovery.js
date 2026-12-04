/**
 * dsh-remote-anynet — 局域网实例发现
 *
 * 【解决什么问题】
 * 配对必须知道"连哪个地址"，而地址会变。除了用稳定的 mDNS 主机名（见 lib/auth/hostname.js）
 * 之外，还需要一条**不依赖 mDNS 解析器**的兜底路：Android 11 及以下系统不解析 .local，
 * 此时只能"扫局域网、认出来、连上去"。
 *
 * 两条腿：
 * 1. 【广播】服务端用系统 dns-sd（macOS 自带）/ avahi-browse（Linux）广播
 *    _dsh._tcp.local 服务，任何支持 mDNS 的客户端都能浏览到本机。
 * 2. 【扫描】客户端按当前网段探测候选 IP 的公开探测端点，命中即认出一个实例。
 *    端点只回实例名/版本/主机名等非敏感信息，不泄露任何凭据。
 *
 * 【安全姿态】
 * - 广播与扫描都只暴露"这里有个 DSH 实例"，与二维码里的信息同级别；
 * - 真正的访问仍要过门禁（配对码 / 长期密码 / 虚拟网免密）；
 * - 扫描端点不回 token、不回设备列表、不回任何会话信息。
 */

import { spawn } from 'node:child_process';
import net from 'node:net';
import { hostname } from 'node:os';

/** mDNS 服务类型：DSH 实例。 */
export const DSH_SERVICE_TYPE = '_dsh._tcp';

/** 服务实例在局域网内的唯一名（同一局域网内多台 DSH 时靠端口区分）。 */
const SERVICE_INSTANCE_NAME = 'DSH Remote Access';

/** 广播 TXT 记录的键：让浏览器端能直接拿到主机名，不必再反查。 */
const TXT_HOSTNAME = 'hostname';
const TXT_VERSION = 'ver';

/** 扫描单个候选地址的连接超时（毫秒）。 */
const PROBE_TIMEOUT_MS = 600;

/** 扫描整段网段的整体超时（毫秒）。 */
const SCAN_TIMEOUT_MS = 4000;

/** 最多并行探测的地址数，避免一次性把连接队列打满。 */
const MAX_PARALLEL_PROBES = 48;

/**
 * 构造公开探测端点的路径。
 *
 * 该端点只回非敏感信息，且必须在门禁白名单里（见 lib/auth/gate.js 的 isPublicPath）。
 *
 * @param {string} version 插件版本
 * @returns {string}
 */
export function buildPingPayload(version = '') {
	return {
		success: true,
		service: 'dsh-remote-anynet',
		version: String(version || ''),
	};
}

/**
 * 判断某个探测响应是否是本插件的实例。
 *
 * @param {any} payload 解析后的 JSON
 * @returns {boolean}
 */
export function isAnyNetPing(payload) {
	return Boolean(payload && typeof payload === 'object' && payload.service === 'dsh-remote-anynet');
}

/**
 * 把 IP 字符串转为 32 位整数（用于生成同网段候选）。
 *
 * @param {string} ip
 * @returns {number|null}
 */
function ipToInt(ip) {
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || '').trim());
	if (!m) return null;
	const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
	if (parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
	return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

/**
 * 把 32 位整数转回点分十进制。
 *
 * @param {number} n
 * @returns {string}
 */
function intToIp(n) {
	return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/**
 * 列出某个 IPv4 所在 /24 网段内的全部候选地址（去掉网络号与广播号）。
 *
 * 只扫 /24 是刻意的取舍：更大的网段会把扫描拖到几十秒，用户体验反而更差；
 * 家庭与办公网络的 /24 已覆盖绝大多数实际场景。
 *
 * @param {string} ip 基准地址
 * @returns {string[]} 候选 IP 列表
 */
export function listSubnetCandidates(ip) {
	const base = ipToInt(ip);
	if (base === null) return [];
	const prefix = base & 0xffffff00;
	const out = [];
	for (let offset = 1; offset < 255; offset += 1) out.push(intToIp(prefix + offset));
	return out;
}

/**
 * 解码 chunked 传输编码的响应体。
 *
 * Node 的 http.Server 默认用 chunked 发响应（没有 Content-Length），直接 JSON.parse
 * 会失败 —— 必须先把分块还原成原始实体。
 *
 * @param {string} raw 分块编码的原始文本
 * @returns {string} 还原后的实体内容
 */
export function decodeChunkedBody(raw) {
	if (typeof raw !== 'string' || !raw) return '';
	const parts = [];
	let rest = raw;
	while (rest.length > 0) {
		const eol = rest.indexOf('\r\n');
		if (eol === -1) break;
		const sizeLine = rest.slice(0, eol).split(';')[0].trim();
		const size = Number.parseInt(sizeLine, 16);
		if (!Number.isFinite(size) || size <= 0) break;
		const start = eol + 2;
		const end = start + size;
		if (end > rest.length) {
			// 最后一个分块尚未到齐：先把已到的部分算进去，等后续 data 事件再来
			parts.push(rest.slice(start));
			break;
		}
		parts.push(rest.slice(start, end));
		rest = rest.slice(end + 2);
	}
	return parts.join('');
}

/**
 * 用 HTTP GET 探测一个候选地址上的公开端点。
 *
 * 走裸 TCP + 最小 HTTP 请求，避免拉起 fetch（更轻、也更容易设置短超时）。
 *
 * @param {string} ip 候选地址
 * @param {number} port 端口
 * @param {number} [timeoutMs] 超时
 * @returns {Promise<{ip: string, port: number, payload: any}|null>} 命中返回实例信息，否则 null
 */
export function probeInstance(ip, port, timeoutMs = PROBE_TIMEOUT_MS) {
	return new Promise((resolve) => {
		let settled = false;
		const finish = (value) => {
			if (settled) return;
			settled = true;
			try {
				socket.destroy();
			}
			catch {
				/* 已断开 */
			}
			resolve(value);
		};
		const socket = net.createConnection({ host: ip, port });
		socket.setTimeout(timeoutMs);
		let buffer = '';
		socket.on('connect', () => {
			socket.write(
				`GET /api/remote-anynet/ping HTTP/1.1\r\nHost: ${ip}:${port}\r\n`
				+ 'Accept: application/json\r\nConnection: close\r\n\r\n',
			);
		});
		socket.on('data', (chunk) => {
			buffer += chunk.toString('utf8');
			// 头与体可能分片到达：等拿到完整 JSON 再解析
			const sep = buffer.indexOf('\r\n\r\n');
			if (sep === -1) return;
			const head = buffer.slice(0, sep);
			if (!/^HTTP\/1\.[01] 200/i.test(head)) {
				finish(null);
				return;
			}
			const isChunked = /transfer-encoding:\s*chunked/i.test(head);
			const body = isChunked ? decodeChunkedBody(buffer.slice(sep + 4)) : buffer.slice(sep + 4);
			// 分块传输的结束标记是 "0\r\n\r\n"；没拿到完整实体就继续等
			if (isChunked && !/0\r\n\r\n$/.test(buffer.slice(sep + 4))) return;
			try {
				const payload = JSON.parse(body);
				if (!isAnyNetPing(payload)) {
					finish(null);
					return;
				}
				finish({ ip, port, payload });
			}
			catch {
				finish(null);
			}
		});
		socket.on('timeout', () => finish(null));
		socket.on('error', () => finish(null));
		socket.on('close', () => finish(null));
	});
}

/**
 * 并发扫描一段网段，找出所有 DSH 实例。
 *
 * @param {object} options
 * @param {string[]} options.candidates 候选 IP 列表
 * @param {number} options.port 端口
 * @param {number} [options.timeoutMs] 整体超时
 * @param {number} [options.maxParallel] 最大并发
 * @returns {Promise<Array<{ip: string, port: number, payload: any}>>} 命中的实例列表
 */
export async function scanSubnet(options = {}) {
	const candidates = Array.isArray(options.candidates) ? options.candidates : [];
	const port = Number(options.port) || 3080;
	const timeoutMs = Number(options.timeoutMs) || SCAN_TIMEOUT_MS;
	const maxParallel = Math.max(1, Number(options.maxParallel) || MAX_PARALLEL_PROBES);
	const found = [];
	let cursor = 0;

	const worker = async () => {
		while (cursor < candidates.length) {
			const index = cursor;
			cursor += 1;
			const ip = candidates[index];
			try {
				const hit = await probeInstance(ip, port);
				if (hit) found.push(hit);
			}
			catch {
				/* 探测失败一律跳过 */
			}
		}
	};

	const deadline = setTimeout(() => { cursor = candidates.length; }, timeoutMs);
	try {
		await Promise.all(Array.from({ length: Math.min(maxParallel, candidates.length) }, worker));
	}
	finally {
		clearTimeout(deadline);
	}
	found.sort((a, b) => a.ip.localeCompare(b.ip));
	return found;
}

/**
 * 选择用于广播的 dns-sd / avahi 命令。
 *
 * macOS 自带 dns-sd；Linux 通常有 avahi-publish。都没有就返回 null（不广播，功能降级但不报错）。
 *
 * @returns {{cmd: string, args: string[]}|null}
 */
export function resolveAdvertiserCommand() {
	if (process.platform === 'darwin') {
		return { cmd: 'dns-sd', args: ['-R', SERVICE_INSTANCE_NAME, DSH_SERVICE_TYPE, 'local'] };
	}
	if (process.platform === 'linux') {
		return { cmd: 'avahi-publish', args: ['-s', SERVICE_INSTANCE_NAME, DSH_SERVICE_TYPE, 'local'] };
	}
	return null;
}

/**
 * 创建 mDNS 广播器。
 *
 * 广播内容：
 *   - 服务实例名：DSH Remote Access
 *   - 端口：宿主 webServer 的实际端口
 *   - TXT：hostname=<本机 mDNS 主机名>、ver=<插件版本>
 *
 * @param {object} options
 * @param {number} options.port 端口
 * @param {string} [options.version] 插件版本
 * @param {string} [options.localHostname] 本机 mDNS 主机名（写入 TXT）
 * @param {{info?: Function, warn?: Function, debug?: Function}} [options.logger]
 * @param {boolean} [options.enabled] 运行期开关
 * @returns {{start: Function, stop: Function, getState: Function}}
 */
export function createAdvertiser(options = {}) {
	const {
		port = 3080,
		version = '',
		localHostname = '',
		logger,
		enabled = () => true,
	} = options;

	let child = null;
	let stopped = false;
	let enabledState = typeof enabled === 'function' ? Boolean(enabled()) : true;

	const log = (level, message) => {
		try {
			logger?.[level]?.(message);
		}
		catch {
			/* 日志失败不得影响广播 */
		}
	};

	const stop = () => {
		stopped = true;
		if (child) {
			try {
				child.kill('SIGTERM');
			}
			catch {
				/* 已退出 */
			}
			child = null;
		}
	};

	const start = () => {
		if (stopped || child) return false;
		if (!enabled()) return false;
		const command = resolveAdvertiserCommand();
		if (!command) {
			log('debug', '[dsh-remote-anynet] 当前系统没有可用的 mDNS 广播命令，跳过局域网广播');
			return false;
		}
		const txt = [];
		if (localHostname) txt.push(`${TXT_HOSTNAME}=${localHostname}`);
		if (version) txt.push(`${TXT_VERSION}=${version}`);
		const args = [...command.args, String(port)];
		if (txt.length) args.push(...txt);
		try {
			child = spawn(command.cmd, args, { stdio: ['ignore', 'ignore', 'ignore'] });
			child.on('error', (error) => {
				log('debug', `[dsh-remote-anynet] mDNS 广播启动失败: ${error?.message || error}`);
				child = null;
			});
			child.unref?.();
			log('info', `[dsh-remote-anynet] 已在局域网广播 ${DSH_SERVICE_TYPE}.local（端口 ${port}）`);
			return true;
		}
		catch (error) {
			log('debug', `[dsh-remote-anynet] mDNS 广播启动失败: ${error?.message || error}`);
			child = null;
			return false;
		}
	};


	/** 运行期开关：关掉就停广播并断开，开掉就重新广播。 */
	const setEnabled = (value) => {
		enabledState = Boolean(value);
		if (!enabledState) {
			if (child) {
				try {
					child.kill('SIGTERM');
				}
				catch {
					/* 已退出 */
				}
				child = null;
			}
			return;
		}
		if (!child && !stopped) start();
	};
	return {
		start,
		stop,
		setEnabled,
		getState() {
			return {
				advertising: Boolean(child),
				serviceType: `${DSH_SERVICE_TYPE}.local`,
				instance: SERVICE_INSTANCE_NAME,
				port,
				localHostname,
			};
		},
	};
}

/**
 * 构造本机实例的对外描述（供状态接口展示）。
 *
 * @param {object} options
 * @param {number} options.port
 * @param {string} options.localHostname
 * @param {string} options.version
 * @returns {{name: string, hostname: string, port: number, version: string, serviceType: string}}
 */
export function describeLocalInstance(options = {}) {
	return {
		name: SERVICE_INSTANCE_NAME,
		hostname: options.localHostname || '',
		port: Number(options.port) || 3080,
		version: String(options.version || ''),
		serviceType: `${DSH_SERVICE_TYPE}.local`,
	};
}

/**
 * 读取本机主机名（薄封装，便于测试注入）。
 *
 * @returns {string}
 */
export function getSystemHostname() {
	try {
		return hostname();
	}
	catch {
		return '';
	}
}
