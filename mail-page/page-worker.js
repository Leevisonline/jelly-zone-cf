const DEFAULT_DOMAINS = ['062450.xyz', 'jelly.us.ci', 'nordly.cc.cd', 'kivon.ccwu.cc', 'orlan.cc.cd', 'maildrop.cc.cd'];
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
  return env.PAGE_PIN && request.headers.get('x-pin') === env.PAGE_PIN;
}

function extractCode(subject, text) {
  const s = `${subject || ''} ${text || ''}`;
  const m = s.match(/(?:验证码|校验码|code|otp|pin)[^\d]{0,12}(\d{4,8})/i) || s.match(/\b(\d{6})\b/);
  return m ? m[1] : '';
}

async function api(request, env, url) {
  if (!env.PAGE_PIN) return Response.json({ error: 'PAGE_PIN 未设置' }, { status: 503 });
  if (!pinOk(request, env)) return Response.json({ error: 'PIN 不对' }, { status: 401 });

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
      `SELECT email_id, send_email, name, subject, to_email, recipient, create_time, text
       FROM email WHERE type = 0 AND is_del = 0 AND (lower(to_email) = ? OR lower(recipient) LIKE ?)
       ORDER BY email_id DESC LIMIT 20`
    ).bind(addr, `%${addr}%`).all();
    return Response.json({
      mails: results.map(r => ({
        id: r.email_id, from: r.send_email, name: r.name, subject: r.subject,
        time: r.create_time, text: (r.text || '').slice(0, 4000),
        code: extractCode(r.subject, r.text),
      })),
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
<title>Jelly Mail 取件</title>
<style>
body{font-family:-apple-system,system-ui,sans-serif;margin:0;padding:20px;max-width:640px;margin:auto;background:#111;color:#eee}
@media(prefers-color-scheme:light){body{background:#f7f7f7;color:#111}.card{background:#fff!important}}
.card{background:#1d1d1f;border-radius:16px;padding:16px;margin:12px 0}
.addr{font-size:18px;font-weight:600;word-break:break-all}
button{font-size:15px;padding:10px 16px;border-radius:10px;border:0;background:#7c5cff;color:#fff;cursor:pointer;margin:4px 4px 4px 0}
button.sub{background:#444}
input,select{font-size:15px;padding:10px;border-radius:10px;border:1px solid #555;background:transparent;color:inherit;margin:4px 0;width:100%;box-sizing:border-box}
.mail{border-top:1px solid #444;padding:10px 0;cursor:pointer}
.subj{font-weight:600}.meta{opacity:.65;font-size:13px}.code{background:#7c5cff;color:#fff;border-radius:8px;padding:2px 8px;font-weight:700}
pre{white-space:pre-wrap;word-break:break-word;font-family:inherit}
</style></head><body>
<h2>Jelly Mail 取件</h2>
<div class="card" id="login">
<input id="pin" type="password" placeholder="输入 PIN" autocomplete="current-password">
<button onclick="savePin()">进入</button>
</div>
<div id="app" style="display:none">
<div class="card">
<div class="addr" id="addr">点下面生成一个邮箱</div>
<select id="mode"><option value="person">拟人</option><option value="tag">项目标记</option><option value="rand">纯随机</option></select>
<input id="proj" placeholder="项目名(可选)">
<button onclick="gen()">➕ 生成新邮箱</button>
<button class="sub" onclick="copyAddr()">📋 复制</button>
<button class="sub" onclick="loadInbox()">🔄 刷新</button>
</div>
<div class="card"><div class="meta">收件箱(每 5 秒自动刷新)</div><div id="inbox">暂无邮件</div></div>
<div class="card"><div class="meta">最近生成的地址(点选切换)</div><div id="addrs"></div></div>
</div>
<script>
var addr='';
function pin(){return localStorage.getItem('jelly_pin')||''}
function savePin(){localStorage.setItem('jelly_pin',document.getElementById('pin').value);show()}
function show(){if(pin()){document.getElementById('login').style.display='none';document.getElementById('app').style.display='block';loadAddrs()}}
function api(p,opt){opt=opt||{};opt.headers={'x-pin':pin(),'Content-Type':'application/json'};return fetch(p,opt).then(function(r){return r.json()})}
function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;')}
function gen(){api('/api/generate',{method:'POST',body:JSON.stringify({mode:document.getElementById('mode').value,project:document.getElementById('proj').value})}).then(function(d){if(d.addr){setAddr(d.addr);loadAddrs()}else alert(d.error||'生成失败')})}
function setAddr(a){addr=a;document.getElementById('addr').textContent=a;loadInbox()}
function copyAddr(){if(addr)navigator.clipboard.writeText(addr)}
function loadAddrs(){api('/api/addrs').then(function(d){var h='';(d.addrs||[]).forEach(function(a){h+='<div class="mail" onclick="setAddr(\\''+a.addr+'\\')">'+esc(a.addr)+(a.project?' · '+esc(a.project):'')+'</div>'});document.getElementById('addrs').innerHTML=h||'暂无';if(!addr&&d.addrs&&d.addrs[0])setAddr(d.addrs[0].addr)})}
function loadInbox(){if(!addr)return;api('/api/inbox?addr='+encodeURIComponent(addr)).then(function(d){var h='';(d.mails||[]).forEach(function(m,i){h+='<div class="mail" onclick="var e=document.getElementById(\\'m'+i+'\\');e.style.display=e.style.display==\\'none\\'?\\'block\\':\\'none\\'"><div class="subj">'+esc(m.subject||'(无主题)')+(m.code?' <span class="code">'+m.code+'</span>':'')+'</div><div class="meta">'+esc(m.name||'')+' &lt;'+esc(m.from||'')+'&gt; · '+esc(m.time)+' UTC</div><pre id="m'+i+'" style="display:none">'+esc(m.text)+'</pre></div>'});document.getElementById('inbox').innerHTML=h||'暂无邮件,等一等自动刷新'})}
setInterval(loadInbox,5000);show();
</script></body></html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/') {
      return new Response(PAGE_HTML, { headers: { 'Content-Type': 'text/html;charset=utf-8' } });
    }
    if (url.pathname === '/health') return new Response('jelly mail page ok');
    if (url.pathname.startsWith('/api/')) return api(request, env, url);
    return new Response('not found', { status: 404 });
  },
};
