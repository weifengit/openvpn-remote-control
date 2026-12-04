/**
 * 跨地址会话与地址自动检索的测试
 *
 * 核心命题：浏览器 Cookie / localStorage 都按 origin 隔离，IP 一变凭据就收不到。
 * 但服务端 validateToken() **不绑 IP** —— 所以只要客户端能显式把 token 送出来，
 * 地址怎么变都能继续用。本文件验证这条链路。
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { apply } from '../lib/index.js';
import { invalidateResolveCache } from '../lib/nets.js';
import { extractExplicitToken, SESSION_MAX_AGE_MS } from '../lib/auth/session.js';

/** 起一个隔离的插件实例。 */
async function boot(tmpDir, options = {}) {
	const routes = [];
	const server = http.createServer();
	server.on('request', (req, res) => {
		const pathname = String(req.url || '').split('?')[0];
		for (const route of routes) {
			const matched = route.kind === 'prefix' ? pathname.startsWith(route.path) : pathname === route.path;
			if (!matched) continue;
			if (route.method && route.method !== req.method) continue;
			return route.handler(req, res);
		}
		res.writeHead(404, { 'Content-Type': 'text/plain' });
		res.end('no-route');
	});
	const webServer = {
		server,
		port: 0,
		register(route) {
			routes.push(route);
			return () => {};
		},
		tapIndex() {
			return () => {};
		},
	};
	const ctx = {
		logger: { info() {}, warn() {}, debug() {}, error() {} },
		webServer,
		get(name) {
			return name === 'webServer' ? webServer : undefined;
		},
		on() {
			return () => {};
		},
		inject() {},
	};
	const orig = console.log;
	console.log = () => {};
	try {
		apply(ctx, { devicesFile: join(tmpDir, 'devices.json'), ...options });
	}
	finally {
		console.log = orig;
	}
	await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve));
	const port = server.address().port;
	return {
		port,
		base: `http://127.0.0.1:${port}`,
		store: ctx.anynetStore,
		close: () => new Promise((resolve) => {
			ctx.anynetAdvertiser?.stop?.();
			server.close(resolve);
		}),
	};
}

async function post(base, path, body) {
	const res = await fetch(`${base}${path}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
		redirect: 'manual',
	});
	const text = await res.text();
	let json = null;
	try {
		json = JSON.parse(text);
	}
	catch {
		json = text;
	}
	return { status: res.status, body: json, headers: res.headers };
}

/* ------------------------------------------------------------------ *
 * extractExplicitToken：显式凭据的读取优先级
 * ------------------------------------------------------------------ */

test('extractExplicitToken：Authorization 头优先于 Cookie（跨地址的主路径）', () => {
	const req = {
		headers: {
			authorization: 'Bearer abc123',
			cookie: 'dsh_mobile_token=cookievalue',
		},
		url: '/',
	};
	assert.equal(extractExplicitToken(req), 'abc123');
});

test('extractExplicitToken：支持 x-dsh-session 头与 dsh_session URL 参数', () => {
	assert.equal(extractExplicitToken({ headers: { 'x-dsh-session': 'hdr-value' }, url: '/' }), 'hdr-value');
	assert.equal(extractExplicitToken({ headers: {}, url: '/x?dsh_session=url-value' }), 'url-value');
	assert.equal(extractExplicitToken({ headers: {}, url: '/' }), '');
});

/* ------------------------------------------------------------------ *
 * 长期会话：用密码换一个不绑 origin 的 token
 * ------------------------------------------------------------------ */

test('长期密码可换长期会话，且换 origin 后仍能访问（核心命题）', async (t) => {
	const tmpDir = mkdtempSync(join(tmpdir(), 'anynet-sess-'));
	let app;
	try {
		app = await boot(tmpDir);
		if (!app.store) return t.skip('插件未暴露 store');
		// 关掉所有免密，确保走的是 token 而不是来源放行
		app.store.updateOptions({ allowLan: false, allowOverlay: false, overlayCidrs: [] });
		app.store.updateOptions({ secret: 'my-long-term-password' });
		invalidateResolveCache();

		const session = await post(app.base, '/api/remote-anynet/session', { credential: 'my-long-term-password' });
		assert.equal(session.status, 200, `换会话应成功，实际 ${session.status}`);
		assert.ok(session.body.token, '应返回 token');
		assert.equal(session.body.originIndependent, true, '应标记为跨地址有效');
		assert.ok(session.body.expiresAt > Date.now(), '有效期应在未来');

		// 关键：换三个不同的 Host（模拟 IP 变了），同一个 token 都必须放行。
		// 注意 Cookie 做不到这一点 —— 这里刻意只发 Authorization 头。
		for (const host of [`192.168.1.77:${app.port}`, `10.8.0.2:${app.port}`, `somebox.local:${app.port}`]) {
			const res = await fetch(`${app.base}/api/remote-mobile/status`, {
				headers: { Host: host, Authorization: `Bearer ${session.body.token}` },
				redirect: 'manual',
			});
			assert.equal(res.status, 200, `换 origin 后（${host}）应放行，实际 ${res.status}`);
		}
	}
	finally {
		if (app) await app.close();
		rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('错误密码被拒，且不签发 token', async (t) => {
	const tmpDir = mkdtempSync(join(tmpdir(), 'anynet-sess-'));
	let app;
	try {
		app = await boot(tmpDir);
		if (!app.store) return t.skip('插件未暴露 store');
		app.store.updateOptions({ allowLan: false, overlayCidrs: [] });
		app.store.updateOptions({ secret: 'correct-password' });
		invalidateResolveCache();

		const bad = await post(app.base, '/api/remote-anynet/session', { credential: 'wrong-password' });
		assert.equal(bad.status, 401);
		assert.equal(bad.body.success, false);
		assert.equal(bad.body.token, undefined, '失败时绝不能返回 token');
	}
	finally {
		if (app) await app.close();
		rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('一次性配对码只能换一次会话；输错密码不会把配对码烧掉', async (t) => {
	const tmpDir = mkdtempSync(join(tmpdir(), 'anynet-sess-'));
	let app;
	try {
		app = await boot(tmpDir);
		if (!app.store) return t.skip('插件未暴露 store');
		app.store.updateOptions({ allowLan: false, overlayCidrs: [] });
		invalidateResolveCache();

		// 先用错密码撞一次（会累加失败计数，但不应影响配对码本身）
		await post(app.base, '/api/remote-anynet/session', { credential: 'definitely-wrong' });

		const codeRes = await fetch(`${app.base}/api/remote-mobile/generate-code`, { method: 'POST' });
		const { code } = await codeRes.json();
		assert.ok(code, '应生成配对码');

		const first = await post(app.base, '/api/remote-anynet/session', { credential: code });
		assert.equal(first.status, 200, `配对码应能换会话，实际 ${first.status} ${JSON.stringify(first.body)}`);
		assert.ok(first.body.token);

		// 同一个码第二次必须失效（一次性）
		const second = await post(app.base, '/api/remote-anynet/session', { credential: code });
		assert.equal(second.status, 401, '同一个配对码不能重复换会话');
	}
	finally {
		if (app) await app.close();
		rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('换会话不会在设备列表里留下重复记录', async (t) => {
	const tmpDir = mkdtempSync(join(tmpdir(), 'anynet-sess-'));
	let app;
	try {
		app = await boot(tmpDir);
		if (!app.store) return t.skip('插件未暴露 store');
		app.store.updateOptions({ allowLan: false, overlayCidrs: [] });
		app.store.updateOptions({ secret: 'another-password' });
		invalidateResolveCache();

		const before = app.store.getSessionsList().count;
		const session = await post(app.base, '/api/remote-anynet/session', { credential: 'another-password' });
		assert.equal(session.status, 200);
		const after = app.store.getSessionsList().count;
		// 只多一条（我们签发的这条），不是两条
		assert.equal(after - before, 1, `应只新增 1 条会话，实际新增 ${after - before}`);
	}
	finally {
		if (app) await app.close();
		rmSync(tmpDir, { recursive: true, force: true });
	}
});

/* ------------------------------------------------------------------ *
 * 发现端点：跨源可读（否则手机扫不到实例）
 * ------------------------------------------------------------------ */

test('ping 端点带 CORS 头且不泄露任何凭据（手机跨源扫描的前提）', async (t) => {
	const tmpDir = mkdtempSync(join(tmpdir(), 'anynet-cors-'));
	let app;
	try {
		app = await boot(tmpDir);
		if (!app.store) return t.skip('插件未暴露 store');
		const res = await fetch(`${app.base}/api/remote-anynet/ping`);
		assert.equal(res.status, 200);
		assert.equal(res.headers.get('access-control-allow-origin'), '*', '必须允许跨源读取，否则扫描必失败');
		const body = await res.json();
		assert.equal(body.service, 'dsh-remote-anynet');
		// 敏感字段一个都不能有
		for (const key of ['token', 'devices', 'ipStats', 'secretHash', 'sessions', 'publicKey']) {
			assert.equal(body[key], undefined, `ping 不得泄露 ${key}`);
		}
	}
	finally {
		if (app) await app.close();
		rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('ping 端点对未配对的外部来源也公开（否则扫不到实例）', async (t) => {
	const tmpDir = mkdtempSync(join(tmpdir(), 'anynet-cors-'));
	let app;
	try {
		app = await boot(tmpDir);
		if (!app.store) return t.skip('插件未暴露 store');
		app.store.updateOptions({ allowLan: false, allowOverlay: false });
		invalidateResolveCache();
		const res = await fetch(`${app.base}/api/remote-anynet/ping`, {
			headers: { Host: `192.168.1.88:${app.port}` },
			redirect: 'manual',
		});
		assert.equal(res.status, 200, '未配对也应能读到 ping（它不含凭据）');
	}
	finally {
		if (app) await app.close();
		rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('会话有效期常量与既有 365 天对齐', () => {
	assert.equal(SESSION_MAX_AGE_MS, 365 * 24 * 60 * 60 * 1000);
});