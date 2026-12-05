// Reads a work order PDF (form SOP-17-F01) on the phone. Nothing is uploaded.
// Values are matched to labels by their position on the page.

const PDFJS_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
const EXPECTED_FORM = 'SOP-17-F01';
const EXPECTED_REV = '17';

async function pdfItems(data) {
  const pdfjs = await import(PDFJS_URL);
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  const doc = await pdfjs.getDocument({ data }).promise;
  const page = await doc.getPage(1);
  const tc = await page.getTextContent();
  return tc.items
    .filter(i => i.str.trim())
    .map(i => ({ s: i.str.trim(), x: i.transform[4], y: i.transform[5], w: i.width }));
}

// Work orders come out at different page scales, so every distance is measured
// in "rows" (h = the spacing between two inspection plan lines on this page).
const RIGHT_LABELS = [/^Ovality$/, /^Dimensions \(OD\)$/, /^Weight$/, /^Bevel Angle$/, /^Land on Bevel$/, /^Hooked Ends$/, /^Overall Straightness$/, /^ID Trim Height$/];

function parseWorkOrder(items) {
  const warnings = [];
  const find = re => items.find(i => re.test(i.s));
  const dimLab = find(/^Dimensions \(OD\)$/), wtLab = find(/^Weight$/);
  const h = dimLab && wtLab && Math.abs(dimLab.y - wtLab.y) > 2 ? Math.abs(dimLab.y - wtLab.y) : 12;
  const sameLine = (a, b) => Math.abs(a.y - b.y) <= Math.max(1.5, h * 0.3);
  const isLabel = i => /:$/.test(i.s);

  // Value to the right of a label, stopping at the next label on that line
  function valueRight(re) {
    const lab = find(re);
    if (!lab) return null;
    const inline = lab.s.replace(re, '').replace(/^[:\s]+/, '').trim();
    if (inline) return inline;
    const right = items.filter(i => i !== lab && sameLine(i, lab) && i.x >= lab.x + lab.w - 2).sort((a, b) => a.x - b.x);
    const first = right[0];
    if (!first || isLabel(first)) return null;
    return first.s;
  }

  const num = s => {
    if (s == null) return null;
    const m = String(s).replace(/['"]/g, '').match(/-?\d+(\.\d+)?/);
    return m ? parseFloat(m[0]) : null;
  };
  const clean = s => (s == null || /^[-'’]+$/.test(s) ? null : s.replace(/''/g, '"'));

  // Inspection plan: header row is Min Max (left) Min Max Aim (right), found by order not position
  const center = i => i.x + i.w / 2;
  const headers = items.filter(i => /^(Min|Max|Aim)$/.test(i.s));
  const hy = headers.length ? headers.reduce((m, i) => (m[Math.round(i.y)] = (m[Math.round(i.y)] || 0) + 1, m), {}) : {};
  const headY = +Object.keys(hy).sort((a, b) => hy[b] - hy[a])[0];
  const row = headers.filter(i => Math.abs(i.y - headY) <= 2).sort((a, b) => a.x - b.x);
  const mins = row.filter(i => i.s === 'Min'), maxs = row.filter(i => i.s === 'Max'), aim = row.find(i => i.s === 'Aim');
  const rightLabelX = Math.min(...RIGHT_LABELS.map(find).filter(Boolean).map(i => i.x));
  const COLS = {
    left: mins[0] && maxs[0] ? { min: center(mins[0]), max: center(maxs[0]), cap: isFinite(rightLabelX) ? rightLabelX - 2 : Infinity } : null,
    right: mins[1] && maxs[1] ? { min: center(mins[1]), max: center(maxs[1]), cap: aim ? (center(maxs[1]) + center(aim)) / 2 : Infinity } : null,
  };
  function minMax(re, side) {
    const lab = find(re);
    const c = COLS[side];
    if (!lab || !c) return null;
    const out = { min: null, max: null, minText: null, maxText: null };
    items
      .filter(i => i !== lab && sameLine(i, lab) && i.x > lab.x + lab.w - 1 && center(i) < c.cap)
      .forEach(i => {
        const cx = center(i);
        const key = Math.abs(cx - c.min) < Math.abs(cx - c.max) ? 'min' : 'max';
        const v = clean(i.s);
        if (v && !/^N\/A$/i.test(v)) {
          out[key + 'Text'] = v;
          out[key] = num(v);
        } else if (v) out[key + 'Text'] = v;
      });
    return out;
  }

  const wo = {};
  const form = find(/^SOP-\d+-F\d+/);
  wo.form = form ? form.s : null;
  const rev = find(/^Revision:\s*\d+/);
  wo.revision = rev ? rev.s.replace(/\D+/g, '') : null;
  if (wo.form !== EXPECTED_FORM || wo.revision !== EXPECTED_REV) {
    warnings.push(`This form is ${wo.form || 'unknown'} rev ${wo.revision || '?'}; the app was set up for ${EXPECTED_FORM} rev ${EXPECTED_REV}. Check every value carefully.`);
  }

  wo.number = valueRight(/^Work Order No:?/);
  wo.revisionNo = valueRight(/^W\.O\. Revision No:?/);
  wo.spec = valueRight(/^Pipe Spec:?/);
  wo.size = clean(valueRight(/^Pipe Size:?/));
  wo.wall = valueRight(/^Wall Thickness:?/);
  wo.grade = valueRight(/^Pipe Grade:?/);
  wo.weightFt = valueRight(/^Weight\/ft:?/);
  wo.testPressure = valueRight(/^Test Pressure:?/);
  wo.joints = valueRight(/^or # of Joints:?/);

  const lim = {};
  lim.ovality = minMax(/^Ovality$/, 'right');
  lim.od = minMax(/^Dimensions \(OD\)$/, 'right');
  lim.weight = minMax(/^Weight$/, 'right');
  lim.bevelAngle = minMax(/^Bevel Angle$/, 'right');
  const land = minMax(/^Land on Bevel$/, 'right');
  lim.hookedEnds = minMax(/^Hooked Ends$/, 'right');
  lim.straightness = minMax(/^Overall Straightness$/, 'right');
  lim.idTrim = minMax(/^ID Trim Height$/, 'right');
  lim.crush = minMax(/^Crush-crop/, 'left');

  // Bevel: numbers = beveled; N/A + "No Burrs / No Lips" = plain end
  const bevelNumbers = lim.bevelAngle && (lim.bevelAngle.min != null || lim.bevelAngle.max != null);
  wo.beveled = !!bevelNumbers;
  if (land && (land.min != null || land.max != null)) lim.bevelLand = land;
  wo.endNote = land && !(land.min != null || land.max != null) ? [land.minText, land.maxText].filter(Boolean).join(' / ') : null;

  // Hydro: "2900 / 5 sec"
  if (wo.testPressure) {
    const m = wo.testPressure.match(/(\d[\d,]*)\s*\/\s*(\d+)/);
    if (m) {
      lim.pressure = { min: parseFloat(m[1].replace(/,/g, '')), max: null };
      lim.dwell = { min: parseFloat(m[2]), max: null };
    }
  }

  // WLUT criteria: the option label just right of the check mark
  const wl = find(/^WLUT Inspection Criteria/);
  if (wl) {
    const checks = items.filter(i => /[✔✓]/.test(i.s) && Math.abs(i.y - wl.y) <= h * 0.5);
    const opts = items.filter(i => /^\d+%$/.test(i.s) && sameLine(i, wl));
    if (checks.length) {
      const ck = checks[0];
      const opt = opts.filter(o => o.x > ck.x).sort((a, b) => a.x - b.x)[0];
      wo.wlut = opt ? opt.s : null;
    }
  }

  // Stencil: the line under "Stencil Prime Pipe as follows..."
  const st = find(/^Stencil Prime Pipe/);
  if (st) {
    const below = items.filter(i => i.y < st.y - h * 0.3 && i.y > st.y - h * 2.5).sort((a, b) => b.y - a.y || a.x - b.x);
    if (below.length) wo.stencil = below.filter(i => sameLine(i, below[0])).map(i => i.s).join(' ');
  }

  // Special instructions: lines under the heading, never reaching the signature area
  // (names sit just above the "(Name/Signature)" labels), and stopping at a big gap
  const sp = find(/^Special Instructions$/);
  if (sp) {
    const sigs = items.filter(i => /\(Name\s*\/\s*Signature\)/i.test(i.s));
    const sigTop = sigs.length ? Math.max(...sigs.map(i => i.y)) + h * 2.5 : -Infinity;
    const cand = items
      .filter(i => i !== sp && i.y <= sp.y + h * 0.3 && i.y > sigTop)
      .sort((a, b) => b.y - a.y || a.x - b.x);
    // 1) group pieces of text into printed lines
    const lines = [];
    let lastY = sp.y;
    for (const i of cand) {
      if (lastY - i.y > h * 2.6) break;
      const ln = lines[lines.length - 1];
      if (ln && sameLine(ln, i)) ln.parts.push(i);
      else lines.push({ y: i.y, parts: [i] });
      lastY = i.y;
    }
    // words on one line can sit at slightly different heights: put them in left-to-right order
    for (const ln of lines) {
      ln.parts.sort((a, b) => a.x - b.x);
      ln.s = ln.parts.map(p => p.s).join(' ');
      ln.r = Math.max(...ln.parts.map(p => p.x + (p.w || 0)));
    }
    // 2) join lines that wrap inside one paragraph, so a paragraph reads as one item.
    // A line continues the one above when that one didn't end a sentence and either
    // ran close to the right edge (it wrapped) or the new line starts lowercase.
    const pageRight = Math.max(...items.map(i => i.x + (i.w || 0)));
    const fullAt = sp.x + (pageRight - sp.x) * 0.6;
    const out = [];
    let prev = null;
    for (const ln of lines) {
      const cont = prev && !/[.!?:]$/.test(prev.s) && !/^([-•*]|\d+[.)])\s/.test(ln.s) && (prev.r >= fullAt || /^[a-z]/.test(ln.s));
      if (cont) out[out.length - 1] += ' ' + ln.s;
      else out.push(ln.s);
      prev = ln;
    }
    wo.special = out;
  }

  // Strip empty limits
  for (const k in lim) if (!lim[k] || (lim[k].min == null && lim[k].max == null)) delete lim[k];
  wo.lim = lim;
  wo.matType = guessMatType(wo.spec, wo.grade);
  if (!wo.number) warnings.push('Work order number not found.');
  if (!wo.lim.od) warnings.push('OD limits not found.');
  wo.warnings = warnings;
  return wo;
}

function guessMatType(spec = '', grade = '') {
  spec = (spec || '').toUpperCase();
  grade = (grade || '').toUpperCase();
  if (/ASTM/.test(spec)) return 'astm';
  if (/5L/.test(spec)) return 'linepipe';
  if (/UPG/.test(grade)) return 'upg';
  if (/5CT/.test(spec)) return 'fin5ct';
  return null;
}

async function readWorkOrderFile(file) {
  const data = new Uint8Array(await file.arrayBuffer());
  const items = await pdfItems(data);
  if (!items.length) throw new Error('No text found in this PDF. If it is a scanned image, the app cannot read it yet.');
  return parseWorkOrder(items);
}
