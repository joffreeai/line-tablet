import { randomBytes } from 'node:crypto';
import http from 'node:http';

// The page the user opens on this computer to sign the tablet in. It works the tablet only while the page
// is open and visible: nothing runs, and no code is asked for, until somebody looks at it.

export const TIMES = {
  looking: 6000, // the page asks every second; quiet for this long means nobody is looking
  peek: 5000, // after that, only a look every so often whether LINE is signed in by now
  stopTablet: 5 * 60_000,
  giveUp: 120_000, // the tablet has not answered, or has had no internet, for this long
  linger: 15_000,
  firstTick: 200,
  tick: 700,
};

// The page's words: Chinese for a browser that asks for Chinese first, and English for every other. LINE's buttons and
// settings have the names here that LINE shows on a phone in that language.
export const WORDS = {
  en: {
    lang: 'en',
    title: 'Sign LINE in on the virtual tablet',
    steps: [
      'On your phone, open LINE and tap the scan icon in the search box.',
      'Scan the code on this page, then tap <b>Log in</b>.',
      'If your phone asks for a number, this page shows it then. Type it in.',
    ],
    stays: 'Your phone stays the main device, and LINE on a computer or an iPad stays signed in. On another Android tablet, LINE is signed out. Your phone may call the virtual tablet “Android SDK built for arm64” or “sdk_gphone64_x86_64”.',
    refused: 'If LINE refuses: in LINE on your phone, open Settings &gt; Account, and turn on Allow login.',
    look: 'This is what LINE shows on the tablet now. You can only look at it. If your phone asks for a number, type the one in this picture. If it stays on something else, tell your agent what you see.',
    starting: 'Starting the tablet. This takes about half a minute, or a few minutes when the computer is busy.',
    newCode: 'Getting a new code',
    code: 'The code to scan',
    left: 'New code in # s',
    screen: 'What LINE shows on the tablet',
    paused: 'Still there?',
    more: 'Show a new code',
    problem: 'The tablet has a problem. Close this page, and see the reason in your agent.',
    stopped: 'The sign-in has ended. Close this page, and see in your agent whether LINE is signed in.',
    done: 'Done',
    signedIn: 'LINE is signed in on the tablet',
    close: 'You can close this page and go back to your agent.',
  },
  zh: {
    lang: 'zh-Hant-TW',
    title: '在虛擬平板上登入 LINE',
    steps: [
      '用手機打開 LINE，點一下搜尋欄裡的掃描圖示。',
      '掃描這個頁面上的行動條碼，再點<b>登入</b>。',
      '如果手機要你輸入認證碼，這個頁面會顯示一組數字，照著輸入就好。',
    ],
    stays: '手機仍然是主要裝置，電腦和 iPad 上的 LINE 也不會被登出。但如果你的 Android 平板也有 LINE，那台平板會被登出。手機可能會把這台虛擬平板顯示成「Android SDK built for arm64」或「sdk_gphone64_x86_64」。',
    refused: '如果 LINE 不讓你登入，請在手機 LINE 的「設定」&gt;「我的帳號」裡，開啟「允許自其他裝置登入」。',
    look: '這是平板上的 LINE 現在的畫面，只能看，不能點。如果手機要你輸入認證碼，就輸入下圖中的數字。如果一直停在別的畫面，請告訴 agent 你看到什麼。',
    starting: '正在啟動平板，大約要半分鐘；電腦忙的時候，可能要幾分鐘。',
    newCode: '正在取得新的行動條碼',
    code: '要掃描的行動條碼',
    left: '# 秒後換新的行動條碼',
    screen: '平板上的 LINE 畫面',
    paused: '還在嗎？',
    more: '顯示新的行動條碼',
    problem: '平板出了問題。請關掉這個頁面，回到 agent 看原因。',
    stopped: '登入程式已經結束。請關掉這個頁面，回到 agent 看有沒有登入成功。',
    done: '完成',
    signedIn: 'LINE 已經在平板上登入了',
    close: '現在可以關掉這個頁面，回到 agent。',
  },
};

const page = (words) => `<!doctype html>
<html lang="${words.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${words.title}</title>
<style>
  :root { color-scheme: light dark; --ink: #1d1a16; --soft: #6b6459; --paper: #faf7f2; --card: #fff; --line: #e4dccf }
  @media (prefers-color-scheme: dark) { :root { --ink: #f1ebe1; --soft: #a99f90; --paper: #191613; --card: #24201b; --line: #3a342c } }
  * { box-sizing: border-box }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--paper); color: var(--ink); font: 17px/1.5 -apple-system, system-ui, sans-serif }
  main { width: min(880px, 92vw); display: grid; grid-template-columns: 1fr 380px; gap: 48px; align-items: center; padding: 32px 0 }
  h1 { font-size: 30px; line-height: 1.2; margin: 0 0 20px }
  ol { padding-left: 22px; margin: 0 0 20px } li { margin: 0 0 10px }
  p { margin: 0 0 12px } .soft { color: var(--soft); font-size: 15px }
  figure { margin: 0; background: var(--card); border: 1px solid var(--line); border-radius: 18px; min-height: 380px; display: grid; place-items: center; padding: 24px; text-align: center }
  .code { position: relative; overflow: hidden; width: 330px; max-width: 100%; aspect-ratio: 1; background: #fff; border-radius: 6px }
  .code img { position: absolute; image-rendering: pixelated }
  main.wide { grid-template-columns: 1fr; gap: 0 } main.wide ol, main.wide .soft { display: none } main:not(.wide) .look { display: none }
  main.wide figure { min-height: 0; padding: 12px } main.wide img { max-width: 100%; max-height: calc(100vh - 260px); border-radius: 6px }
  #left { margin-top: 12px; color: var(--soft); font-variant-numeric: tabular-nums }
  button { font: inherit; padding: 10px 18px; border-radius: 10px; border: 1px solid var(--line); background: var(--card); color: var(--ink); cursor: pointer }
  @media (max-width: 760px) { main { grid-template-columns: 1fr; gap: 24px } }
</style></head><body><main id="main">
<section id="words"><h1>${words.title}</h1>
<p class="look">${words.look}</p>
<ol>${words.steps.map((step) => `<li>${step}</li>`).join('\n')}</ol>
<p class="soft">${words.stays}</p>
<p class="soft">${words.refused}</p></section>
<figure id="box"></figure>
</main><script>
const words = ${JSON.stringify(words)};
const box = document.getElementById('box'), main = document.getElementById('main'), text = document.getElementById('words');
let shown = '', over = false;
const say = (html) => { if (shown !== html) { box.innerHTML = '<div id="say">' + html + '</div>'; shown = html } };
async function look() {
  if (over || document.hidden) return;
  let s;
  try { s = await (await fetch('state', { cache: 'no-store' })).json() } catch { return say(words.stopped) }
  const wide = s.step === 'look';
  main.classList.toggle('wide', wide); box.classList.toggle('wide', wide);
  if (s.step === 'code' || s.step === 'look') {
    if (!shown.startsWith(s.step)) box.innerHTML = wide ? '<img>' : '<div><div class="code"><img></div><div id="left"></div></div>';
    const img = box.querySelector('img');
    img.alt = wide ? words.screen : words.code;
    if (shown !== s.step + s.n) { img.src = 'picture?n=' + s.n; shown = s.step + s.n }
    if (wide) return;
    // The picture is the tablet's whole screen: show only the square with the code.
    const part = (n) => 100 * n / s.area.side + '%';
    Object.assign(img.style, { width: part(s.area.width), left: part(-s.area.left), top: part(-s.area.top) });
    document.getElementById('left').textContent = words.left.replace('#', s.secondsLeft);
  } else if (s.step === 'signed-in') { over = true; text.innerHTML = '<h1>' + words.signedIn + '</h1><p>' + words.close + '</p>'; say(words.done) }
  else if (s.step === 'paused') { say(words.paused + '<br><br><button id="more">' + words.more + '</button>'); document.getElementById('more').onclick = () => fetch('more', { method: 'POST' }) }
  else if (s.step === 'problem') say(words.problem)
  else say(s.step === 'new-code' ? words.newCode : words.starting);
}
async function poll() { try { await look() } finally { if (!over) setTimeout(poll, 1000) } }
say(words.starting); poll();
</script></body></html>`;

// Serves the page on this computer only. Resolves with the last view once LINE is signed in. Tests pass
// their own times, and a signal that closes the page.
export function serveSignIn(
  signIn,
  { port = 0, path = randomBytes(9).toString('base64url'), onUrl = () => {}, now = Date.now, times = {}, signal } = {},
) {
  const t = { ...TIMES, ...times };
  const base = `/${path}/`;
  let lastLook = -Infinity;
  let nextPeek = -Infinity;
  let failingSince = null;
  let resting = true; // the tablet stays off until somebody looks
  let last = null; // the picture that /state counts as number `pictures`
  let pictures = 0;
  let timer;
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const { port: mine } = server.address();
      // Only pages opened from this address: another website cannot reach it through a made-up name.
      if (req.headers.host !== `127.0.0.1:${mine}` || !req.url.startsWith(base)) return res.writeHead(404).end();
      const what = req.url.slice(base.length).split('?')[0];
      if (what === '') {
        const language = /^zh\b/i.test(req.headers['accept-language']) ? 'zh' : 'en';
        return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(WORDS[language]));
      }
      if (what === 'more' && req.method === 'POST') {
        signIn.resume();
        return res.writeHead(204).end();
      }
      if (what === 'state') {
        lastLook = now();
        const { picture, texts, ...view } = signIn.view;
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...view, n: pictures }));
      }
      if (what === 'picture' && last) {
        return res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(last);
      }
      return res.writeHead(404).end();
    });
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      onUrl(`http://127.0.0.1:${server.address().port}${base}`);
      timer = setTimeout(tick, t.firstTick);
    });
    signal?.addEventListener('abort', () => close(() => resolve(signIn.view)), { once: true });

    function close(settle) {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
      settle();
    }

    function tick() {
      const quiet = now() - lastLook;
      const looking = quiet < t.looking;
      try {
        let view = null;
        if (looking) {
          resting = false;
          view = signIn.step();
          if (view.picture && !last?.equals(view.picture)) {
            last = view.picture;
            pictures += 1;
          }
        } else if (!resting && now() >= nextPeek) {
          nextPeek = now() + t.peek;
          try {
            view = signIn.peek();
          } catch {
            // it is asked again; a tablet that never answers must still be turned off
          }
          if (!view && quiet > t.stopTablet) {
            signIn.rest();
            resting = true;
          }
        }
        failingSince = null;
        if (view?.step === 'signed-in') return linger(() => resolve(view));
      } catch (e) {
        failingSince = looking ? (failingSince ?? now()) : null;
        if (looking && now() - failingSince > t.giveUp) {
          signIn.show('problem');
          return linger(() => reject(e));
        }
      }
      timer = setTimeout(tick, t.tick);
    }

    // The page stays up long enough to say how it ended.
    function linger(settle) {
      timer = setTimeout(() => close(settle), t.linger);
    }
  });
}
