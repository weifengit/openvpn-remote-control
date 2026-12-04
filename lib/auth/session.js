/**
 * dsh-remote-anynet — 设备会话（不绑 origin 的长期凭据）
 *
 * 【为什么需要它】
 * 浏览器的 Cookie 与 localStorage 都按 origin 隔离：
 * 手机在 http://192.168.1.6:3080 配对后拿到的是 host-only Cookie，
 * 家里路由器重新分配地址变成 192.168.1.7 后，浏览器不会把旧 Cookie 发给新 origin，
 * 于是 401 → 只能重新扫码。
 *
 * 但**服务端本来就不绑 IP**：validateToken() 只校验 token 本身与有效期。
 * 也就是说凭据一直是有效的，纯粹是浏览器不肯把它送出来。
 *
 * 本模块提供另一条路：客户端把 token 存在本地（localStorage），
 * 每次请求**显式**带上 Authorization 头。显式设置的请求头不受 origin 隔离约束，
 * 于是地址怎么变（192.168.1.6 → 10.8.0.2 → 别的网段）都不影响认证。
 *
 * 这与 dsh-intel-app 的做法一致：它把 dsh_mobile_token 存进 AsyncStorage，
 * 每次请求手动拼 Cookie 头（见 info_report/packages/dsh-intel-app/src/api/client.ts）。
 *
 * 【与既有会话的关系】
 * 复用 SessionStore 的 sessions 表与 365 天有效期，不另起一套：
 * 这样"设备列表 / 撤销设备 / 审计"这些既有能力无需改动就能覆盖新路径。
 * 唯一区别是这类会话标记了 originIndependent，界面文案上与扫码会话区分开。
 */

import { randomBytes } from 'node:crypto';

/** 会话最长有效期：365 天（与既有扫码会话一致）。 */
export const SESSION_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * 签发一个不绑 origin 的设备会话。
 *
 * @param {import('./token.js').SessionStore} store 会话存储
 * @param {object} options
 * @param {string} [options.userAgent] 请求 UA（用于设备名推断）
 * @param {string} [options.ip] 来源 IP（仅用于审计，不绑）
 * @param {string} [options.authType] 归因文案
 * @returns {{token: string, expiresAt: number, authType: string}}
 */
export function issueOriginIndependentSession(store, options = {}) {
	if (!store || typeof store.sessions?.set !== 'function') {
		throw new Error('session store unavailable');
	}
	const now = Date.now();
	const token = randomBytes(32).toString('hex');
	const authType = options.authType || '🔑 长期密码认证 (跨地址有效)';
	const session = {
		token,
		createdAt: now,
		lastSeenAt: now,
		ip: options.ip || '',
		deviceName: '',
		userAgent: String(options.userAgent || '').slice(0, 150),
		authType,
		// 关键标记：这类会话不依赖 Cookie，客户端会用 Authorization 头显式携带
		originIndependent: true,
	};
	store.sessions.set(token, session);
	store.savePersistedData?.();
	try {
		store.emit('device-connected', session);
		store.emit('ip-security-updated', { stats: store.getIpSecurityStats?.() || [] });
	}
	catch {
		/* 事件派发失败不影响签发 */
	}
	return {
		token,
		expiresAt: now + SESSION_MAX_AGE_MS,
		authType,
	};
}

/**
 * 校验一个长期凭据（密码 / 配对码）是否可以换取长期会话。
 *
 * 注意：这里**不直接消耗配对码** —— 配对码是一次性的，
 * 换成长会话时应当仍能用它；而长期密码可以反复使用。
 *
 * @param {import('./token.js').SessionStore} store
 * @param {string} credential 用户输入
 * @param {object} context
 * @param {string} [context.userAgent]
 * @param {string} [context.ip]
 * @returns {{ok: boolean, reason?: string, locked?: boolean, remainingSeconds?: number}}
 */
export function checkLongLivedCredential(store, credential, context = {}) {
	const text = String(credential || '').trim();
	if (!text) return { ok: false, reason: '请输入配对码或长期密码' };
	if (!store || typeof store.verify !== 'function') {
		return { ok: false, reason: '会话存储不可用' };
	}
	// 判定"这是不是一次性配对码"。
	// 注意 shortCodes 里同时存了 code 与 token 两个键，两者的记录是同一个。
	const shortRecord = store.shortCodes.get(text);
	// 长期密码的校验完全交给 store.verify()（它做加盐哈希比对 + 防时序攻击 +
	// 失败计数与锁定），我们不重复实现。
	//
	// 一次性配对码不能重复使用：verify() 内部会把它删掉，成功后即作废；
	// 失败时它不会被删（verify 只在成功分支里 delete），所以输错不会烧掉码。
	const result = store.verify(text, context.userAgent || '', context.ip || '');
	if (!result.success) {
		return {
			ok: false,
			reason: result.reason || '验证失败',
			locked: result.locked,
			remainingSeconds: result.remainingSeconds,
		};
	}
	// verify() 成功时已经派发了一个普通会话；那是浪费（我们要的是长期会话），
	// 把它收掉，避免设备列表里出现两条同名记录。
	if (result.token) store.sessions.delete(result.token);
	// 配对码已被 verify() 消费（一次性）。这里记录一下，供调用方区分文案。
	return { ok: true, usedShortCode: Boolean(shortRecord) };
}

/**
 * 从请求里取出客户端显式携带的长期凭据。
 *
 * 优先级：Authorization 头 > 自定义头 > URL 参数 > Cookie。
 * Authorization 排第一是因为它不受浏览器 origin 隔离影响，是本方案的主路径。
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {string} token（没有则空串）
 */
export function extractExplicitToken(req) {
	const auth = req?.headers?.authorization || '';
	if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) {
		const value = auth.replace(/^Bearer\s+/i, '').trim();
		if (value) return value;
	}
	const custom = req?.headers?.['x-dsh-session'];
	if (typeof custom === 'string' && custom.trim()) return custom.trim();
	try {
		const url = new URL(String(req?.url || ''), 'http://localhost');
		const value = url.searchParams.get('dsh_session') || url.searchParams.get('rm_token');
		if (value) return value;
	}
	catch {
		/* URL 解析失败则忽略 */
	}
	return '';
}
