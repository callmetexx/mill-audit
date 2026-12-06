// Reads a calibration sticker photo on the phone (Tesseract.js). Nothing is uploaded.
// The auditor always confirms the values before saving.

const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

// Grayscale + contrast stretch, optionally turned (photos taken sideways).
// About 1200 px across works best: printed text stays sharp while paint/metal texture fades.
function prepImage(dataUrl, rot = 0, maxSide = 1200) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(2, maxSide / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
      const c = document.createElement('canvas');
      c.width = rot % 180 ? h : w;
      c.height = rot % 180 ? w : h;
      const ctx = c.getContext('2d');
      ctx.translate(c.width / 2, c.height / 2);
      ctx.rotate((rot * Math.PI) / 180);
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height);
      const p = d.data;
      let lo = 255, hi = 0;
      const g = new Uint8ClampedArray(p.length / 4);
      for (let i = 0, j = 0; i < p.length; i += 4, j++) {
        const v = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
        g[j] = v;
      }
      const sorted = Array.from(g).sort((a, b) => a - b);
      lo = sorted[Math.floor(sorted.length * 0.02)];
      hi = sorted[Math.floor(sorted.length * 0.98)];
      const range = Math.max(1, hi - lo);
      for (let i = 0, j = 0; i < p.length; i += 4, j++) {
        const v = Math.max(0, Math.min(255, ((g[j] - lo) * 255) / range));
        p[i] = p[i + 1] = p[i + 2] = v;
      }
      ctx.putImageData(d, 0, 0);
      resolve(c);
    };
    img.src = dataUrl;
  });
}

// Cut a piece out of a (gray) canvas, scale it, stretch its contrast; optional slight blur
// (blur joins up dot-printed characters so 0/9/5 aren't mixed up).
function cropCanvas(src, box, scale, blur = false) {
  const c = document.createElement('canvas');
  c.width = Math.max(8, Math.round(box.w * scale));
  c.height = Math.max(8, Math.round(box.h * scale));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, box.x, box.y, box.w, box.h, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height), p = d.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < p.length; i += 4) hist[p[i]]++;
  const n = p.length / 4; let acc = 0, lo = 0, hi = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc <= n * 0.03) lo = v; if (acc <= n * 0.97) hi = v; }
  const rg = Math.max(1, hi - lo);
  for (let i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = Math.max(0, Math.min(255, ((p[i] - lo) * 255) / rg));
  // Slight softening joins the dots of dot-printed digits (a 9's loop closes, so it isn't read as 5).
  // Done by hand: iPhone Safari ignores canvas blur filters.
  if (blur) boxBlur(p, c.width, c.height, 1);
  ctx.putImageData(d, 0, 0);
  return c;
}

// Box blur of a gray RGBA buffer (red channel holds the gray value), radius r, rows then columns
function boxBlur(p, W, H, r) {
  const g = new Float32Array(W * H), t = new Float32Array(W * H);
  for (let j = 0; j < W * H; j++) g[j] = p[j * 4];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0, n = 0;
    for (let k = Math.max(0, x - r); k <= Math.min(W - 1, x + r); k++) { s += g[y * W + k]; n++; }
    t[y * W + x] = s / n;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0, n = 0;
    for (let k = Math.max(0, y - r); k <= Math.min(H - 1, y + r); k++) { s += t[k * W + x]; n++; }
    const j = (y * W + x) * 4; p[j] = p[j + 1] = p[j + 2] = s / n;
  }
}

const LABEL_RE =/g.ge|t[yv]pe|numb|n[uo]mber|ca[l1]ib|da[tl1]e|last|\bdu[eo]\b|s\s*\/\s*n|dofu/i;
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

// The reader is set up once and reused
let ocrWorker = null;
async function ocrRead(canvas, psm) {
  await ocrWorker.setParameters({ tessedit_pageseg_mode: psm });
  return (await ocrWorker.recognize(canvas)).data;
}

// How it reads a sticker:
//  1. Find the sticker's text: upright first, then turned (photo taken sideways).
//  2. Read the sticker area again, sized so the letters are the size the reader likes best.
//  3. Read each sticker line on its own, a few slightly different ways.
//  4. Each field takes the value most reads agree on, among values that make sense
//     (cal date not in the future, due date after the cal date).
async function readSticker(dataUrl, onProgress) {
  const say = (pct, msg) => onProgress && onProgress(Math.min(99, Math.round(pct)), msg);
  say(0, '');
  await loadScript(TESSERACT_URL);
  if (!ocrWorker) ocrWorker = await Tesseract.createWorker('eng', 1);
  const votes = { type: {}, serial: {}, calDate: {}, dofu: {}, due: {} };
  const texts = [];
  const vote = (text, w = 1) => {
    texts.push(text);
    const r = parseSticker(text);
    if (r.type) r.type = typeFrom(r.type);
    for (const k in votes) if (r[k]) votes[k][r[k]] = (votes[k][r[k]] || 0) + w;
  };

  // 1. Find the text and which way up the photo is
  let found = null;
  const tries = [[0, '3'], [0, '11'], [90, '3'], [270, '3'], [90, '11'], [270, '11']];
  for (let i = 0; i < tries.length && !found; i++) {
    const [rot, psm] = tries[i];
    say(i * 4, rot ? 'trying the photo sideways' : i ? 'looking closer' : '');
    const small = await prepImage(dataUrl, rot, 1200);
    const data = await ocrRead(small, psm);
    const lines = data.lines.filter(l => LABEL_RE.test(l.text) && /\w{3}/.test(l.text));
    if (lines.length >= 2 || (lines.length && /\d{3}/.test(data.text))) {
      vote(data.text, 0.5);
      found = { rot, small, lines };
    }
  }
  if (!found) { say(100, ''); return { type: '', serial: '', calDate: '', dofu: '', due: '', raw: '' }; }

  // 2. The sticker area, read at a good letter size
  const big = await prepImage(dataUrl, found.rot, 2400);
  const k = big.width / found.small.width;
  const labelWords = found.lines.flatMap(l => l.words).filter(w => LABEL_RE.test(w.text));
  let wh = median((labelWords.length ? labelWords : found.lines.flatMap(l => l.words)).map(w => w.bbox.y1 - w.bbox.y0)) * k;
  wh = Math.max(8, wh);
  const clampBox = (x0, y0, x1, y1) => {
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(big.width, x1); y1 = Math.min(big.height, y1);
    return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
  };
  const L = found.lines.map(l => l.bbox);
  const block = clampBox(Math.min(...L.map(b => b.x0)) * k - 2 * wh, Math.min(...L.map(b => b.y0)) * k - 1.5 * wh,
    Math.max(...L.map(b => b.x1)) * k + 8 * wh, Math.max(...L.map(b => b.y1)) * k + 2.5 * wh);
  // A few sizes (and one slightly blurred): different sizes get different characters wrong,
  // so the right value is the one most of them agree on
  const BLOCK = [{ th: 34 }, { th: 48 }, { th: 40, blur: true }];
  let lineSrc = null;
  for (let i = 0; i < BLOCK.length; i++) {
    say(20 + i * 6, '');
    const sc = BLOCK[i].th / wh;
    const d = await ocrRead(cropCanvas(big, block, sc, BLOCK[i].blur), '6');
    vote(d.text);
    if (BLOCK[i].th === 48) lineSrc = { d, sc };
  }

  // 3. Each line on its own at several sizes. Dot-printed digits (9 vs 5, 0 vs 8) come out
  // differently at each size; reading the line many ways lets the right digit win the vote.
  const rows = lineSrc.d.lines.filter(l => /\w{2}/.test(l.text) && LABEL_RE.test(l.text));
  const LINE = [{ th: 28 }, { th: 40 }, { th: 22, blur: true }, { th: 28, blur: true }, { th: 34, blur: true }, { th: 40, blur: true }, { th: 48, blur: true }];
  for (let i = 0; i < rows.length; i++) {
    const b = rows[i].bbox, sc = lineSrc.sc, h = (b.y1 - b.y0) / sc;
    const box = clampBox(block.x + b.x0 / sc - h, block.y + b.y0 / sc - h * 0.2, block.x + b.x1 / sc + h * 2, block.y + b.y1 / sc + h * 0.2);
    for (const [j, v] of LINE.entries()) {
      say(45 + ((i + j / LINE.length) / rows.length) * 54, '');
      vote((await ocrRead(cropCanvas(big, box, v.th / wh, v.blur), '7')).text);
    }
  }

  // 4. Pick the values
  const best = pickVotes(votes);
  inferOtherDate(best, texts.join('\n'));
  best.raw = texts.join('\n---\n');
  say(100, '');
  return best;
}

// A known gauge type at the start of what was read ("Micrometer Heey" -> "Micrometer")
function typeFrom(t) {
  const words = t.split(/\s+/);
  for (let n = words.length; n >= 1; n--) {
    const s = snapType(words.slice(0, n).join(' '));
    if (GAUGE_TYPES.includes(s)) return s;
  }
  return t;
}

// Most-agreed value per field, skipping values that can't be right
function pickVotes(votes) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const yr = today.getFullYear();
  const days = (a, b) => (new Date(b) - new Date(a)) / 86400000;
  const top = (obj, ok = () => true) => Object.entries(obj).filter(([v]) => ok(v)).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
  const iso = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const yrOk = v => +v.slice(0, 4) >= yr - 6 && +v.slice(0, 4) <= yr + 6;
  const calOk = v => yrOk(v) && days(iso, v) <= 60; // not (much) in the future
  const cals = top(votes.calDate, calOk);
  // Due date read with a garbled year ("3/3/9007"): month and day are usually right, so take the
  // year (from the cal year to 3 years after) closest to the digits read, with due after cal
  if (cals[0]) {
    const cal = cals[0][0], cy = +cal.slice(0, 4), fixed = {};
    for (const [v, n] of Object.entries(votes.due)) {
      let use = v;
      if (!yrOk(v) || days(cal, v) <= 20) { // garbled year, or "due" before the cal date ("2021" for "2027")
        let bestD = 4;
        for (let y = cy; y <= cy + 3; y++) {
          const cand = y + v.slice(4);
          const d = editDistance(v.slice(0, 4), String(y), {});
          if (days(cal, cand) > 20 && d < bestD) { bestD = d; use = cand; }
        }
      }
      fixed[use] = (fixed[use] || 0) + n;
    }
    votes.due = fixed;
  }
  const dues = top(votes.due, yrOk);
  let calDate = cals[0] ? cals[0][0] : '', due = dues[0] ? dues[0][0] : '';
  // Best pair where the due date comes after the cal date (within 5 years)
  let bestS = -1;
  for (const [c, cv] of cals) for (const [d, dv] of dues) {
    const g = days(c, d);
    if (g > 20 && g < 5 * 366 && cv + dv > bestS) { bestS = cv + dv; calDate = c; due = d; }
  }
  const pick = o => (top(o)[0] || [''])[0];
  return { type: pick(votes.type), serial: pick(votes.serial), calDate, dofu: pick(votes.dofu), due };
}

// A lost month/day slash ("1113/2027") is handled by repairDate, only when the split is certain:
// guessing here turned "11/2026" (day lost) into January 1st
const DATE_RE = /(\d{1,2})\s*[\/\-.,]\s*(\d{1,2})\s*[\/\-.]\s*(\d{4}|\d{2}\b)/;

// "2926" -> "2026": the 0 in the year read as another digit (years on stickers are 20xx)
const fixYear = y => (y.length === 2 ? '20' + y : /^2[1-9]\d\d$/.test(y) ? '20' + y.slice(2) : y);

function toIsoDate(m) {
  if (!m) return '';
  let [, mo, d, y] = m;
  if (y === '20') return ''; // "11/3/20…" is a year cut short, not 2020
  y = fixYear(y);
  mo = +mo; d = +d;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// A slash between month and day read as a digit ("3/10/2027" -> "3310/2027"). Try each way of
// splitting the digits (dropping at most one middle character as the lost slash) and use it only
// if exactly one gives a real month/day. Otherwise leave it blank.
function repairDate(s) {
  // both slashes lost ("332027") or one ("3310/2027")
  const m = s.match(/(\d{3,4})\s*[\/\-.,]\s*(2\d{3})\b/) || s.match(/(?<!\d)(\d{2,4})(20\d{2})\b/);
  if (!m) return '';
  const run = m[1], y = fixYear(m[2]), found = new Set();
  const ok = (mo, d) => mo.length <= 2 && d.length <= 2 && +mo >= 1 && +mo <= 12 && +d >= 1 && +d <= 31;
  for (let i = 1; i < run.length; i++) {
    const a = run.slice(0, i), b = run.slice(i);
    if (ok(a, b)) found.add(`${y}-${a.padStart(2, '0')}-${b.padStart(2, '0')}`);
    const b2 = run.slice(i + 1);
    if (b2 && ok(a, b2)) found.add(`${y}-${a.padStart(2, '0')}-${b2.padStart(2, '0')}`);
  }
  return found.size === 1 ? [...found][0] : '';
}

const dateAfter = s => toIsoDate(s.match(DATE_RE)) || repairDate(s);

// One date found, the other's label lost ("Calib Date: 3/10/2027" with "Due" unreadable):
// if exactly one other date is on the sticker and it is in the right order (due after cal,
// within 3 years), use it. Not for stickers with a DOFU (three dates). Anything less certain stays blank.
function inferOtherDate(out, text) {
  if (out.dofu || !!out.calDate === !!out.due) return;
  const known = out.calDate || out.due;
  const others = [...new Set(text.split('\n').map(l => dateAfter(l)).filter(d => d && d !== known))];
  if (others.length !== 1) return;
  // 1 month to 3 years apart: a misread copy of the same date (11/10 vs 11/16) is too close to count
  const gapOk = (a, b) => { const y = (new Date(b) - new Date(a)) / (365.25 * 86400000); return y >= 0.08 && y <= 3; };
  if (out.calDate && gapOk(out.calDate, others[0])) out.due = others[0];
  else if (out.due && gapOk(others[0], out.due)) out.calDate = others[0];
}

// Gauge types seen on stickers; a misread type is snapped to the closest one ("Calipsi" -> "Caliper")
const GAUGE_TYPES = ['Micrometer', 'Digital Caliper', 'Dial Caliper', 'Caliper', 'Dial Indicator', 'Protractor', 'Bevel Protractor',
  'Pi Tape', 'Tape Measure', 'Height Gauge', 'Depth Gauge', 'Thread Gauge', 'Bore Gauge', 'Pressure Gauge', 'Thickness Gauge', 'Thermometer', 'Ruler', 'Square'];
function snapType(t, extra = []) {
  if (!t) return '';
  const list = [...new Set([...extra.filter(Boolean), ...GAUGE_TYPES])];
  const sq = s => s.toLowerCase().replace(/[^a-z]/g, '');
  let best = '', bestD = Infinity;
  for (const k of list) { const d = editDistance(sq(t), sq(k), {}); if (d < bestD) { bestD = d; best = k; } }
  return bestD <= Math.max(1, Math.floor(sq(t).length / 5)) ? best : t;
}

// Two sticker layouts are in use:
//   A) "S/N … / Cal Date … / DOFU … / Due …"
//   B) "Gage Type: … / Gage Number: … / Last Calib Date: … / Due Calib Date: …" (or "Calib due date:")
// Each line is read on its own first (B), then the older whole-text matching fills any gaps (A).
function parseSticker(text) {
  const raw = text;
  // Normalize common misreads in labels only
  const t = text.replace(/[|]/g, '/').replace(/\r/g, '')
    .replace(/([\/\-.]\s*)(2\d)\s+(\d{2})\b/g, '$1$2$3'); // year split by a gap: "11/3/20 26"
  const out = { type: '', serial: '', calDate: '', dofu: '', due: '', raw };

  const isSerial = s => /\d.*\d/.test(s); // a real gauge number has digits; "LAST" is a stray word
  // Rejoin a label split over two lines ("Last Calib" / "Date: 11/10/2026")
  const lines = [];
  for (const l of t.split('\n').map(l => l.trim()).filter(Boolean)) {
    const prev = lines[lines.length - 1];
    if (prev != null && !/\d/.test(prev) && /^da[tl1]e\b/i.test(l)) lines[lines.length - 1] = prev + ' ' + l;
    else lines.push(l);
  }
  let afterLast = false; // the line after "Last Calib Date" is the due date, even if its label is unreadable
  for (const line of lines) {
    // Every label is checked on every line: scattered reads can run several labels together
    let m;
    if (afterLast && !out.due && !LABEL_RE.test(line.replace(/da[tl1]e|ca\w*/gi, ''))) out.due = dateAfter(line);
    afterLast = false;
    if (!out.type && /G[a-z]{1,3}e\s*t[yv]pe/i.test(line) && (m = line.match(/t[yv]pe\s*[:.;]?\s*([A-Za-z][A-Za-z .\-]{2,})/i))) out.type = cleanType(m[1]);
    // "Gage" unreadable ("ia Type: Dial Indicator"): only if it is a known gauge type
    if (!out.type && (m = line.match(/t[yv]pe\s*[:.;]\s*([A-Za-z][A-Za-z .\-]{2,})/i)) && GAUGE_TYPES.includes(typeFrom(cleanType(m[1])))) out.type = cleanType(m[1]);
    if (!out.serial && /G[a-z]{1,3}e\s*n[uo]m|[uo]mb[eo]r\b|Serial\s*N/i.test(line)) {
      m = line.match(/(?:[uo]m\w*|Serial\s*N\w*)\s*[.:;,]*\s*([A-Z0-9][A-Z0-9\-]{3,})/i);
      if (m && isSerial(m[1])) out.serial = m[1].toUpperCase();
    }
    // Due: first date after the word "due" ("Due Calib Date: …" and "Calib due date: …")
    const dueM = /\bdu[eo]\b/i.exec(line);
    if (dueM && !out.due) out.due = dateAfter(line.slice(dueM.index));
    // Cal date: after "Last …" or "Cal(ib) Date", but not the "Calib Date" that belongs to "Due Calib Date",
    // and only up to a "due" label further along the same line
    let calM = /last/i.exec(line) || /ca[l1](?:ib)?\.?\s*da[tl1]e/i.exec(line);
    if (calM && dueM && !/last/i.test(calM[0]) && calM.index > dueM.index && calM.index - dueM.index < 10) calM = null;
    if (calM && !out.calDate) {
      out.calDate = dateAfter(line.slice(calM.index, dueM && dueM.index > calM.index ? dueM.index : line.length));
      // "Last Calib Date" stickers only (the older "Cal Date" stickers have DOFU on the next line)
      if (out.calDate && !dueM && /last|ca[l1]ib/i.test(line)) afterLast = true;
    }
  }

  const sn = t.match(/S\s*[\/\\]?\s*N\s*[:.;]?\s*([A-Z0-9][A-Z0-9\-]{3,})/i);
  if (!out.serial && sn && isSerial(sn[1])) out.serial = sn[1].toUpperCase();

  // Date right after its label (labels are often slightly misread: "ca Date", "SOFU")
  const LABELS = {
    calDate: /C?a[l1I]?\s*Da[tl1]e\s*[:.;]?/i,
    dofu: /[DSO0]?\s*O\s*F\s*U\s*[:.;]?/,
    due: /Du[eo]\s*(Date)?\s*[:.;]?/i,
  };
  let anyLabel = !!(out.calDate || out.due || /G[a-z]{1,3}e\s*(t[yv]pe|n[uo]m)|ca[l1]ib/i.test(t));
  for (const [k, re] of Object.entries(LABELS)) {
    if (out[k]) continue;
    const m = t.match(re);
    if (!m) continue;
    anyLabel = true;
    // 24 characters: enough for "Calib Date: 11/24/2026" without cutting the year short
    const rest = t.slice(m.index + m[0].length, m.index + m[0].length + 24);
    out[k] = toIsoDate(rest.match(DATE_RE));
  }

  inferOtherDate(out, t);

  // Serial with its label lost (scattered text): one long number that isn't part of a date
  if (!out.serial && anyLabel) {
    const noDates = t.replace(new RegExp(DATE_RE, 'g'), ' ');
    // (not a date that lost its slashes, like "1132026")
    const cands = [...new Set(noDates.match(/\b[A-Z]?\d{6,}\b/g) || [])].filter(c => !/^\d{1,4}20[1-4]\d$/.test(c));
    if (cands.length === 1) out.serial = cands[0];
  }

  // Only guess by order when no labels were readable at all; a blank is safer than a wrong date
  if (!anyLabel) {
    const all = [...t.matchAll(new RegExp(DATE_RE, 'g'))].map(toIsoDate).filter(Boolean);
    if (all.length === 2) { out.calDate = all[0]; out.due = all[1]; }
    if (all.length === 3) { out.calDate = all[0]; out.dofu = all[1]; out.due = all[2]; }
  }
  return out;
}

// "M icrometer" -> "Micrometer"; stop at stray scraps after the type ("Digital Caliper NJ NS")
function cleanType(s) {
  const words = s.replace(/[^A-Za-z ]/g, ' ').replace(/\b([A-Za-z])\s+([a-z]{3,})/g, '$1$2').trim().split(/\s+/);
  const keep = [];
  for (const w of words) { if (w.length < 3) break; keep.push(w[0].toUpperCase() + w.slice(1).toLowerCase()); }
  return keep.join(' ');
}

// Snap a misread serial to a gauge already confirmed on this phone (e.g. 1 vs I, 6 vs 8)
function matchKnownSerial(serial, known) {
  if (!serial || known.includes(serial)) return { serial, matched: false };
  const LOOK = { '1': 'I', 'I': '1', '0': 'O', 'O': '0', '8': '6', '6': '8', '5': 'S', 'S': '5', 'B': '8', '2': 'Z', 'Z': '2' };
  let best = null, bestD = 3;
  for (const k of known) {
    if (Math.abs(k.length - serial.length) > 1) continue;
    const d = editDistance(serial, k, LOOK);
    if (d < bestD) { bestD = d; best = k; }
  }
  return best && bestD <= 2 ? { serial: best, matched: true, read: serial } : { serial, matched: false };
}
function editDistance(a, b, look) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const sub = a[i - 1] === b[j - 1] ? 0 : look[a[i - 1]] === b[j - 1] ? 0.5 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + sub);
    }
  return dp[a.length][b.length];
}

// Calibration status from the due date
function gaugeStatus(g, dueSoonDays = 30) {
  if (!g.due) return { key: 'unknown', label: 'No due date', cls: 'warn' };
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const due = new Date(g.due + 'T00:00:00');
  const days = Math.round((due - today) / 86400000);
  if (days < 0) return { key: 'overdue', label: `OVERDUE (${-days} d)`, cls: 'bad' };
  if (days <= dueSoonDays) return { key: 'soon', label: `Due soon (${days} d)`, cls: 'warn' };
  return { key: 'ok', label: 'Current', cls: 'good' };
}
