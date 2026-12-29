// 블로그(blog.naver.com/with_heo) RSS를 읽어 홈페이지 "최근 강의 · 집단상담 후기" 카드를 자동으로 갱신합니다.
// - GitHub Actions(.github/workflows/sync-blog.yml)에서 2시간마다 실행됩니다.
// - 강의·집단상담 카테고리 글만 가져오고, 지난 후기는 data/reviews.json에 쌓아 둡니다.
// - index.html의 <!-- AUTO:REVIEWS:START --> ~ <!-- AUTO:REVIEWS:END --> 구간만 바꿉니다.
// 로컬 테스트: RSS_FILE=저장한rss.xml node scripts/sync-blog.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.env.SITE_ROOT || process.cwd();
const BLOG_ID = 'with_heo';
const RSS_URL = `https://rss.blog.naver.com/${BLOG_ID}.xml`;
const STATE = path.join(ROOT, 'data', 'reviews.json');
const INDEX = path.join(ROOT, 'index.html');
const SHOW = 5; // 홈페이지에 보여줄 후기 카드 수 (+ "더 보기" 카드 1개)

// 후기로 가져올 블로그 카테고리
const REVIEW_CATS = ['기업·기관 특강', '대학 특강', '집단상담', '강의 후기', '집단상담 후기', '후기'];
// 제목 앞 [말머리]가 이런 경우는 후기가 아니므로 제외
const SKIP_PREFIX = /^\[(강의 섭외|상담 안내|섭외)/;

const START = '<!-- AUTO:REVIEWS:START -->';
const END = '<!-- AUTO:REVIEWS:END -->';

const decode = (s = '') => s
  .replace(/^<!\[CDATA\[|\]\]>$/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
const esc = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`)); return m ? decode(m[1]) : ''; };

function parseRss(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, it]) => {
    const link = tag(it, 'link');
    const logNo = (link.match(/\/(\d{9,})/) || [])[1];
    const descRaw = tag(it, 'description');
    const thumb = (descRaw.match(/<img[^>]+src="([^"]+)"/) || [])[1] || '';
    const desc = descRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return { logNo, category: tag(it, 'category'), title: tag(it, 'title'), pubDate: tag(it, 'pubDate'), desc, thumb };
  }).filter(p => p.logNo);
}

function splitTitle(raw) {
  let t = raw.replace(/^\s*\[[^\]]*\]\s*/, '').trim(); // [말머리] 제거
  let sub = '';
  if (t.includes(' | ')) { [t, ...sub] = t.split(' | '); sub = sub.join(' | '); }
  else {
    const q = t.match(/^(.*?)\s*['‘"“]([^'’"”]{4,})['’"”]\s*$/); // 제목 끝 '부제'
    if (q && q[1].length >= 6) { t = q[1]; sub = q[2]; }
  }
  return { title: t.trim(), sub: sub.trim() };
}

function eventMonth(desc, pubDate) {
  const m = desc.match(/일\s*(?:정|시)\s*[:：]?\s*(\d{4})\s*[년.\-/]\s*(\d{1,2})/);
  if (m) return `${m[1]}.${m[2].padStart(2, '0')}`;
  const d = new Date(pubDate);
  return isNaN(d) ? '' : `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}`;
}

async function getThumb(url, logNo) {
  if (!url) return '';
  const base = url.split('?')[0];
  const tries = [
    base.replace('blogthumb.pstatic.net', 'postfiles.pstatic.net') + '?type=w580',
    base + '?type=w2',
    base + '?type=s3',
  ];
  for (const u of tries) {
    try {
      const r = await fetch(u, { headers: { Referer: 'https://blog.naver.com/', 'User-Agent': 'Mozilla/5.0' } });
      if (!r.ok) continue;
      const type = r.headers.get('content-type') || '';
      const ext = type.includes('png') ? 'png' : type.includes('gif') ? 'gif' : type.includes('webp') ? 'webp' : 'jpg';
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 2000) continue;
      const rel = `images/rv-${logNo}.${ext}`;
      await mkdir(path.join(ROOT, 'images'), { recursive: true });
      await writeFile(path.join(ROOT, rel), buf);
      return rel;
    } catch { /* 다음 크기로 재시도 */ }
  }
  return base + '?type=w2'; // 내려받기 실패 시 블로그 이미지를 직접 표시
}

function card(r) {
  const remote = /^https?:/.test(r.img || '');
  const img = r.img ? `<img src="${esc(r.img)}" alt="" loading="lazy"${remote ? ' referrerpolicy="no-referrer"' : ''}>` : '';
  const sub = r.sub ? `<p>${esc(r.sub)}</p>` : '';
  return `      <a class="col" href="https://blog.naver.com/${BLOG_ID}/${r.logNo}" target="_blank" rel="noopener">${img}<div class="bd"><div class="c">${esc(r.label)}</div><h3>${esc(r.title)}</h3>${sub}<span class="m">후기 읽기 →</span></div></a>`;
}

async function main() {
  const xml = process.env.RSS_FILE
    ? await readFile(process.env.RSS_FILE, 'utf8')
    : await (await fetch(RSS_URL, { headers: { 'User-Agent': 'Mozilla/5.0' } })).text();
  const posts = parseRss(xml);
  if (!posts.length) throw new Error('RSS에서 글을 찾지 못했습니다.');

  const state = existsSync(STATE) ? JSON.parse(await readFile(STATE, 'utf8')) : [];
  const byId = new Map(state.map(r => [r.logNo, r]));

  for (const p of posts) {
    if (!REVIEW_CATS.includes(p.category) || SKIP_PREFIX.test(p.title)) continue;
    const prev = byId.get(p.logNo);
    if (prev?.fixed) { prev.date = prev.date || new Date(p.pubDate).toISOString(); continue; } // 직접 다듬은 카드는 그대로 둠
    const { title, sub } = splitTitle(p.title);
    const img = (prev?.img && existsSync(path.join(ROOT, prev.img))) ? prev.img : await getThumb(p.thumb, p.logNo);
    byId.set(p.logNo, {
      logNo: p.logNo,
      label: `${p.category} · ${eventMonth(p.desc, p.pubDate)}`,
      title, sub,
      img: img || prev?.img || '',
      date: new Date(p.pubDate).toISOString(),
    });
  }

  const all = [...byId.values()].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  await mkdir(path.dirname(STATE), { recursive: true });
  await writeFile(STATE, JSON.stringify(all, null, 2) + '\n');

  const html = await readFile(INDEX, 'utf8');
  const s = html.indexOf(START), e = html.indexOf(END);
  if (s < 0 || e < 0) throw new Error('index.html에 AUTO:REVIEWS 표시가 없습니다.');
  const block = `${START}\n${all.slice(0, SHOW).map(card).join('\n')}\n      `;
  const next = html.slice(0, s) + block + html.slice(e);
  if (next !== html) { await writeFile(INDEX, next); console.log('후기 카드 갱신:', all.slice(0, SHOW).map(r => r.title).join(' / ')); }
  else console.log('변경 없음');
}

main().catch(err => { console.error(err); process.exit(1); });
