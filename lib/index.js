/**
 * DeepSeek Harness (DSH) 移动端远程控制与网络安全门禁插件
 *
 * 【插件主入口】
 * 本插件为 DSH 提供完整的远程接入与安全治理体系，包括：
 * 1. RSA 2048 端到端传输加密与防中间人窃听；
 * 2. 6 位一次性安全配对码与 365 天长效会话 Token；
 * 3. 自定义高强度长期密码与加盐哈希存储；
 * 4. Overlay 虚拟私网与局域网 LAN 智能免密直连切换；
 * 5. 防暴力破解限流与单 IP 异常访问熔断审计；
 * 6. 全链路网络上下文虚拟化桥接与 @linxin666 生态无缝兼容。
 * 7. 配置持久化于插件自有文件 ~/.dsh/remote-mobile/settings.json（DSH 0.1.7+ 起官方已弃用 settings.yaml），
 *    启动时一次性兼容迁移旧 settings.yaml / settings.yaml.imported 中的配置。
 */
import { SessionStore } from './auth/token.js';
import { createGlobalAuthGate } from './auth/gate.js';
import { createRoutes } from './routes/api.js';
import { buildAddressStatus, createAnyNetRoutes, VERSION } from './routes/anynet.js';
import { StyleSnippetStore } from './styles/style-snippets.js';
import { getLocalOverlayIp, getLocalLanIp } from './auth/overlay.js';
import { patchHttpServerWithVirtualizer, mountIndexInjections, registerRemoteWebUiPairingBridge, takeOverConnectionAuth, } from './bridge/compat.js';
import { patchUpgradeWithGate } from './bridge/upgrade-gate.js';
import { createLanListeners } from './lan-listeners.js';
import { createAdvertiser, describeLocalInstance } from './discovery.js';
import { getLocalMdnsHostname } from './auth/overlay.js';
/** Cordis 插件名称标识 */
export const name = 'dsh-remote-anynet';
/** DSH 设置命名空间 */
export const REMOTE_MOBILE_SETTINGS_NAMESPACE = 'dsh-remote-anynet';
/** Cordis 依赖注入声明：声明注入底座内置的 webServer 服务 */
export const inject = ['webServer'];
/**
 * 尽力接入 DSH Settings 服务（若宿主提供旧版 register API）。
 *
 * 说明：DSH 0.1.7+ 起官方 dsh-settings 已改为基于 profile cordis.patch.yml 的
 * Config 表单模型（无 register 方法），本函数在该版本下会安全跳过；插件的配置
 * 持久化改由自有 settings.json 承担（见 token.ts）。
 */
function bindDshSettings(ctx, store) {
    try {
        let settingsService = null;
        if (typeof ctx.get === 'function') {
            settingsService = ctx.get('settings');
        }
        if (!settingsService?.register)
            return;
        const ns = REMOTE_MOBILE_SETTINGS_NAMESPACE;
        const scope = settingsService.register(ns, undefined, {
            base: store.getOptions(),
        });
        if (scope) {
            // 1. 同步宿主 Settings 中的最新配置到 SessionStore
            const initialVal = scope.get?.();
            if (initialVal && typeof initialVal === 'object') {
                store.updateOptions(initialVal, false);
            }
            // 2. 监听宿主 Settings 或 Web UI 配置变更
            scope.watch?.(() => {
                const updated = scope.get?.();
                if (updated && typeof updated === 'object') {
                    store.updateOptions(updated, false);
                }
            });
            // 3. 绑定反向写入钩子：插件 API 修改配置时同步写回宿主 Settings（旧版 API）
            store.setSettingsMutator((patch) => {
                try {
                    const ops = Object.entries(patch).map(([field, value]) => ({
                        op: 'set',
                        path: [field],
                        value,
                    }));
                    settingsService.mutate?.(ns, ops);
                }
                catch { }
            });
        }
    }
    catch { }
}
/**
 * 插件生命周期挂载入口函数
 *
 * @param ctx - Cordis 应用上下文
 * @param config - 插件持久化配置选项 (SessionStoreOptions)
 */
export function apply(ctx, config = {}) {
    // 1. 初始化会话与令牌持久化管理器
    const store = new SessionStore(config);
    // 把 SessionStore 挂到 ctx 上：便于其他插件/工具读取当前会话与地址状态，
    // 也让无头测试能在不依赖内部闭包的前提下拿到它。
    try {
        ctx.anynetStore = store;
    }
    catch {
        /* ctx 可能是冻结对象，挂不上也不影响功能 */
    }
    const styleStore = new StyleSnippetStore();
    const gateMiddleware = createGlobalAuthGate(store);
    // 2. 接入 DSH Settings 服务 (命名空间: dsh-remote-mobile)
    bindDshSettings(ctx, store);
    // 3. 额外监听面：宿主只能绑一个具体地址（新版禁止 0.0.0.0），而手机走局域网/虚拟网
    // 连的是别的地址。这里以【交接真实 socket】的方式补监听：不走反代，来源 IP 保持真实，
    // 因此门禁、防暴破审计与上下文虚拟化全部照常生效。
    const lanListeners = createLanListeners({
        getServer: () => ctx.webServer?.server,
        isEnabled: () => store.getOptions().lanListen !== false,
        logger: ctx.logger,
    });
    try {
        lanListeners.start();
        ctx.anynetLanListeners = lanListeners;
        ctx.on?.('dispose', () => lanListeners.stop());
    }
    catch (error) {
        // 附加监听失败不得拖倒主链路：本机回环入口始终可用
        ctx.logger?.warn?.(`[dsh-remote-anynet] 追加监听启动失败: ${error instanceof Error ? error.message : String(error)}`);
    }
    // 3.5 局域网 mDNS 广播：让同一局域网内的设备能自动发现本机（_dsh._tcp.local）。
    // 配合稳定的 .local 主机名，IP 变了也不必重新扫码。
    const localHostname = getLocalMdnsHostname();
    const advertiser = createAdvertiser({
        port: ctx.webServer?.port ?? 3080,
        version: VERSION,
        localHostname,
        logger: ctx.logger,
        enabled: () => store.getOptions().mdnsAdvertise !== false,
    });
    try {
        advertiser.start();
        ctx.anynetAdvertiser = advertiser;
        ctx.on?.('dispose', () => advertiser.stop());
    }
    catch (error) {
        // 广播失败不得拖倒主链路：广播只是"自动发现"的增强项
        ctx.logger?.warn?.(`[dsh-remote-anynet] 局域网广播启动失败: ${error instanceof Error ? error.message : String(error)}`);
    }
    // 4. 挂载底座 WebServer 相关的门禁拦截与路由注册
    if (ctx.webServer) {
        if (ctx.webServer.server) {
            patchHttpServerWithVirtualizer(ctx.webServer.server, gateMiddleware, store, styleStore);
            // WebSocket 握手走 upgrade 事件，与 request 是两条路：不单独接管的话
            // 底座会把外部 Host 判成不可信并回 403，前端就卡在「重新连接中」。
            // 必须在业务插件注册完 upgrade 监听器之后再包，才能拿到完整列表。
            patchUpgradeWithGate(ctx.webServer.server, store);
        }
        // 挂载 HTML 模板层的 Crypto Polyfill 注入钩子
        mountIndexInjections(ctx);
        // 注册插件专属的 HTTP & SSE API 路由
        if (typeof ctx.webServer.register === 'function') {
            const routes = createRoutes(store, styleStore);
            for (const route of routes) {
                ctx.webServer.register(route);
            }
            // 本插件自有的地址选择接口与引导页（路径与上游不冲突，可安全增挂）
            for (const route of createAnyNetRoutes({ store, lanListeners, advertiser, hostPort: ctx.webServer?.port ?? 3080 })) {
                ctx.webServer.register(route);
            }
        }
    }
    // 5. 向 Cordis 容器桥接注册 remoteWebUiPairing 服务（延迟裁决：与其他远程接入
    // 类插件共存时自动让出，保证启动不冲突，详见 compat.ts）
    registerRemoteWebUiPairingBridge(ctx, store);
    // 6. 透明接管 DSH 底座 connection 鉴权服务（短路官方 Token 401 阻断）
    /**
     * connection 鉴权接管采用三点冗余策略：
     * 1) 插件 apply 时立即尝试 —— 覆盖 connection 先于本插件就绪的场景
     * 2) ctx.inject 动态注入 —— 覆盖 connection 后于本插件就绪的场景
     * 3) printReadyBanner 中兜底 —— 覆盖上述两者都未捕获到的极端时序
     *
     * takeOverConnectionAuth 内部通过 __dsh_rm_auth_takeover__ 标记保证幂等，
     * 同一 connection 实例不会被重复接管。
     */
    const attachConnectionAuth = (conn) => {
        if (conn) {
            takeOverConnectionAuth(conn, store);
        }
    };
    // 1) 优先通过 ctx.get 安全获取（未注入时不抛错返回 undefined）
    try {
        const conn = typeof ctx.get === 'function' ? ctx.get('connection') : undefined;
        if (conn)
            attachConnectionAuth(conn);
    }
    catch (e) {
        ctx.logger?.debug?.('[dsh-remote-anynet] 尝试直接获取 connection 失败:', e);
    }
    // 2) 声明动态子注入，在 connection 服务就绪时接管
    if (typeof ctx.inject === 'function') {
        try {
            ctx.inject(['connection'], (connCtx) => {
                try {
                    // 统一通过 get 获取服务实例，避免属性访问与方法获取返回不同对象
                    const conn = typeof connCtx?.get === 'function' ? connCtx.get('connection') : connCtx?.connection;
                    if (conn)
                        attachConnectionAuth(conn);
                }
                catch (e) {
                    ctx.logger?.debug?.('[dsh-remote-anynet] inject 接收 connection 注入失败:', e);
                }
            });
        }
        catch (e) {
            ctx.logger?.debug?.('[dsh-remote-anynet] 注册 connection 动态注入失败:', e);
        }
    }
    // 6. 服务就绪时输出提示横幅与接入地址
    let printed = false;
    let disposed = false;
    let timer1 = null;
    let timer2 = null;
    try {
        ctx.on?.('dispose', () => {
            disposed = true;
            if (timer1)
                clearTimeout(timer1);
            if (timer2)
                clearTimeout(timer2);
        });
    }
    catch { }
    const printReadyBanner = () => {
        // 生命周期守卫：若上下文已废弃/进入 dispose，放弃回调
        if (disposed || printed)
            return;
        printed = true;
        try {
            const webServer = (typeof ctx.get === 'function' ? ctx.get('webServer') : undefined) || ctx.webServer;
            if (webServer?.server) {
                patchHttpServerWithVirtualizer(webServer.server, gateMiddleware, store, styleStore);
            }
            try {
                const conn = typeof ctx.get === 'function' ? ctx.get('connection') : undefined;
                if (conn)
                    attachConnectionAuth(conn);
            }
            catch (e) {
                ctx.logger?.debug?.('[dsh-remote-anynet] 就绪回调获取 connection 失败:', e);
            }
            const status = buildAddressStatus(store);
            const port = webServer?.port ?? 3080;
            const opts = store.getOptions();
            // 完整地址箱已按用户要求下线——启动终端只留一行概要；
            // 选地址/候选列表/配对说明仍在 Web 页 /remote-anynet 可查。
            const summary = status.address ? `http://${status.address}:${port}` : `http://127.0.0.1:${port}`;
            console.log(`[dsh-remote-anynet] 远程接入已就绪: ${summary}（管理与说明见 /remote-anynet）`);
            ctx.logger?.info?.(`[dsh-remote-anynet] 远程接入网关已激活（播发 ${status.address || '(none)'}，来源 ${status.via}）`);
            if (status.address) {
                ctx.logger?.info?.(`[dsh-remote-anynet] 播发地址: http://${status.address}:${port} (免密直连: ${opts.allowOverlay ? '已开启' : '已关闭'})`);
            }
            ctx.logger?.info?.(`[dsh-remote-anynet] 移动端远程控制与安全门禁已激活 (上下文虚拟化桥接就绪，样式片段: ${styleStore.list().length} 个)`);
        }
        catch (e) {
            // 上下文若在并发或极端时序下重载，静默退出，防止未捕获异常导致主进程崩溃
        }
    };
    // 1) 优先在 loader 插件树就绪后紧跟官方提示打印
    try {
        const loader = typeof ctx.get === 'function' ? ctx.get('loader') : undefined;
        const settled = loader?.await?.();
        if (settled && typeof settled.then === 'function') {
            settled.then(() => {
                timer1 = setTimeout(printReadyBanner, 120);
            }).catch((e) => {
                ctx.logger?.debug?.('[dsh-remote-anynet] loader await 异常:', e);
            });
        }
    }
    catch (e) {
        ctx.logger?.debug?.('[dsh-remote-anynet] 获取 loader 失败:', e);
    }
    // 2) 兜底定时器（避免无 loader 环境时不输出）
    timer2 = setTimeout(printReadyBanner, 1500);
}
// 导出所有子模块类型与核心工具
export * from './auth/overlay.js';
export * from './auth/token.js';
export * from './auth/gate.js';
export * from './routes/api.js';
export * from './routes/anynet.js';
export * from './nets.js';
export * from './bridge/compat.js';
export * from './styles/style-snippets.js';
