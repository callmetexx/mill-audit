// Reads a calibration sticker photo on the phone (Tesseract.js). Nothing is uploaded.
// The auditor always confirms the values before saving.

const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

// Grayscale + contrast stretch, scaled so text is large enough to read
function prepImage(dataUrl) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(2, 2000 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, c.width, c.height);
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

async function readSticker(dataUrl, onProgress) {
  await loadScript(TESSERACT_URL);
  const canvas = await prepImage(dataUrl);
  const res = await Tesseract.recognize(canvas, 'eng', {
    logger: m => onProgress && m.status === 'recognizing text' && onProgress(Math.round(m.progress * 100)),
  });
  return parseSticker(res.data.text);
}

// Month/day separator may be lost in the photo ("1113/2027"), so it is optional
const DATE_RE = /(\d{1,2})\s*[\/\-.]?\s*(\d{1,2})\s*[\/\-.]\s*(\d{4}|\d{2}\b)/;

function toIsoDate(m) {
  if (!m) return '';
  let [, mo, d, y] = m;
  if (y.length === 2) y = '20' + y;
  mo = +mo; d = +d;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function parseSticker(text) {
  const raw = text;
  // Normalize common misreads in labels only
  const t = text.replace(/[|]/g, '/').replace(/\r/g, '');
  const out = { serial: '', calDate: '', dofu: '', due: '', raw };

  const sn = t.match(/S\s*[\/\\]?\s*N\s*[:.;]?\s*([A-Z0-9][A-Z0-9\-]{3,})/i);
  if (sn) out.serial = sn[1].toUpperCase();

  // Date right after its label (labels are often slightly misread: "ca Date", "SOFU")
  const LABELS = {
    calDate: /C?a[l1I]?\s*Da[tl1]e\s*[:.;]?/i,
    dofu: /[DSO0]?\s*O\s*F\s*U\s*[:.;]?/,
    due: /Du[eo]\s*(Date)?\s*[:.;]?/i,
  };
  let anyLabel = false;
  for (const [k, re] of Object.entries(LABELS)) {
    const m = t.match(re);
    if (!m) continue;
    anyLabel = true;
    const rest = t.slice(m.index + m[0].length, m.index + m[0].length + 16);
    out[k] = toIsoDate(rest.match(DATE_RE));
  }

  // Only guess by order when no labels were readable at all; a blank is safer than a wrong date
  if (!anyLabel) {
    const all = [...t.matchAll(new RegExp(DATE_RE, 'g'))].map(toIsoDate).filter(Boolean);
    if (all.length === 2) { out.calDate = all[0]; out.due = all[1]; }
    if (all.length === 3) { out.calDate = all[0]; out.dofu = all[1]; out.due = all[2]; }
  }
  return out;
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
