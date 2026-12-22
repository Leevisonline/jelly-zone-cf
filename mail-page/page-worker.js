const DEFAULT_DOMAINS = ['jelly.us.ci', 'nordly.cc.cd', 'kivon.ccwu.cc', 'orlan.cc.cd', 'maildrop.cc.cd', 'linkmesh.pp.ua', 'linknode.pp.ua'];
const INBOX_URL = 'https://mail.062450.xyz';
const FIRST = ['alex','ryan','emma','lucas','mia','noah','ava','ethan','lily','owen','ruby','leo','nina','adam','sara','ivan','zoe','max','ella','hugo','clara','felix','maya','oscar','tara','victor','wendy','yuki','kenji','priya'];
const LAST = ['morgan','kim','park','lee','wang','chen','liu','tanaka','sato','brown','wilson','taylor','moore','clark','hall','young','king','wright','scott','green','adams','baker','hill','ross','ward','cox','reed','bell','gray','webb'];

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const rnd = n => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
const pick = a => a[rnd(a.length)];
const chars = n => { const c = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; for (let i = 0; i < n; i++) s += c[rnd(c.length)]; return s; };

function domains(env) {
  return env.DOMAINS ? env.DOMAINS.split(',').map(s => s.trim()).filter(Boolean) : DEFAULT_DOMAINS;
}

function makeAddress(env, mode, project, lastDomain) {
  const pool = domains(env).filter(d => d !== lastDomain);
  const domain = pick(pool.length ? pool : domains(env));
  let prefix;
  if (mode === 'rand') {
    prefix = chars(10);
  } else if (mode === 'tag') {
    const p = (project || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 12);
    prefix = (p ? p + '-' : '') + chars(6);
  } else {
    const f = pick(FIRST), l = pick(LAST), d = String(10 + rnd(9890));
    prefix = pick([`${f}.${l}${d}`, `${f}${l}${d}`, `${f[0]}.${l}${d}`, `${f}_${l}${d.slice(0, 2)}`]);
  }
  return { addr: `${prefix}@${domain}`, domain };
}

async function getList(env) {
  try { return JSON.parse(await env.BOT_KV.get('addrs') || '[]'); } catch { return []; }
}

// ---------- 网页取件页 (bot.062450.xyz) ----------
// 需要 Secret PAGE_PIN: 页面和 API 都要 PIN, 防止别人看你的邮件
function pinOk(request, env) {
  if (!env.PAGE_PIN) return false;
  const given = request.headers.get('x-pin') || '';
  let diff = given.length ^ env.PAGE_PIN.length;
  for (let i = 0; i < Math.max(given.length, env.PAGE_PIN.length); i++) {
    diff |= (given.charCodeAt(i) || 0) ^ (env.PAGE_PIN.charCodeAt(i) || 0);
  }
  return diff === 0;
}

// PIN 猜错节流: 同一 IP 10 分钟内错 10 次就封 10 分钟 (Cache API, 按机房就近生效)
async function pinFailCount(request) {
  try {
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    const hit = await caches.default.match('https://pin-throttle.invalid/' + ip);
    return hit ? parseInt(await hit.text(), 10) || 0 : 0;
  } catch { return 0; }
}
async function pinFailRecord(request, count) {
  try {
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    await caches.default.put('https://pin-throttle.invalid/' + ip,
      new Response(String(count), { headers: { 'Cache-Control': 'max-age=600' } }));
  } catch {}
}

// ---------- 邮件详情: HTML 正文里的图片/二维码/链接/附件 ----------
// 列表只查纯文本, 带二维码的激活邮件多是 HTML-only, 必须单独取 content
const MAIL_ORIGIN = 'https://mail.062450.xyz';
function decodeEnt(t) {
  return String(t || '')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}
function stripHtml(html) {
  return decodeEnt(String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}
function resolveMailUrl(src, attByCid) {
  let u = decodeEnt(src || '').trim();
  if (!u) return '';
  if (u.startsWith('{{domain}}')) return MAIL_ORIGIN + '/' + u.slice(10).replace(/^\/+/, '');
  if (/^cid:/i.test(u)) {
    const att = attByCid[u.slice(4).replace(/^<|>$/g, '')];
    return att ? MAIL_ORIGIN + '/' + String(att.key).replace(/^\/+/, '') : '';
  }
  if (u.startsWith('//')) return 'https:' + u;
  if (u.startsWith('/')) return MAIL_ORIGIN + u;
  if (/^data:image\//i.test(u)) return u.length <= 2000000 ? u : '';
  if (/^https?:\/\//i.test(u)) return u;
  return '';
}
function extractImages(html, attByCid) {
  const out = [], seen = new Set();
  const push = src => {
    const url = resolveMailUrl(src, attByCid);
    if (url && !seen.has(url) && out.length < 20) { seen.add(url); out.push(url); }
  };
  const re = /<img\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html || ''))) {
    const tag = m[0];
    const w = parseInt((tag.match(/\bwidth\s*=\s*["']?(\d+)/i) || [])[1] || '0', 10);
    const h = parseInt((tag.match(/\bheight\s*=\s*["']?(\d+)/i) || [])[1] || '0', 10);
    if (w > 0 && w <= 2 && h > 0 && h <= 2) continue; // 跟踪像素
    push((tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i) || [])[1]
      || (tag.match(/\bsrc\s*=\s*([^\s>]+)/i) || [])[1]
      || (tag.match(/\bdata-src\s*=\s*["']([^"']+)["']/i) || [])[1] || '');
    const srcset = (tag.match(/\bsrcset\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (srcset) push(srcset.split(',')[0].trim().split(/\s+/)[0]);
  }
  // 背景图 (style="background-image:url(...)" / background="...")
  const bg = /url\(\s*["']?([^"')]+)["']?\s*\)/gi;
  while ((m = bg.exec(html || ''))) push(m[1]);
  const bgAttr = /\bbackground\s*=\s*["']([^"']+)["']/gi;
  while ((m = bgAttr.exec(html || ''))) push(m[1]);
  return out;
}
// 服务端把图片抓下来内嵌成 data URI: 绕开防盗链 / http 混合内容 / 附件公开链接失效
async function inlineImages(urls, limit = 10) {
  const out = [];
  let total = 0;
  for (const u of urls.slice(0, limit)) {
    if (u.startsWith('data:')) { out.push(u); continue; }
    try {
      const resp = await fetch(u, { signal: AbortSignal.timeout(8000), redirect: 'follow' });
      const type = (resp.headers.get('content-type') || '').split(';')[0].trim();
      if (!resp.ok || !/^image\//i.test(type)) { out.push(u); continue; }
      const buf = await resp.arrayBuffer();
      if (buf.byteLength > 1500000 || total + buf.byteLength > 3000000) { out.push(u); continue; }
      total += buf.byteLength;
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 32768) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
      }
      out.push(`data:${type};base64,${btoa(bin)}`);
    } catch { out.push(u); }
  }
  return out;
}
// 原始 HTML 邮件的临时签名链接 (iframe 无法带 PIN 头, 用 10 分钟 HMAC token)
async function mailHtmlToken(env, id, addr, exp) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.PAGE_PIN),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}|${addr}|${exp}`));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
// 原始邮件里的外链图: 服务端抓下来内嵌, 绕开防盗链/http混合内容/相对路径
async function inlineMailHtmlImages(html, attByCid) {
  let h = String(html || '');
  const srcs = [];
  const seen = new Set();
  const collect = raw => {
    const u = (raw || '').trim();
    if (u && !seen.has(u) && srcs.length < 15) { seen.add(u); srcs.push(u); }
  };
  let m;
  const imgRe = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
  while ((m = imgRe.exec(h))) collect(m[1] || m[2] || m[3]);
  const bgRe = /url\(\s*["']?([^"')]+)["']?\s*\)/gi;
  while ((m = bgRe.exec(h))) collect(m[1]);
  if (!srcs.length) return h;
  const resolved = srcs.map(u => resolveMailUrl(u, attByCid));
  const inlined = await inlineImages(resolved.filter(Boolean), 15);
  let i = 0;
  const map = {};
  srcs.forEach((u, idx) => { if (resolved[idx]) map[u] = inlined[i++]; });
  for (const [raw, data] of Object.entries(map)) {
    if (!data || data === raw) continue;
    h = h.split(raw).join(data);
    const dec = decodeEnt(raw);
    if (dec !== raw) h = h.split(dec).join(data);
  }
  return h;
}
function sanitizeMailHtml(html, attByCid) {
  let h = String(html || '');
  h = h.replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<(iframe|object|embed|form|base|link|meta\b[^>]*http-equiv)[\s\S]*?(?:<\/\1>|\/?>)/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1=$2#$2');
  h = h.split('{{domain}}').join(MAIL_ORIGIN + '/');
  h = h.replace(/(src\s*=\s*["'])cid:([^"']+)(["'])/gi, (m0, a, cid, b) => {
    const att = attByCid[cid.replace(/^<|>$/g, '')];
    return att ? a + MAIL_ORIGIN + '/' + String(att.key).replace(/^\/+/, '') + b : m0;
  });
  const inject = '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<style>html,body{margin:0;padding:8px;background:#fff;color:#111;'
    + 'font-family:-apple-system,system-ui,sans-serif;word-break:break-word}'
    + 'img{max-width:100%!important;height:auto!important}table{max-width:100%!important}</style>';
  if (/<head[^>]*>/i.test(h)) h = h.replace(/<head[^>]*>/i, m0 => m0 + inject);
  else h = inject + h;
  return h;
}
function extractLinks(html) {
  const out = [], seen = new Set();
  const re = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html || '')) && out.length < 30) {
    const url = decodeEnt(m[1]).trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, text: stripHtml(m[2]).slice(0, 80) || url });
  }
  return out;
}

function extractCode(subject, text) {
  const s = `${subject || ''} ${text || ''}`;
  const m = s.match(/(?:验证码|校验码|code|otp|pin)[^\d]{0,12}(\d{4,8})/i) || s.match(/\b(\d{6})\b/);
  return m ? m[1] : '';
}

async function api(request, env, url) {
  if (!env.PAGE_PIN) return Response.json({ error: 'PAGE_PIN 未设置' }, { status: 503 });
  if (url.pathname === '/api/mailhtml') {
    const addr = (url.searchParams.get('addr') || '').toLowerCase();
    const id = parseInt(url.searchParams.get('id') || '0', 10);
    const exp = parseInt(url.searchParams.get('exp') || '0', 10);
    const t = url.searchParams.get('t') || '';
    if (!id || !addr.includes('@') || exp < Date.now()
      || t !== await mailHtmlToken(env, id, addr, exp)) {
      return new Response('链接已过期, 回取件页重新点开这封邮件', { status: 403 });
    }
    const r = await env.DB.prepare(
      `SELECT content FROM email WHERE email_id = ? AND type = 0 AND is_del = 0
         AND (lower(to_email) = ? OR lower(recipient) LIKE ?)`
    ).bind(id, addr, `%${addr}%`).first();
    if (!r) return new Response('邮件不存在', { status: 404 });
    let atts = [];
    try {
      const q = await env.DB.prepare(
        'SELECT key, content_id FROM attachments WHERE email_id = ?').bind(id).all();
      atts = q.results || [];
    } catch { atts = []; }
    const attByCid = {};
    for (const a of atts) {
      if (a.content_id) attByCid[String(a.content_id).replace(/^<|>$/g, '')] = a;
    }
    return new Response(sanitizeMailHtml(await inlineMailHtmlImages(r.content, attByCid), attByCid), {
      headers: {
        'Content-Type': 'text/html;charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline' https:; font-src https: data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
      },
    });
  }
  if (!pinOk(request, env)) {
    const fails = await pinFailCount(request);
    if (fails >= 10) return Response.json({ error: '尝试太多次, 10 分钟后再试' }, { status: 429 });
    await pinFailRecord(request, fails + 1);
    await new Promise(r => setTimeout(r, 1200));
    return Response.json({ error: 'PIN 不对' }, { status: 401 });
  }

  if (url.pathname === '/api/generate' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const lastDomain = await env.BOT_KV.get('last_domain') || '';
    const { addr, domain } = makeAddress(env, body.mode || 'person', body.project || '', lastDomain);
    await env.BOT_KV.put('last_domain', domain);
    const list = await getList(env);
    list.unshift({ addr, ts: Date.now(), mode: body.mode || 'person', project: body.project || '' });
    await env.BOT_KV.put('addrs', JSON.stringify(list.slice(0, 50)));
    return Response.json({ addr });
  }

  if (url.pathname === '/api/addrs') {
    return Response.json({ addrs: (await getList(env)).slice(0, 20) });
  }

  if (url.pathname === '/api/inbox') {
    const addr = (url.searchParams.get('addr') || '').toLowerCase();
    if (!addr.includes('@')) return Response.json({ error: 'addr 不对' }, { status: 400 });
    const { results } = await env.DB.prepare(
      `SELECT email_id, send_email, name, subject, to_email, recipient, create_time, text,
              length(coalesce(content, '')) AS html_len
       FROM email WHERE type = 0 AND is_del = 0 AND (lower(to_email) = ? OR lower(recipient) LIKE ?)
       ORDER BY email_id DESC LIMIT 20`
    ).bind(addr, `%${addr}%`).all();
    return Response.json({
      mails: results.map(r => ({
        id: r.email_id, from: r.send_email, name: r.name, subject: r.subject,
        time: r.create_time, text: (r.text || '').slice(0, 4000),
        htmlLen: r.html_len || 0,
        code: extractCode(r.subject, r.text),
      })),
    });
  }

  if (url.pathname === '/api/mail') {
    const addr = (url.searchParams.get('addr') || '').toLowerCase();
    const id = parseInt(url.searchParams.get('id') || '0', 10);
    if (!addr.includes('@') || !id) return Response.json({ error: '参数不对' }, { status: 400 });
    const r = await env.DB.prepare(
      `SELECT email_id, send_email, name, subject, create_time, text, content
       FROM email WHERE email_id = ? AND type = 0 AND is_del = 0
         AND (lower(to_email) = ? OR lower(recipient) LIKE ?)`
    ).bind(id, addr, `%${addr}%`).first();
    if (!r) return Response.json({ error: '邮件不存在' }, { status: 404 });
    let atts = [];
    try {
      const q = await env.DB.prepare(
        `SELECT att_id, key, filename, mime_type, size, content_id
         FROM attachments WHERE email_id = ? ORDER BY att_id`
      ).bind(id).all();
      atts = q.results || [];
    } catch { atts = []; }
    const attByCid = {};
    for (const a of atts) {
      if (a.content_id) attByCid[String(a.content_id).replace(/^<|>$/g, '')] = a;
    }
    const images = extractImages(r.content, attByCid);
    const attachments = atts.map(a => ({
      name: a.filename || '附件', mime: a.mime_type || '', size: a.size || 0,
      url: MAIL_ORIGIN + '/' + String(a.key).replace(/^\/+/, ''),
    }));
    // 图片附件 (如二维码 PNG) 直接并入图片区显示
    for (const a of attachments) {
      if (/^image\//i.test(a.mime) && !images.includes(a.url)) images.push(a.url);
    }
    const bodyText = (r.text || '').trim() || stripHtml(r.content);
    const exp = Date.now() + 10 * 60 * 1000;
    const token = r.content ? await mailHtmlToken(env, id, addr, exp) : '';
    return Response.json({
      id: r.email_id, subject: r.subject, from: r.send_email, name: r.name,
      time: r.create_time, text: bodyText.slice(0, 20000),
      images: await inlineImages(images),
      links: extractLinks(r.content), attachments,
      htmlUrl: token ? `/api/mailhtml?id=${id}&addr=${encodeURIComponent(addr)}&exp=${exp}&t=${token}` : '',
      code: extractCode(r.subject, bodyText),
    });
  }

  if (url.pathname === '/api/delete' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const list = (await getList(env)).filter(a => a.addr !== body.addr);
    await env.BOT_KV.put('addrs', JSON.stringify(list));
    return Response.json({ ok: true });
  }

  return Response.json({ error: 'not found' }, { status: 404 });
}

const PAGE_HTML = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Jelly Mail 取件</title>
<style>
:root{--bg:#0f1117;--card:#1a1d27;--card2:#222636;--text:#f2f3f7;--muted:#9aa3b8;--line:#2c3145;--acc:#7c5cff;--acc2:#00c2a8;--ok:#22c55e;--warn:#f59e0b}
@media(prefers-color-scheme:light){:root{--bg:#eef0f7;--card:#ffffff;--card2:#f3f4fb;--text:#14161f;--muted:#6b7288;--line:#e2e5f0}}
*{box-sizing:border-box}
body{font-family:-apple-system,system-ui,"PingFang SC","Microsoft YaHei",sans-serif;margin:0;background:var(--bg);color:var(--text)}
.wrap{max-width:680px;margin:0 auto;padding:18px 14px 60px}
.hero{background:linear-gradient(135deg,#7c5cff,#00c2a8);border-radius:20px;padding:20px;color:#fff;box-shadow:0 10px 30px rgba(124,92,255,.35)}
.hero h1{margin:0;font-size:24px;letter-spacing:.5px}
.hero p{margin:6px 0 0;opacity:.92;font-size:13px}
.card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:16px;margin:14px 0;box-shadow:0 4px 18px rgba(0,0,0,.12)}
.card h3{margin:0 0 10px;font-size:15px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.addr{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:18px;font-weight:700;word-break:break-all;background:var(--card2);border:1px dashed var(--line);border-radius:12px;padding:12px}
button{font-size:15px;padding:10px 16px;border-radius:12px;border:0;background:linear-gradient(135deg,var(--acc),#9a7bff);color:#fff;cursor:pointer;margin:6px 6px 0 0;font-weight:600}
button:active{transform:scale(.98)}
button.sub{background:var(--card2);color:var(--text);border:1px solid var(--line)}
button.small{font-size:13px;padding:6px 12px;border-radius:999px;margin:0}
input,select{font-size:15px;padding:11px;border-radius:12px;border:1px solid var(--line);background:var(--card2);color:var(--text);margin:8px 0 0;width:100%}
.row{display:flex;gap:8px}.row>*{flex:1}
.meta{color:var(--muted);font-size:13px}
.dot{width:9px;height:9px;border-radius:50%;background:var(--ok);display:inline-block;animation:pulse 1.6s infinite}
@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(34,197,94,.5)}70%{box-shadow:0 0 0 8px rgba(34,197,94,0)}100%{box-shadow:0 0 0 0 rgba(34,197,94,0)}}
.badge{background:var(--acc);color:#fff;border-radius:999px;padding:1px 9px;font-size:12px;font-weight:700}
.spacer{flex:1}
.mail{border:1px solid var(--line);border-radius:14px;padding:12px;margin:10px 0;cursor:pointer;background:var(--card2)}
.mail:hover{border-color:var(--acc)}
.mail.new{border-color:var(--ok);animation:glow 1.2s ease-in-out 3}
@keyframes glow{0%,100%{box-shadow:0 0 0 0 rgba(34,197,94,0)}50%{box-shadow:0 0 0 5px rgba(34,197,94,.35)}}
.newtag{background:var(--ok);color:#fff;border-radius:6px;padding:1px 7px;font-size:11px;font-weight:800;vertical-align:2px}
.subj{font-weight:700;font-size:16px;word-break:break-word}
.code{display:inline-block;background:linear-gradient(135deg,#f59e0b,#f97316);color:#fff;border-radius:10px;padding:3px 12px;font-weight:800;font-size:18px;letter-spacing:2px;margin:6px 0 2px;cursor:pointer}
.code small{font-size:11px;letter-spacing:0;font-weight:600;opacity:.9}
.detail{margin-top:10px;border-top:1px dashed var(--line);padding-top:10px;cursor:default}
.detail .hint{color:var(--muted);font-size:12px;margin:8px 0 4px}
.mailimg{display:block;max-width:100%;height:auto;border-radius:10px;margin:8px auto;background:#fff}
.attlink{display:block;padding:10px 12px;border:1px solid var(--line);border-radius:10px;margin:8px 0;color:var(--text);text-decoration:none;background:var(--card);word-break:break-all;font-size:14px}
.linkrow{display:flex;gap:8px;align-items:center;margin:8px 0}
.linkrow a{flex:1;color:var(--acc);word-break:break-all;font-size:14px}
.mailframe{width:100%;height:70vh;border:1px solid var(--line);border-radius:10px;background:#fff;margin-top:8px}
.openhint{color:var(--acc);font-size:12px;font-weight:700;margin-top:6px}
pre{white-space:pre-wrap;word-break:break-word;font-family:inherit;background:var(--card);border-radius:10px;padding:10px;margin:10px 0 0;font-size:14px;line-height:1.55}
.empty{text-align:center;color:var(--muted);padding:26px 10px;font-size:14px}
.empty .big{font-size:38px;display:block;margin-bottom:8px}
.addrItem{padding:10px 12px;border:1px solid var(--line);border-radius:12px;margin:8px 0;cursor:pointer;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px;word-break:break-all;background:var(--card2)}
.addrItem.cur{border-color:var(--acc);outline:2px solid rgba(124,92,255,.35)}
#alert{position:fixed;left:50%;top:14px;transform:translate(-50%,-160%);width:min(640px,calc(100% - 24px));z-index:99;background:linear-gradient(135deg,#16a34a,#00c2a8);color:#fff;border-radius:18px;padding:16px 18px;box-shadow:0 16px 44px rgba(0,0,0,.45);transition:transform .35s cubic-bezier(.2,.9,.3,1.2)}
#alert.show{transform:translate(-50%,0)}
#alert .t{font-size:19px;font-weight:800}
#alert .s{margin-top:4px;font-size:14px;word-break:break-word;opacity:.96}
#alert .bigcode{font-size:30px;font-weight:900;letter-spacing:4px;margin-top:6px}
#alert button{background:rgba(255,255,255,.22);border:1px solid rgba(255,255,255,.55);margin-top:10px}
#toast{position:fixed;left:50%;bottom:26px;transform:translate(-50%,80px);background:#14161f;color:#fff;padding:10px 18px;border-radius:999px;font-size:14px;z-index:100;transition:transform .3s;box-shadow:0 8px 24px rgba(0,0,0,.4)}
#toast.show{transform:translate(-50%,0)}
</style></head><body>
<div id="alert">
<div class="t">🔔 新邮件到了</div>
<div class="s" id="alertSubj"></div>
<div class="bigcode" id="alertCode" style="display:none"></div>
<div>
<button id="alertCopy" style="display:none">📋 复制验证码</button>
<button id="alertView">👀 查看邮件</button>
<button id="alertClose">✕ 关闭</button>
</div>
</div>
<div class="wrap">
<div class="hero"><h1>📬 Jelly Mail 取件</h1><p>生成随机邮箱 · 新邮件自动提醒（提示音 + 弹窗）· 点验证码即可复制</p></div>
<div class="card" id="login">
<h3>🔐 输入 PIN 进入</h3>
<input id="pin" type="password" placeholder="PIN" autocomplete="current-password">
<button onclick="savePin()">进入</button>
</div>
<div id="app" style="display:none">
<div class="card">
<h3>✉️ 当前邮箱</h3>
<div class="addr" id="addr">点下面生成一个邮箱</div>
<div class="row">
<select id="mode"><option value="person">拟人</option><option value="tag">项目标记</option><option value="rand">纯随机</option></select>
<input id="proj" placeholder="项目名（可选）">
</div>
<button onclick="gen()">➕ 生成新邮箱</button>
<button class="sub" onclick="copyAddr()">📋 复制地址</button>
</div>
<div class="card" id="inboxCard">
<h3><span class="dot"></span> 收件箱 <span class="badge" id="count">0</span>
<span class="meta" id="checked"></span><span class="spacer"></span>
<button class="small sub" id="soundBtn" onclick="toggleSound()"></button>
<button class="small sub" onclick="testSound()">试听</button>
<button class="small sub" id="notifBtn" onclick="askNotif()" style="display:none">开启系统通知</button>
<button class="small sub" onclick="loadInbox(true)">🔄 刷新</button></h3>
<div class="meta">每 5 秒自动检查 · 有新邮件会响提示音并弹窗 · 保持本页打开即可</div>
<div id="inbox"><div class="empty"><span class="big">📭</span>暂无邮件，等待中…</div></div>
</div>
<div class="card"><h3>🕘 最近生成的地址</h3><div class="meta">点选切换查看该地址的邮件</div><div id="addrs"></div></div>
</div>
</div>
<div id="toast"></div>
<script>
var addr='', known={}, firstLoad=true, audioCtx=null, titleTimer=null, lastCode='';
var lastMails=[], lastSig='', openId=0, detailCache={}, lastToggleAt=0;
function pin(){return localStorage.getItem('jelly_pin')||''}
function savePin(){localStorage.setItem('jelly_pin',document.getElementById('pin').value);unlockAudio();show()}
function show(){if(pin()){document.getElementById('login').style.display='none';document.getElementById('app').style.display='block';loadAddrs();updateSoundBtn();updateNotifBtn()}}
function api(p,opt){opt=opt||{};opt.headers={'x-pin':pin(),'Content-Type':'application/json'};return fetch(p,opt).then(function(r){return r.json()})}
function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;')}
function toast(t){var e=document.getElementById('toast');e.textContent=t;e.classList.add('show');setTimeout(function(){e.classList.remove('show')},1800)}
function copyText(t,msg){if(!t)return;navigator.clipboard.writeText(t).then(function(){toast(msg||'已复制')})}
// ---- 提示音 (WebAudio 合成, 无需音频文件) ----
function soundOn(){return localStorage.getItem('jelly_sound')!=='off'}
function updateSoundBtn(){document.getElementById('soundBtn').textContent=soundOn()?'🔊 提示音开':'🔇 提示音关'}
function toggleSound(){localStorage.setItem('jelly_sound',soundOn()?'off':'on');updateSoundBtn();if(soundOn())testSound()}
function unlockAudio(){try{if(!audioCtx)audioCtx=new (window.AudioContext||window.webkitAudioContext)();if(audioCtx.state==='suspended')audioCtx.resume()}catch(e){}}
document.addEventListener('click',unlockAudio);
function ding(freq,delay,dur){var o=audioCtx.createOscillator(),g=audioCtx.createGain();o.type='sine';o.frequency.value=freq;var t=audioCtx.currentTime+delay;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.35,t+.02);g.gain.exponentialRampToValueAtTime(.001,t+dur);o.connect(g);g.connect(audioCtx.destination);o.start(t);o.stop(t+dur+.05)}
function playSound(){if(!soundOn())return;unlockAudio();if(!audioCtx)return;ding(880,0,.35);ding(1318,.16,.45);ding(880,.55,.35);ding(1318,.71,.6)}
function testSound(){unlockAudio();var was=soundOn();if(!was)localStorage.setItem('jelly_sound','on');playSound();if(!was){localStorage.setItem('jelly_sound','off')}toast('🔔 提示音就是这个声音')}
// ---- 系统通知 ----
function updateNotifBtn(){var b=document.getElementById('notifBtn');if('Notification' in window&&Notification.permission==='default')b.style.display=''}
function askNotif(){if('Notification' in window)Notification.requestPermission().then(function(){updateNotifBtn();toast(Notification.permission==='granted'?'系统通知已开启':'未开启系统通知')})}
function sysNotify(m){try{if('Notification' in window&&Notification.permission==='granted'&&document.hidden){new Notification('📬 新邮件到了',{body:(m.subject||'')+(m.code?' 验证码 '+m.code:'')})}}catch(e){}}
// ---- 新邮件提醒 ----
function notifyNew(m){
playSound();
if(navigator.vibrate)navigator.vibrate([120,60,120]);
lastCode=m.code||'';
document.getElementById('alertSubj').textContent=(m.subject||'(无主题)')+' · 来自 '+(m.from||'');
var c=document.getElementById('alertCode'),b=document.getElementById('alertCopy');
if(m.code){c.textContent=m.code;c.style.display='block';b.style.display=''}else{c.style.display='none';b.style.display='none'}
document.getElementById('alert').classList.add('show');
sysNotify(m);
clearInterval(titleTimer);var flip=false;
titleTimer=setInterval(function(){document.title=flip?'Jelly Mail 取件':'🔔 新邮件到了!';flip=!flip},900);
}
function clearAlert(){document.getElementById('alert').classList.remove('show');clearInterval(titleTimer);document.title='Jelly Mail 取件'}
document.getElementById('alertClose').onclick=clearAlert;
document.getElementById('alertCopy').onclick=function(){copyText(lastCode,'验证码已复制')};
document.getElementById('alertView').onclick=function(){clearAlert();document.getElementById('inboxCard').scrollIntoView({behavior:'smooth'})};
window.addEventListener('focus',function(){clearInterval(titleTimer);document.title='Jelly Mail 取件'});
// ---- 邮箱 / 收件箱 ----
function gen(){unlockAudio();api('/api/generate',{method:'POST',body:JSON.stringify({mode:document.getElementById('mode').value,project:document.getElementById('proj').value})}).then(function(d){if(d.addr){setAddr(d.addr);loadAddrs();copyText(d.addr,'新邮箱已生成并复制')}else toast(d.error||'生成失败')})}
function setAddr(a){addr=a;known={};firstLoad=true;lastMails=[];lastSig='';openId=0;detailCache={};document.getElementById('addr').textContent=a;clearAlert();loadInbox();markCur()}
function copyAddr(){copyText(addr,'地址已复制')}
function markCur(){var els=document.querySelectorAll('.addrItem');els.forEach(function(e){e.classList.toggle('cur',e.getAttribute('data-addr')===addr)})}
function loadAddrs(){api('/api/addrs').then(function(d){var h='';(d.addrs||[]).forEach(function(a){h+='<div class="addrItem" data-addr="'+esc(a.addr)+'">'+esc(a.addr)+(a.project?' <span class="meta">· '+esc(a.project)+'</span>':'')+'</div>'});document.getElementById('addrs').innerHTML=h||'<div class="empty">暂无</div>';if(!addr&&d.addrs&&d.addrs[0])setAddr(d.addrs[0].addr);markCur()})}
function fitFrame(f){function fit(){try{var d=f.contentDocument;if(d&&d.body)f.style.height=Math.min(2200,Math.max(320,d.body.scrollHeight+24))+'px'}catch(e){}}fit();setTimeout(fit,800);setTimeout(fit,2000)}
function detailHtml(m){
var d=detailCache[m.id];
if(!d)return '<div class="detail"><div class="meta">正在打开邮件…</div></div>';
if(d.error)return '<div class="detail"><div class="meta">打开失败：'+esc(d.error)+'，再点一次重试</div></div>';
var h='<div class="detail">';
if(d.htmlUrl){
// 有 HTML 原件就直接显示原始邮件，不再堆抽取的文字/图片/链接
h+='<iframe class="mailframe" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" src="'+esc(d.htmlUrl)+'" onload="fitFrame(this)"></iframe>';
}else{
if(d.images&&d.images.length)d.images.forEach(function(u){h+='<a href="'+esc(u)+'" target="_blank" rel="noopener"><img class="mailimg" src="'+esc(u)+'" alt="邮件图片"></a>'});
if(d.text)h+='<pre>'+esc(d.text)+'</pre>';
if(!d.text&&!(d.images&&d.images.length))h+='<div class="meta">这封邮件没有可显示的正文</div>';
}
if(d.attachments&&d.attachments.length){
d.attachments.forEach(function(a){h+='<a class="attlink" href="'+esc(a.url)+'" target="_blank" rel="noopener">📎 '+esc(a.name)+(a.size?' · '+Math.max(1,Math.round(a.size/1024))+' KB':'')+'</a>'})}
h+='<button class="small sub" data-close="1" style="margin-top:12px">▲ 收起</button>';
return h+'</div>';
}
function renderInbox(freshIds){
var h='';
lastMails.forEach(function(m){
var isNew=freshIds&&freshIds.indexOf(m.id)>=0;
h+='<div class="mail'+(isNew?' new':'')+'" data-id="'+m.id+'">'
+'<div class="subj">'+(isNew?'<span class="newtag">NEW</span> ':'')+esc(m.subject||'(无主题)')+'</div>'
+(m.code?'<div><span class="code" data-code="'+esc(m.code)+'">'+esc(m.code)+' <small>点我复制</small></span></div>':'')
+'<div class="meta">'+esc(m.name||'')+' &lt;'+esc(m.from||'')+'&gt; · '+esc(m.time)+' UTC</div>'
+'<div class="openhint">'+(openId===m.id?'▲ 点此收起':'▼ 点开看邮件')+'</div>'
+(openId===m.id?detailHtml(m):'')
+'</div>'});
document.getElementById('inbox').innerHTML=h||'<div class="empty"><span class="big">📭</span>暂无邮件，等待中…<br>邮件到达会自动响铃提醒</div>';
}
function loadInbox(manual){if(!addr)return;api('/api/inbox?addr='+encodeURIComponent(addr)).then(function(d){
var mails=d.mails||[];
document.getElementById('count').textContent=mails.length;
var now=new Date();document.getElementById('checked').textContent='· 已检查 '+now.toTimeString().slice(0,8);
var fresh=[];
mails.forEach(function(m){if(!known[m.id]){fresh.push(m);known[m.id]=1}});
var sig=mails.map(function(m){return m.id}).join(',');
if(sig!==lastSig||manual){
lastSig=sig;lastMails=mails;
renderInbox(firstLoad?[]:fresh.map(function(m){return m.id}));
}
if(!firstLoad&&fresh.length)notifyNew(fresh[0]);
if(manual)toast('已刷新，共 '+mails.length+' 封');
firstLoad=false;
}).catch(function(){document.getElementById('checked').textContent='· 检查失败，稍后重试'})}
function toggleMail(id){
var now=Date.now();if(now-lastToggleAt<400)return;lastToggleAt=now;
if(openId===id){openId=0;renderInbox([]);return}
openId=id;renderInbox([]);
if(detailCache[id]&&!detailCache[id].error)return;
delete detailCache[id];
api('/api/mail?addr='+encodeURIComponent(addr)+'&id='+id).then(function(d){
detailCache[id]=d;if(openId===id)renderInbox([]);
}).catch(function(){detailCache[id]={error:'网络错误'};if(openId===id)renderInbox([])});
}
document.addEventListener('click',function(e){
var code=e.target.closest?e.target.closest('[data-code]'):null;
if(code){e.stopPropagation();copyText(code.getAttribute('data-code'),'验证码已复制');return}
var item=e.target.closest?e.target.closest('.addrItem'):null;
if(item){setAddr(item.getAttribute('data-addr'));return}
var cp=e.target.closest?e.target.closest('[data-copy]'):null;
if(cp){e.stopPropagation();copyText(cp.getAttribute('data-copy'),'链接已复制');return}
var closeBtn=e.target.closest?e.target.closest('[data-close]'):null;
if(closeBtn){e.stopPropagation();openId=0;lastToggleAt=Date.now();renderInbox([]);return}
if(e.target.closest&&e.target.closest('.detail'))return;
var mail=e.target.closest?e.target.closest('.mail'):null;
if(mail)toggleMail(parseInt(mail.getAttribute('data-id'),10));
});
setInterval(loadInbox,5000);show();
</script></body></html>`;

const SEC_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/') {
      return new Response(PAGE_HTML, { headers: { 'Content-Type': 'text/html;charset=utf-8', ...SEC_HEADERS } });
    }
    if (url.pathname === '/health') return new Response('jelly mail page ok');
    if (url.pathname.startsWith('/api/')) {
      const res = await api(request, env, url);
      if (url.pathname === '/api/mailhtml') return res;
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(SEC_HEADERS)) out.headers.set(k, v);
      return out;
    }
    return new Response('not found', { status: 404 });
  },
};
