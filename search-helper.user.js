// ==UserScript==
// @name         밤호박 검색 도우미
// @namespace    bamhobak
// @version      1.0.16
// @description  네이버 검색: 블로그 이웃 수·카페 등급/개설일/회원 수·통합 20위 버튼·키워드 월 검색량
// @match        https://search.naver.com/*
// @match        https://m.search.naver.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      m.blog.naver.com
// @connect      apis.naver.com
// @connect      api.searchad.naver.com
// @run-at       document-idle
// @updateURL    https://bamhobak.github.io/search-helper/search-helper.meta.js
// @downloadURL  https://bamhobak.github.io/search-helper/search-helper.user.js
// ==/UserScript==

(function () {
  'use strict';

  // 네이버 검색광고 API 키 (월 검색량용) — 스크립트에 넣어 둠. 남에게 이 파일을 줄 땐 세 줄을 비우고 줄 것
  // 탬퍼멍키 아이콘 → '검색광고 키 넣기'로 다른 키를 넣으면 그게 먼저 쓰임
  const BUILTIN_SEARCHAD = {
    apiKey: '0100000000efdd536676ea9f05bcaaeb3916035fa90e07569a8aef74ed51fbceed2a57c4f6',
    secret: 'AQAAAADUyBNPDBuPUmnAThnPw/N08bgFWcsDRWX0+09vw7lmCQ==',
    customer: '2101504',
  };
  let SEARCHAD = GM_getValue('searchad', null) || BUILTIN_SEARCHAD;
  const hasKey = () => !!(SEARCHAD.apiKey && SEARCHAD.secret && SEARCHAD.customer);

  function askKeys() {
    const apiKey = prompt('검색광고 API 엑세스라이선스 (API KEY)', SEARCHAD.apiKey || '');
    if (apiKey == null) return;
    const secret = prompt('검색광고 API 비밀키 (SECRET KEY)', SEARCHAD.secret || '');
    if (secret == null) return;
    const customer = prompt('검색광고 고객 ID (CUSTOMER ID, 숫자)', SEARCHAD.customer || '');
    if (customer == null) return;
    SEARCHAD = { apiKey: apiKey.trim(), secret: secret.trim(), customer: customer.trim() };
    GM_setValue('searchad', SEARCHAD);
    location.reload();
  }
  if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('검색광고 키 넣기', askKeys);

  const CACHE_KEY = 'nbr_cache_v3';
  const CACHE_MS = 6 * 60 * 60 * 1000; // 6시간
  const MAX_PARALLEL = 4;

  // 홈 주소(글 번호 없는 것)만 = 이름 링크
  const KINDS = {
    blog: {
      re: /^https?:\/\/(?:m\.)?blog\.naver\.com\/([A-Za-z0-9_-]{3,})\/?(?:[?#].*)?$/i,
      skip: new Set(['MyBlog.naver', 'PostView.naver', 'PostList.naver']),
      url: (id) => 'https://m.blog.naver.com/api/blogs/' + encodeURIComponent(id),
      referer: (id) => 'https://m.blog.naver.com/' + id,
      parse(j) {
        if (j.isSuccess && j.result) {
          const x = j.result;
          return { sub: x.subscriberCount || 0, day: x.dayVisitorCount, tot: x.totalVisitorCount, name: x.blogName };
        }
        if (j.error && j.error.code === 'not_exist_blog') return { err: '없음' };
        return null;
      },
    },
    cafe: {
      re: /^https?:\/\/(?:m\.)?cafe\.naver\.com\/([A-Za-z0-9_-]{2,})\/?(?:[?#].*)?$/i,
      skip: new Set(['ca-fe', 'f-e', 'cafesearch', 'MyCafeIntro.nhn', 'ArticleRead.nhn', 'ArticleList.nhn']),
      url: (id) => 'https://apis.naver.com/cafe-web/cafe2/CafeGateInfo.json?cluburl=' + encodeURIComponent(id),
      referer: (id) => 'https://cafe.naver.com/' + id,
      parse(j) {
        const r = j.message && j.message.result;
        if (r && r.cafeInfoView) {
          const v = r.cafeInfoView;
          return { mem: r.memberCount, open: v.openDate, name: v.cafeName, power: !!v.powerCafe, cid: v.cafeId };
        }
        return null;
      },
      // 카페 등급(씨앗·새싹·잎새·가지·열매·나무 n단계, 숲)은 카페 번호로 따로 받음. 실패해도 나머지는 그대로 표시
      async extra(out, id) {
        if (!out.cid) return;
        const r = await getJson('https://apis.naver.com/cafe-web/cafe-cafeinfo-api/v1.0/cafes/' + out.cid + '/ranking?size=1', 'https://cafe.naver.com/' + id);
        const cur = r.j && r.j.result && r.j.result.step && r.j.result.step.current;
        if (cur && cur.name) { out.grade = cur.name; out.gradeDesc = cur.nameDesc || cur.name; }
      },
    },
  };

  // ---------- 캐시 ----------
  let cache = {};
  try { cache = JSON.parse(GM_getValue(CACHE_KEY, '{}')) || {}; } catch (e) { cache = {}; }
  const now = Date.now();
  for (const k of Object.keys(cache)) if (now - cache[k].t > CACHE_MS) delete cache[k];
  let saveTimer = null;
  function saveCache() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => GM_setValue(CACHE_KEY, JSON.stringify(cache)), 500);
  }

  // ---------- 스타일 ----------
  const style = document.createElement('style');
  style.textContent = `
    .nbr-badge{display:inline-flex;align-items:center;flex:none;margin-left:6px;padding:1px 7px;
      border-radius:10px;font-size:12px;line-height:18px;font-weight:600;white-space:nowrap;
      background:#f1f3f5;color:#868e96;vertical-align:middle;cursor:default}
    .nbr-badge.t1{background:#e7f1ff;color:#1c6dd0}
    .nbr-badge.t2{background:#e6f7ec;color:#0b8a3e}
    .nbr-badge.t3{background:#fff1e0;color:#d9480f}
    .nbr-badge.err{background:#fff0f0;color:#c92a2a;font-weight:400}
    .nbr-badge .nbr-sep{margin:0 5px;opacity:.45;font-weight:400}
  `;
  document.head.appendChild(style);

  // ---------- 가져오기 (동시 4개) ----------
  const pending = new Map(); // key -> Promise
  const queue = [];
  let running = 0;

  function pump() {
    while (running < MAX_PARALLEL && queue.length) {
      const job = queue.shift();
      running++;
      job().finally(() => { running--; pump(); });
    }
  }

  function getJson(url, referer) {
    return new Promise((res) => GM_xmlhttpRequest({
      method: 'GET',
      url,
      headers: { Referer: referer, Accept: 'application/json' },
      timeout: 15000,
      onload: (r) => { try { res({ j: JSON.parse(r.responseText) }); } catch (e) { res({ err: '실패' }); } },
      onerror: () => res({ err: '실패' }),
      ontimeout: () => res({ err: '시간초과' }),
    }));
  }

  function fetchInfo(kind, id) {
    const key = kind + ':' + id;
    const c = cache[key];
    if (c && Date.now() - c.t < CACHE_MS) return Promise.resolve(c);
    if (pending.has(key)) return pending.get(key);
    const K = KINDS[kind];
    const p = new Promise((resolve) => {
      queue.push(async () => {
        const r = await getJson(K.url(id), K.referer(id));
        let out = null;
        try { out = r.j ? K.parse(r.j) : null; } catch (e) { /* 실패 */ }
        if (!out) out = { err: r.err || '실패' };
        if (!out.err && K.extra) { try { await K.extra(out, id); } catch (e) { /* 등급만 빠짐 */ } }
        out.t = Date.now();
        if (!out.err) { cache[key] = out; saveCache(); }
        resolve(out);
      });
      pump();
    });
    pending.set(key, p);
    p.finally(() => pending.delete(key));
    return p;
  }

  // ---------- 표시 ----------
  const fmt = (n) => (n == null ? '-' : Number(n).toLocaleString('ko-KR'));

  function fmtDate(s, full) {
    const d = new Date(s);
    if (isNaN(d)) return s || '-';
    const p = (x) => String(x).padStart(2, '0');
    return `${full ? d.getFullYear() : p(d.getFullYear() % 100)}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
  }

  // 카페 개설일: 2025년 이후 = 25.03(연·월), 그 전 = 24년·19년
  function fmtOpen(s) {
    const d = new Date(s);
    if (isNaN(d)) return s || '-';
    const yy = String(d.getFullYear() % 100).padStart(2, '0');
    if (d.getFullYear() >= 2025) return yy + '.' + String(d.getMonth() + 1).padStart(2, '0');
    return yy + '년';
  }

  // 2,344,188 → 234만 4천 / 64,885 → 6만 4천 / 3,227 → 3천 / 850 → 850
  function fmtShort(n) {
    if (n == null) return '-';
    n = Number(n);
    const man = Math.floor(n / 10000);
    const cheon = Math.floor((n % 10000) / 1000);
    if (man > 0) return man.toLocaleString('ko-KR') + '만' + (cheon ? ' ' + cheon + '천' : '');
    if (cheon > 0) return cheon + '천';
    return String(n);
  }

  function tier(n, a, b, c) {
    return n >= c ? 't3' : n >= b ? 't2' : n >= a ? 't1' : '';
  }

  function paint(badge, kind, info) {
    badge.className = 'nbr-badge';
    badge.style.cursor = 'default';
    if (info.err) {
      badge.classList.add('err');
      badge.textContent = (kind === 'blog' ? '이웃 ' : '카페 ') + info.err;
      badge.title = '다시 읽으려면 클릭';
      badge.style.cursor = 'pointer';
      return;
    }
    if (kind === 'blog') {
      const n = info.sub;
      const t = tier(n, 300, 1000, 3000);
      if (t) badge.classList.add(t);
      badge.textContent = '이웃 ' + fmt(n);
      badge.title = `${info.name || ''}\n이웃 ${fmt(n)}\n오늘 방문 ${fmt(info.day)}\n전체 방문 ${fmt(info.tot)}`;
    } else {
      const n = info.mem;
      const t = tier(n, 1000, 10000, 100000);
      if (t) badge.classList.add(t);
      const sep = () => {
        const x = document.createElement('span');
        x.className = 'nbr-sep';
        x.textContent = '|';
        return x;
      };
      badge.innerHTML = '';
      // 열매1단계 → 열매1, 숲 → 숲
      if (info.grade) badge.append(info.grade.replace('단계', ''), sep());
      badge.append(fmtOpen(info.open), sep(), fmtShort(n));
      badge.title = `${info.name || ''}${info.power ? ' (대표카페)' : ''}` +
        (info.grade ? `\n등급 ${info.grade}${info.gradeDesc && info.gradeDesc !== info.grade ? ' (' + info.gradeDesc + ')' : ''}` : '') +
        `\n개설 ${fmtDate(info.open, true)}\n회원 ${fmt(n)}`;
    }
  }

  function load(badge, kind, id) {
    badge.className = 'nbr-badge';
    badge.textContent = kind === 'blog' ? '이웃 …' : '카페 …';
    fetchInfo(kind, id).then((info) => paint(badge, kind, info));
  }

  // 인플루언서 이름(in.naver.com/별명)은 같은 결과 칸의 글 링크(blog.naver.com/아이디/글번호)에서 아이디를 찾음
  const INFLU_RE = /^https?:\/\/(?:m\.)?in\.naver\.com\/[^/?#]+\/?(?:[?#].*)?$/i;
  const POST_RE = /^https?:\/\/(?:m\.)?blog\.naver\.com\/([A-Za-z0-9_-]{3,})\/\d+/i;
  function blogIdNear(a) {
    let box = a;
    for (let i = 0; i < 10 && box; i++) {
      box = box.parentElement;
      if (!box) break;
      for (const x of box.querySelectorAll('a[href*="blog.naver.com/"]')) {
        const m = (x.href || '').match(POST_RE);
        if (m) return m[1];
      }
    }
    return null;
  }

  function matchOf(a) {
    const href = a.href || '';
    if (INFLU_RE.test(href)) {
      const id = blogIdNear(a);
      return id ? { kind: 'blog', id } : null;
    }
    for (const kind of Object.keys(KINDS)) {
      const m = href.match(KINDS[kind].re);
      if (m && !KINDS[kind].skip.has(m[1])) return { kind, id: m[1] };
    }
    return null;
  }

  function isNameLink(a) {
    // 프로필 사진 링크는 건너뜀(글자 없음)
    const text = (a.textContent || '').replace('새 창 열림', '').trim();
    if (!text) return false;
    if (a.closest('.nbr-badge')) return false;
    // 상단 메뉴(내 블로그 등) 건너뜀
    if (a.closest('#gnb, .gnb_my_lyr, header')) return false;
    // 웹 문서 칸의 주소 줄(blog.naver.com › 아이디) 건너뜀
    if (a.closest('[data-heatmap-target=".bread"]')) return false;
    return true;
  }

  function scan(root) {
    const anchors = (root || document).querySelectorAll('a[href*="blog.naver.com/"], a[href*="cafe.naver.com/"], a[href*="in.naver.com/"]');
    for (const a of anchors) {
      if (a.dataset.nbrDone) continue;
      if (!isNameLink(a)) continue;
      const hit = matchOf(a);
      if (!hit) continue;
      a.dataset.nbrDone = '1';
      const { kind, id } = hit;

      // 웹 문서 칸(블로그 홈이 결과로 뜬 것)은 제목·소개글 모두 홈 링크 → 첫 번째(제목)에만
      const doc = a.closest('.fds-web-doc-root');
      if (doc && doc.querySelector('.nbr-badge[data-key="' + kind + ':' + id + '"]')) continue;

      // 이름 칸이 말줄임(...) 칸이면 그 칸 바깥 옆에 붙여야 안 잘림
      const anchorBox = a.closest('.sds-comps-profile-info-title-text') || a.closest('.name, .user_info') || a;
      const host = anchorBox.parentElement;
      if (!host) continue;
      if (host.querySelector(':scope > .nbr-badge[data-key="' + kind + ':' + id + '"]')) continue;

      const badge = document.createElement('span');
      badge.className = 'nbr-badge';
      badge.dataset.key = kind + ':' + id;
      badge.addEventListener('click', (e) => {
        if (!badge.classList.contains('err')) return;
        e.preventDefault(); e.stopPropagation();
        delete cache[kind + ':' + id];
        load(badge, kind, id);
      });
      // 이름 칸 바로 뒤(인증 배지·★ 보다 뒤)
      host.appendChild(badge);
      load(badge, kind, id);
    }
  }

  // ---------- '통합 20위' 탭 (ssc=tab.ur.all) ----------
  const urStyle = document.createElement('style');
  urStyle.textContent = `
    .nbr-ur-tab{display:inline-flex !important;align-items:center;margin:0 6px 0 0;padding:0 12px !important;
      height:30px;border-radius:15px;border:1px solid #03c75a;color:#03c75a !important;font-weight:700;
      font-size:14px;text-decoration:none !important;white-space:nowrap;background:#fff;align-self:center}
    .nbr-ur-tab:hover{background:#e9f9ef}
    .nbr-ur-tab.on{background:#03c75a;color:#fff !important}
    .nbr-ur-float{position:fixed;right:18px;bottom:18px;z-index:99999;margin:0;height:38px;padding:0 16px !important;
      border-radius:19px;box-shadow:0 2px 8px rgba(0,0,0,.18)}
  `;
  document.head.appendChild(urStyle);

  function addUrTab() {
    if (location.hostname !== 'search.naver.com') return;
    if (document.querySelector('.nbr-ur-tab')) return;
    const params = new URLSearchParams(location.search);
    const q = params.get('query');
    if (!q) return;
    const isUr = params.get('ssc') === 'tab.ur.all';

    const a = document.createElement('a');
    a.className = 'nbr-ur-tab' + (isUr ? ' on' : '');
    a.href = '/search.naver?ssc=tab.ur.all&query=' + encodeURIComponent(q);
    a.textContent = '통합 20위';
    a.title = '통합 페이지 기준 20위까지 보기';

    const kw = document.createElement('span');
    kw.className = 'nbr-kw';
    // 검색량은 검색창 바깥 오른쪽
    const searchArea = document.querySelector('.search_area');
    if (searchArea) {
      kw.classList.add('at-search');
      searchArea.appendChild(kw);
    }

    const nav = document.querySelector('.lnb_nav_area');
    if (nav) {
      const wrap = document.createElement('div');
      wrap.className = 'tab_menu';
      wrap.style.cssText = 'display:inline-block;vertical-align:middle;';
      wrap.append(a);
      if (!searchArea) wrap.append(kw);
      nav.insertBefore(wrap, nav.firstChild);
    } else {
      const box = document.createElement('div');
      box.className = 'nbr-ur-float';
      box.style.cssText = 'display:flex;align-items:center;background:#fff;padding:0 6px !important';
      box.append(a);
      if (!searchArea) box.append(kw);
      document.body.appendChild(box);
    }
    loadVolume(q, kw);
  }

  // ---------- 키워드 월 검색량 (검색광고 API keywordstool) ----------
  const kwStyle = document.createElement('style');
  kwStyle.textContent = `
    .nbr-kw{display:inline-flex;align-items:baseline;gap:6px;margin:0 14px 0 2px;font-size:13px;color:#868e96;
      white-space:nowrap;vertical-align:middle;cursor:default}
    .nbr-kw:empty{display:none}
    .nbr-kw b{font-size:15px;color:#212529;font-weight:700}
    .nbr-kw.err{color:#c92a2a}
    .nbr-kw.at-search{position:absolute;left:calc(100% + 18px);top:50%;transform:translateY(-50%);margin:0;
      font-size:14px;z-index:5}
    .nbr-kw.at-search b{font-size:17px}
  `;
  document.head.appendChild(kwStyle);

  async function sign(msg) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(SEARCHAD.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg));
    return btoa(String.fromCharCode(...new Uint8Array(sig)));
  }

  const num = (v) => (typeof v === 'number' ? v : null); // '< 10' 같은 글자는 null
  const show = (v) => (typeof v === 'number' ? v.toLocaleString('ko-KR') : String(v));
  // 1만 이상은 만·천 단위로 줄임 (39,053,300 → 3,905만 3천), 1만 미만·'< 10' 은 그대로
  const short = (v) => (typeof v === 'number' && v >= 10000 ? fmtShort(v) : show(v));

  function paintVolume(el, info) {
    el.classList.remove('err');
    if (info.err) {
      el.classList.add('err');
      el.textContent = '검색량 ' + info.err;
      return;
    }
    const pc = num(info.pc), mo = num(info.mo);
    const sum = (pc || 0) + (mo || 0);
    const total = pc != null && mo != null ? short(sum) : (pc == null && mo == null ? '< 20' : '약 ' + short(sum));
    el.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = '월 ' + total;
    el.append(b, `PC ${short(info.pc)} · 모바일 ${short(info.mo)}`);
    el.title = `${info.kw} 월간 검색량(최근 30일)\n합계 ${sum.toLocaleString('ko-KR')}\nPC ${show(info.pc)}\n모바일 ${show(info.mo)}\n광고 경쟁 ${info.comp || '-'}`;
  }

  async function loadVolume(q, el) {
    if (!hasKey()) {
      // 키 없으면 넣는 단추만
      el.textContent = '검색량 키 넣기';
      el.style.cursor = 'pointer';
      el.style.textDecoration = 'underline';
      el.title = '네이버 검색광고 API 키를 넣으면 월 검색량이 보여요';
      el.addEventListener('click', askKeys);
      return;
    }
    const kw = q.replace(/\s+/g, '').toUpperCase();
    if (!kw) return;
    const ck = 'kw:' + kw;
    const c = cache[ck];
    if (c && Date.now() - c.t < CACHE_MS) { paintVolume(el, c); return; }
    el.textContent = '검색량 …';
    try {
      const ts = String(Date.now());
      const path = '/keywordstool';
      const sig = await sign(`${ts}.GET.${path}`);
      GM_xmlhttpRequest({
        method: 'GET',
        url: 'https://api.searchad.naver.com' + path + '?showDetail=1&hintKeywords=' + encodeURIComponent(kw),
        headers: { 'X-Timestamp': ts, 'X-API-KEY': SEARCHAD.apiKey, 'X-Customer': String(SEARCHAD.customer), 'X-Signature': sig },
        timeout: 15000,
        onload: (r) => {
          let out = { err: '실패' };
          try {
            const j = JSON.parse(r.responseText);
            const hit = (j.keywordList || []).find((x) => String(x.relKeyword).replace(/\s+/g, '').toUpperCase() === kw);
            if (hit) {
              out = { kw: hit.relKeyword, pc: hit.monthlyPcQcCnt, mo: hit.monthlyMobileQcCnt, comp: hit.compIdx, t: Date.now() };
              cache[ck] = out; saveCache();
            } else if (r.status === 200) {
              out = { err: '없음' };
            } else if (r.status === 401 || r.status === 403) {
              out = { err: '키 확인' };
            }
          } catch (e) { /* 실패 */ }
          paintVolume(el, out);
        },
        onerror: () => paintVolume(el, { err: '실패' }),
        ontimeout: () => paintVolume(el, { err: '시간초과' }),
      });
    } catch (e) {
      paintVolume(el, { err: '실패' });
    }
  }

  // ---------- 켜기/끄기 (왼쪽 아래 아이콘 · Alt+Q · 탬퍼 메뉴) ----------
  let enabled = GM_getValue('enabled', true);
  const toggleStyle = document.createElement('style');
  toggleStyle.textContent = `
    html.nbr-off .nbr-badge, html.nbr-off .nbr-ur-tab, html.nbr-off .nbr-kw{display:none !important}
    .nbr-toggle{position:fixed;left:16px;bottom:16px;z-index:99999;width:34px;height:34px;border-radius:50%;
      border:none;cursor:pointer;font:700 14px/34px sans-serif;text-align:center;padding:0;
      background:#03c75a;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.2);opacity:.85;transition:opacity .15s}
    .nbr-toggle:hover{opacity:1}
    html.nbr-off .nbr-toggle{background:#ced4da;color:#fff;opacity:.6}
  `;
  document.head.appendChild(toggleStyle);

  const toggleBtn = document.createElement('button');
  toggleBtn.className = 'nbr-toggle';
  toggleBtn.type = 'button';
  toggleBtn.textContent = '밤';

  function applyEnabled() {
    document.documentElement.classList.toggle('nbr-off', !enabled);
    toggleBtn.title = '밤호박 검색 도우미 ' + (enabled ? '켜짐' : '꺼짐') + ' — 누르거나 Alt+Q 로 ' + (enabled ? '끄기' : '켜기');
    if (enabled) { addUrTab(); scan(document); }
  }
  function toggleEnabled() {
    enabled = !enabled;
    GM_setValue('enabled', enabled);
    applyEnabled();
  }
  toggleBtn.addEventListener('click', toggleEnabled);
  document.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && e.code === 'KeyQ') {
      e.preventDefault();
      toggleEnabled();
    }
  }, true);
  if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('켜기/끄기 (Alt+Q)', toggleEnabled);
  document.body.appendChild(toggleBtn);
  applyEnabled();

  // 더보기·무한 스크롤로 늘어나는 결과도 처리 (꺼져 있으면 아무것도 안 함)
  let scanTimer = null;
  new MutationObserver(() => {
    if (!enabled) return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => { if (enabled) { addUrTab(); scan(document); } }, 300);
  }).observe(document.body, { childList: true, subtree: true });
})();
