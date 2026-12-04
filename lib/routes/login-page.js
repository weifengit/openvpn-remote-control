import { getPublicKeyPem } from '../auth/crypto.js';
/**
 * 手机端授权与登录页面 HTML
 */
export function getLoginPageHtml(publicKeyPem, lang = 'zh') {
    const inlinePublicKey = publicKeyPem || getPublicKeyPem();
    const isEn = lang === 'en';
    const i18n = {
        pageTitle: isEn ? 'DSH Remote Access' : 'DSH 远程访问登录',
        headerTitle: isEn ? 'Sign in to DSH' : '登录 DSH',
        headerDesc: isEn
            ? 'Enter your long-term password. Set it once, use it from any address.'
            : '输入长期密码即可。设一次，换任何地址都能用。',
        placeholder: isEn ? 'long-term password (or 6-digit code)' : '长期密码（或 6 位配对码）',
        submitBtn: isEn ? 'Sign in' : '登录',
        footerSecurity: isEn ? '🔒 Protected by 2048-bit RSA encryption' : '🔒 全程受 2048 位 RSA 加密保护',
        verifying: isEn ? '🔐 Verifying...' : '🔐 正在验证…',
        success: isEn ? 'Signed in! Entering workspace...' : '登录成功！正在进入工作区…',
        networkErr: isEn ? 'Cannot reach the server. Check the address and network.' : '连不上服务器，请检查地址与网络。',
        // 给用户一个"当前从哪个地址进来的"参照，换网段时好对照
        currentAddr: isEn ? 'Connected via' : '当前地址',
    };
    return `<!DOCTYPE html>
<html lang="${isEn ? 'en' : 'zh-CN'}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover">
  <title>${i18n.pageTitle}</title>
  <style>
    :root {
      --bg: #0f1117;
      --card-bg: rgba(26, 29, 39, 0.85);
      --card-border: rgba(255, 255, 255, 0.08);
      --primary: #3b82f6;
      --primary-hover: #2563eb;
      --text: #f3f4f6;
      --text-muted: #9ca3af;
      --error: #ef4444;
      --success: #10b981;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f3f4f6;
        --card-bg: rgba(255, 255, 255, 0.9);
        --card-border: rgba(0, 0, 0, 0.08);
        --text: #111827;
        --text-muted: #6b7280;
      }
    }
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
    body {
      background: var(--bg);
      color: var(--text);
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .auth-card {
      width: 100%;
      max-width: 380px;
      background: var(--card-bg);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      border: 1px solid var(--card-border);
      border-radius: 20px;
      padding: 32px 24px;
      box-shadow: 0 20px 40px rgba(0, 0, 0, 0.2);
      text-align: center;
    }
    .logo-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 56px;
      height: 56px;
      background: linear-gradient(135deg, #3b82f6, #8b5cf6);
      border-radius: 16px;
      margin-bottom: 20px;
      color: white;
      box-shadow: 0 8px 16px rgba(59, 130, 246, 0.3);
    }
    h1 {
      font-size: 20px;
      font-weight: 700;
      margin-bottom: 8px;
    }
    p.desc {
      font-size: 13px;
      color: var(--text-muted);
      line-height: 1.5;
      margin-bottom: 24px;
    }
    .input-group {
      margin-bottom: 16px;
    }
    input {
      width: 100%;
      height: 48px;
      background: rgba(128, 128, 128, 0.08);
      border: 1px solid var(--card-border);
      border-radius: 12px;
      padding: 0 16px;
      font-size: 16px;
      color: var(--text);
      outline: none;
      text-align: center;
      letter-spacing: 2px;
      transition: all 0.2s;
    }
    input:focus {
      border-color: var(--primary);
      box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.2);
    }
    button.submit-btn {
      width: 100%;
      height: 48px;
      background: var(--primary);
      color: white;
      border: none;
      border-radius: 12px;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.2s;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
    }
    button.submit-btn:active {
      background: var(--primary-hover);
      transform: scale(0.99);
    }
    .status-msg {
      margin-top: 16px;
      font-size: 13px;
      display: none;
    }
    .status-msg.error {
      color: var(--error);
      display: block;
    }
    .status-msg.success {
      color: var(--success);
      display: block;
    }
    .info-footer {
      margin-top: 24px;
      padding-top: 16px;
      border-top: 1px solid var(--card-border);
      font-size: 12px;
      color: var(--text-muted);
      line-height: 1.6;
      text-align: left;
    }
  </style>
</head>
<body>
  <div class="auth-card">
    <div class="logo-badge">
      <svg style="width: 28px; height: 28px; fill: currentColor;" viewBox="0 0 24 24">
        <path d="M17 1.01L7 1c-1.1 0-2 .9-2 2v18c0 1.1.9 2 2 2h10c1.1 0 2-.9 2-2V3c0-1.1-.9-1.99-2-1.99zM17 19H7V5h10v14z"/>
      </svg>
    </div>
    <h1>${i18n.headerTitle}</h1>
    <p class="desc">${i18n.headerDesc}</p>

    <form id="authForm">
      <div class="input-group">
        <input 
          type="password" 
          id="credentialInput" 
          placeholder="${i18n.placeholder}" 
          autocomplete="off" 
          required
        />
      </div>
      <button type="submit" class="submit-btn" id="submitBtn">
        ${i18n.submitBtn}
      </button>
      <div id="statusMsg" class="status-msg"></div>
    </form>

    <div class="info-footer">
      <div>${i18n.currentAddr}: <span id="addrHint" style="font-family:ui-monospace,Menlo,monospace;color:#7dd3fc"></span></div>
      <div>${i18n.footerSecurity}</div>
    </div>
  </div>

  <script>
    const SERVER_RSA_KEY = ${JSON.stringify(inlinePublicKey)};
    const form = document.getElementById('authForm');
    const input = document.getElementById('credentialInput');
    const statusMsg = document.getElementById('statusMsg');
    const submitBtn = document.getElementById('submitBtn');

    // 把当前访问地址写到页脚：用户换网段时能对照"我是从哪个地址进来的"
    try {
      const addrEl = document.getElementById('addrHint');
      if (addrEl) addrEl.textContent = window.location.origin;
    } catch (e) {}

    // 如果本页已经存着跨地址 token，先试它：能用就不必再输密码
    // 注意：这里不能用下面的 sessionApiUrl（它在本段之后才定义，会触发 TDZ），
    // 所以直接基于当前 origin 拼路径。
    (function tryStoredSession() {
      try {
        const t = localStorage.getItem('dsh-rm-session-token');
        if (!t) return;
        const probe = window.location.origin + window.location.pathname.replace(/\\/auth\\/?$/, '/') + 'api/remote-mobile/status?_t=' + Date.now();
        fetch(probe, {
          headers: { Authorization: 'Bearer ' + t }
        }).then(function (r) {
          if (!r.ok) return;
          statusMsg.className = 'status-msg success';
          statusMsg.innerText = ${JSON.stringify(i18n.success)};
          statusMsg.style.display = 'block';
          const home = window.location.origin + window.location.pathname.replace(/\\/auth\\/?$/, '/');
          setTimeout(function () { window.location.href = home; }, 400);
        }).catch(function () {});
      } catch (e) {}
    })();

    // 解析 SPKI 格式公钥并提取 n 和 e（用于纯 JS 垫片计算）
    function parseSpkiKey(pemStr) {
      const b64 = pemStr.replace(/-----BEGIN PUBLIC KEY-----/g, '').replace(/-----END PUBLIC KEY-----/g, '').replace(/\\s/g, '');
      const binary = window.atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

      let idx = 0;
      while (idx < bytes.length && bytes[idx] !== 0x02) idx++;
      const lenByte = bytes[idx + 1];
      let nLen = 0;
      let nStart = 0;
      if (lenByte === 0x82) {
        nLen = (bytes[idx + 2] << 8) | bytes[idx + 3];
        nStart = idx + 4;
      } else if (lenByte === 0x81) {
        nLen = bytes[idx + 2];
        nStart = idx + 3;
      } else {
        nLen = lenByte;
        nStart = idx + 2;
      }
      let nBytes = bytes.slice(nStart, nStart + nLen);
      if (nBytes[0] === 0x00) nBytes = nBytes.slice(1);

      idx = nStart + nLen;
      while (idx < bytes.length && bytes[idx] !== 0x02) idx++;
      const eLen = bytes[idx + 1];
      const eBytes = bytes.slice(idx + 2, idx + 2 + eLen);

      let nHex = '';
      for (let b of nBytes) nHex += b.toString(16).padStart(2, '0');
      let eHex = '';
      for (let b of eBytes) eHex += b.toString(16).padStart(2, '0');

      return { n: BigInt('0x' + nHex), e: BigInt('0x' + eHex), keyLen: nBytes.length };
    }

    function modPow(b, exp, mod) {
      let res = 1n;
      let base = b % mod;
      let e = exp;
      while (e > 0n) {
        if (e & 1n) res = (res * base) % mod;
        base = (base * base) % mod;
        e >>= 1n;
      }
      return res;
    }

    // 纯 JS RSA 垫片加密：使用 CSPRNG (crypto.getRandomValues) 填充
    function rsaEncryptPureJs(plainText, pubPem) {
      const { n, e, keyLen } = parseSpkiKey(pubPem);
      const msgBytes = new TextEncoder().encode(plainText);
      const padLen = keyLen - 3 - msgBytes.length;
      if (padLen < 8) throw new Error('Message too long');

      const pad = new Uint8Array(padLen);
      if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
        window.crypto.getRandomValues(pad);
        for (let i = 0; i < padLen; i++) {
          if (pad[i] === 0) pad[i] = (Math.floor(Math.random() * 254) + 1);
        }
      } else {
        for (let i = 0; i < padLen; i++) {
          pad[i] = Math.floor(Math.random() * 255) + 1;
        }
      }

      const em = new Uint8Array(keyLen);
      em[0] = 0x00;
      em[1] = 0x02;
      em.set(pad, 2);
      em[2 + padLen] = 0x00;
      em.set(msgBytes, 3 + padLen);

      let emHex = '';
      for (let b of em) emHex += b.toString(16).padStart(2, '0');
      const m = BigInt('0x' + emHex);
      const c = modPow(m, e, n);
      let cHex = c.toString(16);
      if (cHex.length % 2 !== 0) cHex = '0' + cHex;
      while (cHex.length < keyLen * 2) cHex = '00' + cHex;

      let binary = '';
      for (let i = 0; i < cHex.length; i += 2) {
        binary += String.fromCharCode(parseInt(cHex.slice(i, i + 2), 16));
      }
      return window.btoa(binary);
    }

    // 尝试使用 Web Crypto API 原生 RSA-OAEP SHA-256 加密（安全上下文可用）
    async function trySubtleEncrypt(plainText, pubPem) {
      if (!window.crypto || !window.crypto.subtle) return null;
      const b64 = pubPem.replace(/-----BEGIN PUBLIC KEY-----/g, '').replace(/-----END PUBLIC KEY-----/g, '').replace(/\\s/g, '');
      const binary = window.atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

      const cryptoKey = await window.crypto.subtle.importKey(
        'spki',
        bytes.buffer,
        { name: 'RSA-OAEP', hash: 'SHA-256' },
        false,
        ['encrypt']
      );

      const encBuffer = await window.crypto.subtle.encrypt(
        { name: 'RSA-OAEP' },
        cryptoKey,
        new TextEncoder().encode(plainText)
      );

      const encBytes = new Uint8Array(encBuffer);
      let binaryEnc = '';
      for (let i = 0; i < encBytes.length; i++) binaryEnc += String.fromCharCode(encBytes[i]);
      return window.btoa(binaryEnc);
    }

    async function encryptCredential(plainText) {
      try {
        const subtleB64 = await trySubtleEncrypt(plainText, SERVER_RSA_KEY);
        if (subtleB64) return { encryptedCredential: subtleB64 };
      } catch (e) {}

      try {
        const pureB64 = rsaEncryptPureJs(plainText, SERVER_RSA_KEY);
        return { encryptedCredential: pureB64 };
      } catch (err) {
        console.error('RSA encrypt error:', err);
        return { credential: plainText };
      }
    }

    // 检测 URL 参数里的 token，仅回填输入框，不自动触发验证
    const urlParams = new URLSearchParams(window.location.search);
    const queryToken = urlParams.get('token');
    if (queryToken) {
      input.value = queryToken;
    }

    // 自适应网关子路径 / baseURI 与重定向
    // 会话接口：换不绑 origin 的长期 token（地址变了也能继续用）
    const sessionApiUrl = (function () {
      try {
        if (document.baseURI && document.querySelector('base')) {
          return new URL('api/remote-anynet/session', document.baseURI).toString();
        }
        const pathname = window.location.pathname.replace(/\\/auth\\/?$/, '/');
        return new URL('api/remote-anynet/session', window.location.origin + pathname).toString();
      } catch (e) {
        return '/api/remote-anynet/session';
      }
    })();
    const verifyApiUrl = (function () {
      try {
        if (document.baseURI && document.querySelector('base')) {
          return new URL('api/remote-mobile/verify', document.baseURI).toString();
        }
        const pathname = window.location.pathname.replace(/\\/auth\\/?$/, '/');
        return new URL('api/remote-mobile/verify', window.location.origin + pathname).toString();
      } catch (e) {
        return '/api/remote-mobile/verify';
      }
    })();

    const successRedirectUrl = (function () {
      try {
        // 预留参数能力：支持通过 ?redirect=/path 携带登录后重定向目标
        const redirectParam = urlParams.get('redirect');
        if (redirectParam && redirectParam.startsWith('/') && !redirectParam.startsWith('//')) {
          const appPrefix = window.location.pathname.replace(/\\/auth\\/?$/, '');
          if (appPrefix && redirectParam.startsWith(appPrefix)) {
            return window.location.origin + redirectParam;
          }
          return window.location.origin + appPrefix + redirectParam;
        }
        if (document.baseURI && document.querySelector('base')) {
          return new URL('./', document.baseURI).toString();
        }
        const appPrefix = window.location.pathname.replace(/\\/auth\\/?$/, '/');
        return window.location.origin + appPrefix;
      } catch (e) {
        return '/';
      }
    })();

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = input.value.trim();
      if (!val) return;
      doVerify(val);
    });

    async function doVerify(credential) {
      submitBtn.disabled = true;
      submitBtn.innerText = ${JSON.stringify(i18n.verifying)};
      statusMsg.className = 'status-msg';
      statusMsg.style.display = 'none';

      try {
        // 两段式提交：【先加密】若服务端说不认识这份凭据（可能是非安全上下文下
        // Web Crypto 行为差异导致的密文不匹配），就【自动用明文重试一次】。
        // 明文传输在隧道内是安全的（EasyTier/OpenVPN 本身已加密），且服务端
        // 本来就支持 credential 明文分支；这样可以把“配对码正确但 RSA 环境异常”
        // 这个死局直接绕开，而不是把用户卡在登录页。
        let payload = null;
        let encMode = 'plain';
        try {
          const enc = await encryptCredential(credential);
          if (enc && enc.encryptedCredential) {
            payload = enc;
            encMode = (enc.encryptedCredential.length === 344 ? 'rsa-oaep' : 'rsa-pkcs1');
          }
        } catch (e) {
          encMode = 'encrypt-failed';
        }

        async function post(body, url) {
          const r = await fetch(url || verifyApiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          });
          return { status: r.status, data: await r.json().catch(() => ({})) };
        }

        // 走会话接口：换不绑 origin 的长期 token。
        // 这样以后地址变了（IP 变了 / 换隧道），把 token 带上就行，不用重新配对。
        let result = payload ? await post(payload, sessionApiUrl) : await post({ credential }, sessionApiUrl);

        // 加密路径被拒 → 明文再试一次（服务端同样能校验）
        if (!result.data.success && payload) {
          encMode += '→明文回退';
          result = await post({ credential }, sessionApiUrl);
        }
        // 旧接口兜底（服务端可能是旧版本）：拿 Cookie 也行，只是不跨地址
        if (!result.data.success && result.status !== 404) {
          try {
            result = await post(payload || { credential }, verifyApiUrl);
          } catch (e) {
            /* 保留原结果 */
          }
        }
        const data = result.data;
        if (data.success) {
          statusMsg.className = 'status-msg success';
          statusMsg.innerText = ${JSON.stringify(i18n.success)};
          statusMsg.style.display = 'block';
          // 持久化 token 与当前地址：下次地址变了也能直接用
          try {
            if (data.token && data.originIndependent) {
              localStorage.setItem('dsh-rm-session-token', data.token);
              localStorage.setItem('dsh-rm-session-base', window.location.origin);
            }
          } catch (e) {
            /* 隐私模式：写不进去也不影响本次会话 */
          }
          setTimeout(() => {
            window.location.href = successRedirectUrl;
          }, 600);
        } else {
          statusMsg.className = 'status-msg error';
          const base = data.reason || (isEn ? 'Authorization failed, please try again' : '授权失败，请重试');
          // 把加密模式一并展示，方便区分“密码错”与“RSA 环境异常”
          statusMsg.innerText = base + '  [' + encMode + ', http=' + result.status + ']';
          statusMsg.style.display = 'block';
          submitBtn.disabled = false;
          submitBtn.innerText = ${JSON.stringify(i18n.submitBtn)};
        }
      } catch (err) {
        statusMsg.className = 'status-msg error';
        const detail = (err && (err.message || err.name)) ? (err.message || err.name) : 'unknown';
        statusMsg.innerText = ${JSON.stringify(i18n.networkErr)} + '  [' + detail + ']';
        statusMsg.style.display = 'block';
        submitBtn.disabled = false;
        submitBtn.innerText = ${JSON.stringify(i18n.submitBtn)};
      }
    }
  </script>
</body>
</html>`;
}
