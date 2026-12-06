// Mill Audit app: screens, state and interactions.

let S = Settings.load();
let A = null; // current audit
let view = { name: 'home' };
const $app = document.getElementById('app');

// Light / dark: "auto" follows the phone's setting and switches live when the phone does.
const darkQuery = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
function applyTheme() {
  const dark = S.theme === 'dark' || (S.theme !== 'light' && !!darkQuery?.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0b0e11' : '#1f2933');
}
applyTheme();
darkQuery?.addEventListener?.('change', applyTheme);

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmtTime = iso => iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
const fmtDate = iso => { if (!iso) return ''; const [y, m, d] = iso.split('-'); return `${+m}/${+d}/${y}`; };

function newAudit() {
  return { id: uid(), date: todayIso(), shift: '', auditor: S.lastAuditor || '', wo: null, wos: [], matType: null, stations: {}, photos: {}, created: new Date().toISOString() };
}
function st(sid) {
  const s = (A.stations[sid] ||= { q: {}, m: {}, t: {}, docs: {}, docsNote: '', gauges: [], notes: '', wlut: [] });
  s.photos ||= []; // station photos: [{ id, cap }]
  return s;
}

let saveTimer;
// touched = a real change to the audit (so a saved copy on the phone is now out of date)
function save(touched = true) {
  if (touched) A.changedAt = new Date().toISOString();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => DB.put('kv', 'audit', A), 300);
}
function saveSettings() { Settings.save(S); }

// ---------- Rules ----------
function applies(item) {
  const r = { show: true, reason: '', mismatch: '' };
  if (!item.rule) return r;
  const mt = A.matType;
  if (!mt) return r;
  const v = S.rules[item.rule]?.[mt];
  if (v === 'no') return { show: false, reason: `N/A for ${MAT_TYPES[mt]}` };
  if (v === 'wo') {
    if (!A.wo) return r;
    const beveled = A.wo.beveled;
    if (item.rule === 'bevel' && !beveled) return { show: false, reason: 'Work order lists bevel as N/A (plain end)' };
    if (item.rule === 'plainEnd' && beveled) return { show: false, reason: 'Work order has bevel limits (beveled pipe)' };
    return r;
  }
  if (v === 'yes' && item.rule === 'bevel' && A.wo && !A.wo.beveled) r.mismatch = 'Work order lists bevel as N/A — check the work order';
  return r;
}
function questionText(item) {
  if (item.numbering) {
    if (A.matType === 'astm') return 'Each pipe is marked with its coil number (C1, C2, C3…)';
    if (A.matType === 'linepipe') return 'Each pipe is marked with its joint number (1, 2, 3…)';
  }
  return item.text;
}
function limitFor(item) {
  return item.lim ? A.wo?.lim?.[item.lim] || null : null;
}
function measStatus(item, val) {
  if (val === '' || val == null) return null;
  const v = parseFloat(val);
  if (isNaN(v)) return { cls: 'warn', label: 'Not a number' };
  const l = limitFor(item);
  if (!l) return null;
  if (l.min != null && v < l.min) return { cls: 'bad', label: `Below min ${l.min}` };
  if (l.max != null && v > l.max) return { cls: 'bad', label: `Above max ${l.max}` };
  return { cls: 'good', label: 'In spec' };
}

// Questions: Pass/Fail/N/A ('q') or Yes/No/N/A ('yn', where item.bad is the finding)
const isQ = i => i.type === 'q' || i.type === 'yn';
const isBad = (i, a) => !!a?.v && (i.type === 'yn' ? a.v === i.bad : a.v === 'fail');
const ANSWERS = {
  q: [['pass', 'Pass'], ['fail', 'Fail'], ['na', 'N/A']],
  yn: [['yes', 'Yes'], ['no', 'No'], ['na', 'N/A']],
};
const answerText = (i, v) => (ANSWERS[i.type].find(([k]) => k === v) || [])[1];

// Questions with autoFrom answer themselves from the readings: any out of spec = Fail, all in spec = Pass.
// Only while the auditor hasn't picked an answer by hand.
function autoAnswer(station) {
  const s = st(station.id);
  const changed = [];
  for (const q of station.items.filter(i => i.autoFrom)) {
    const a = s.q[q.id] || {};
    if (a.v && !a.auto) continue;
    const ms = q.autoFrom
      .map(id => station.items.find(i => i.id === id))
      .filter(i => i && applies(i).show)
      .map(i => ({ i, st: measStatus(i, s.m[i.id]) }))
      .filter(x => x.st && x.st.cls !== 'warn');
    const bad = ms.filter(x => x.st.cls === 'bad');
    let v;
    if (bad.length) v = 'fail';
    else if (ms.length) v = 'pass';
    const next = { ...a, v, auto: !!v };
    if (v === 'fail' && (!a.c || a.cAuto)) { next.c = 'Out of spec: ' + bad.map(x => `${x.i.label} ${s.m[x.i.id]}`).join(', '); next.cAuto = true; }
    if (v !== 'fail' && a.cAuto) { next.c = ''; next.cAuto = false; }
    if (next.v !== a.v || next.c !== a.c) { s.q[q.id] = next; changed.push(q); }
  }
  return changed;
}

function visibleItems(station) {
  const s = st(station.id);
  return station.items.filter(i => i.type !== 'group' && applies(i).show && !(i.hydro && s.bypass));
}

function stationSummary(station) {
  const s = st(station.id);
  if (s.skipped) return { label: 'Line not running', cls: 'muted', fails: 0, answered: 0, total: 0 };
  let total = 0, answered = 0, fails = 0;
  for (const i of visibleItems(station)) {
    if (isQ(i)) { total++; const a = s.q[i.id]; if (a?.v) answered++; if (isBad(i, a)) fails++; }
    if (i.type === 'm') { const ms = measStatus(i, s.m[i.id]); if (ms?.cls === 'bad') fails++; }
  }
  if (station.docs) { total++; if (DOC_KEYS.every(([k]) => s.docs[k])) answered++; if (DOC_KEYS.some(([k]) => s.docs[k] === 'fail')) fails++; }
  for (const g of s.gauges) if (gaugeStatus(g, S.dueSoonDays).key === 'overdue') fails++;
  let label, cls;
  if (s.done) { label = (fails ? `${fails} issue${fails > 1 ? 's' : ''} · ` : '') + 'Done ' + fmtTime(s.done); cls = fails ? 'bad' : 'good'; }
  else if (answered || s.gauges.length || s.photos.length || Object.keys(s.m).length) { label = `${answered}/${total} answered` + (fails ? ` · ${fails} issue${fails > 1 ? 's' : ''}` : ''); cls = fails ? 'bad' : 'warn'; }
  else { label = 'Not started'; cls = 'muted'; }
  return { label, cls, fails, answered, total };
}

// ---------- Rendering ----------
function render() {
  const y = window.scrollY;
  if (!A) return;
  if (view.name === 'home') $app.innerHTML = renderHome();
  else if (view.name === 'station') $app.innerHTML = renderStation(STATIONS.find(s => s.id === view.sid));
  else if (view.name === 'settings') $app.innerHTML = renderSettings();
  if (view.keepScroll) window.scrollTo(0, y); else window.scrollTo(0, 0);
  view.keepScroll = false;
}
function rerender() { view.keepScroll = true; render(); }

function topbar(title, back) {
  return `<header class="top">${back ? `<button class="iconbtn" data-act="home" aria-label="Back">‹</button>` : `<span class="logo">◎</span>`}<h1>${esc(title)}</h1>${!back ? `<button class="iconbtn" data-act="settings" aria-label="Settings">⚙</button>` : '<span style="width:44px"></span>'}</header>`;
}

// WO special instructions. Short lines always show in full; a long paragraph shows its
// first few lines with a "Show all" toggle so it doesn't push the stations off screen.
function specialHtml(list) {
  if (!list?.length) return '';
  return `<div class="special">${list.map(s => s.length <= 160
    ? `<p>⚠ ${esc(s)}</p>`
    : `<details class="long"><summary><span class="sptxt">⚠ ${esc(s)}</span><span class="more"></span></summary></details>`).join('')}</div>`;
}

function renderHome() {
  const wo = A.wo;
  const auditorOpts = S.auditors.map(n => `<option ${n === A.auditor ? 'selected' : ''}>${esc(n)}</option>`).join('');
  const sums = STATIONS.map(stationSummary);
  const doneCount = STATIONS.filter(s => st(s.id).done || st(s.id).skipped).length;
  return `${topbar('Mill Audit')}
  <main>
    <section class="card">
      <div class="row2">
        <label>Date<input type="date" data-bind="date" value="${esc(A.date)}"></label>
        <div><span class="lbl">Shift</span><div class="seg">${['Days', 'Nights'].map(s => `<button data-act="shift" data-v="${s}" class="${A.shift === s ? 'on' : ''}">${s}</button>`).join('')}</div></div>
      </div>
      <label>Auditor
        <select data-bind="auditor"><option value="">${S.auditors.length ? 'Select…' : 'Add names in ⚙ Settings'}</option>${auditorOpts}</select>
      </label>
    </section>

    <section class="card">
      <h2>Work order</h2>
      ${wo ? `
        <div class="wo">
          <div class="wo-main"><b>WO ${esc(wo.number || '—')}</b> · ${esc(wo.size || '')} · ${esc(wo.wall || '')} wall · ${esc(wo.grade || '')}</div>
          <div class="muted">${esc(wo.spec || '')} · <b>${esc(MAT_TYPES[A.matType] || 'Material type not set')}</b> · ${wo.beveled ? 'Beveled' : 'Plain end'}</div>
          ${specialHtml(wo.special)}
        </div>
        <div class="btnrow"><button class="btn" data-act="woReview">View details</button><label class="btn">Load another WO<input type="file" accept="application/pdf" data-act="woFile" hidden></label></div>
        ${A.wos.length > 1 ? `<div class="muted small">WOs this shift: ${A.wos.map(w => esc(w.number)).join(', ')}</div>` : ''}
      ` : `
        <p class="muted">Load the work order PDF to fill in sizes, tolerances and which questions apply.</p>
        <div class="btnrow"><label class="btn primary">📄 Load work order PDF<input type="file" accept="application/pdf" data-act="woFile" hidden></label>
        <button class="btn" data-act="woManual">Enter manually</button></div>
      `}
    </section>

    <section class="card">
      <h2>Stations <span class="muted small">${doneCount}/${STATIONS.length} done</span></h2>
      <ul class="stations">
        ${STATIONS.map((s, i) => `<li><button data-act="open" data-sid="${s.id}"><span class="num">${i + 1}</span><span class="sname">${esc(s.name)}</span><span class="chip ${sums[i].cls}">${esc(sums[i].label)}</span><span class="chev">›</span></button></li>`).join('')}
      </ul>
    </section>

    <section class="card">
      <h2>Finish</h2>
      <p class="muted small">Creates a PDF report and an Excel file. Save them to your phone's Files, or share them to SharePoint or OneDrive.</p>
      ${A.savedAt ? `<p class="small ${isSaved() ? 'good-text' : 'warn-text'}">${isSaved() ? `✓ Saved at ${fmtTime(A.savedAt)}` : `Changed since last save at ${fmtTime(A.savedAt)}`}</p>` : ''}
      <div class="btnrow"><button class="btn primary" data-act="export">📤 Create PDF + Excel</button></div>
      <div class="btnrow"><button class="btn danger-outline" data-act="newAudit">Start new audit</button></div>
    </section>
  </main>`;
}

function qButtons(sid, item, a) {
  const v = a?.v;
  // Color: the "bad" answer turns red, the good one green, N/A gray
  const cls = k => (k === 'na' ? 'na' : isBad(item, { v: k }) ? 'fail' : 'pass');
  return `<div class="pfn">
    ${ANSWERS[item.type].map(([k, label]) => `<button data-act="answer" data-sid="${sid}" data-id="${item.id}" data-v="${k}" class="${cls(k)} ${v === k ? 'on' : ''}">${label}</button>`).join('')}
  </div>`;
}

function renderItem(station, item, s) {
  const ap = applies(item);
  const mismatch = ap.mismatch ? `<div class="flag">⚠ ${esc(ap.mismatch)}</div>` : '';
  if (item.type === 'group') return `<h3 class="group">${esc(item.label)}</h3>`;
  if (item.type === 't') {
    return `<label class="item">${esc(item.label)}<input type="text" data-field="t" data-sid="${station.id}" data-id="${item.id}" value="${esc(s.t[item.id] || '')}"></label>`;
  }
  if (item.type === 'm') {
    const l = limitFor(item);
    const lt = l ? [l.min != null ? `min ${l.min}` : null, l.max != null ? `max ${l.max}` : null].filter(Boolean).join(' · ') : '';
    const ms = measStatus(item, s.m[item.id]);
    return `<div class="item meas">${mismatch}
      <label>${esc(item.label)}${item.unit ? ` <span class="muted">(${esc(item.unit)})</span>` : ''}${lt ? `<span class="lim">${esc(lt)}</span>` : ''}
      <input type="text" inputmode="decimal" data-field="m" data-sid="${station.id}" data-id="${item.id}" value="${esc(s.m[item.id] || '')}"></label>
      <span class="chip ${ms?.cls || 'hidden'}" id="ms-${station.id}-${item.id}">${esc(ms?.label || '')}</span>
    </div>`;
  }
  // question
  const a = s.q[item.id];
  const bad = isBad(item, a);
  const hint = item.hint ? item.hint(A.wo) : null;
  const photos = (a?.photos || []).map(pid => `<img class="thumb" src="${A.photos[pid] || ''}" data-act="delPhoto" data-sid="${station.id}" data-id="${item.id}" data-pid="${pid}" title="Tap to remove">`).join('');
  const need = item.type === 'yn' ? 'If yes, explain briefly (required)' : 'Comment required for a fail';
  return `<div class="item q ${bad ? 'failed' : ''}" id="q-${station.id}-${item.id}">${mismatch}
    <div class="qtext">${esc(questionText(item))}</div>
    ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}
    ${item.autoFrom ? `<div class="muted small">${a?.auto ? '⚙ Set automatically from the readings below. Tap to change.' : 'Answers itself once readings are entered.'}</div>` : ''}
    ${qButtons(station.id, item, a)}
    ${bad || a?.c ? `<textarea placeholder="${bad ? need : 'Comment'}" data-field="qc" data-sid="${station.id}" data-id="${item.id}" class="${bad && !a?.c ? 'need' : ''}">${esc(a?.c || '')}</textarea>` : ''}
    ${item.numbering && A.matType && ['astm', 'linepipe'].includes(A.matType) ? `<input type="text" placeholder="Number seen (optional), e.g. ${A.matType === 'astm' ? 'C3' : '47'}" data-field="qn" data-sid="${station.id}" data-id="${item.id}" value="${esc(a?.n || '')}">` : ''}
    ${bad || photos ? `<div class="photos">${photos}<label class="btn small">📷 Photo<input type="file" accept="image/*" capture="environment" data-act="qPhoto" data-sid="${station.id}" data-id="${item.id}" hidden></label></div>` : ''}
  </div>`;
}

function renderStation(station) {
  const s = st(station.id);
  const idx = STATIONS.indexOf(station);
  const shown = [], hidden = [];
  let pendingGroup = null;
  for (const item of station.items) {
    if (item.type === 'group') { pendingGroup = item; continue; }
    if (item.hydro && s.bypass) continue;
    const ap = applies(item);
    if (ap.show) { if (pendingGroup) { shown.push(pendingGroup); pendingGroup = null; } shown.push(item); }
    else hidden.push([item, ap.reason]);
  }
  const docLabel = station.docs === 'inspector' ? 'Inspector' : 'Operator';
  const docsAll = DOC_KEYS.every(([k]) => s.docs[k] === 'ok');
  const docFail = DOC_KEYS.some(([k]) => s.docs[k] === 'fail');

  const body = s.skipped ? `<section class="card"><p>Marked as <b>line not running</b>. No questions are needed.</p><button class="btn" data-act="skip" data-sid="${station.id}">Undo</button></section>` : `
    ${station.docs ? `<section class="card">
      <h2>Document access</h2>
      <p class="muted small">${docLabel} can pull up in the system:</p>
      <div class="docs">${DOC_KEYS.map(([k, l]) => `<button data-act="doc" data-sid="${station.id}" data-k="${k}" class="${s.docs[k] || ''}">${s.docs[k] === 'ok' ? '✓' : s.docs[k] === 'fail' ? '✗' : '○'} ${l}</button>`).join('')}</div>
      <div class="btnrow"><button class="btn ${docsAll ? 'primary' : ''}" data-act="docsAll" data-sid="${station.id}">${docsAll ? '✓ All OK' : 'All OK'}</button></div>
      ${docFail ? `<textarea placeholder="What could they not pull up? (required)" data-field="docsNote" data-sid="${station.id}" class="${!s.docsNote ? 'need' : ''}">${esc(s.docsNote)}</textarea>` : ''}
      <p class="muted small">Tap a document to mark it ✗ if it could not be pulled up.</p>
    </section>` : ''}

    ${station.hydroBypass ? `<section class="card"><label class="toggle"><input type="checkbox" data-act="bypass" data-sid="${station.id}" ${s.bypass ? 'checked' : ''}> Hydro bypassed in mill</label>
      ${!s.bypass && A.wo?.lim?.pressure ? `<div class="hint">WO test pressure: ${A.wo.lim.pressure.min} psi for ${A.wo.lim.dwell?.min ?? '?'} sec</div>` : ''}</section>` : ''}

    ${station.note ? `<section class="card"><p class="muted small" style="margin:0">${esc(station.note)}</p></section>` : ''}

    ${shown.length ? `<section class="card">${shown.map(i => renderItem(station, i, s)).join('')}</section>` : ''}

    ${hidden.length ? `<details class="card na"><summary>Not applicable for this work order (${hidden.length})</summary>
      <p class="muted small">Hidden automatically. You can still answer them if needed.</p>
      ${hidden.map(([i, why]) => `<div class="why">${esc(why)}</div>${renderItem(station, i, s)}`).join('')}
    </details>` : ''}

    ${station.gauges ? renderGauges(station, s) : ''}

    <section class="card">
      <h2>Problems seen: notes and photos</h2>
      <label>Notes<textarea data-field="notes" data-sid="${station.id}" placeholder="Anything you noticed at this station">${esc(s.notes)}</textarea></label>
      ${s.photos.map((p, i) => `<div class="sphoto">
        <img class="thumb big" src="${A.photos[p.id] || ''}">
        <div class="sphoto-side">
          <input type="text" placeholder="What does this show? (optional)" data-field="sPhotoCap" data-sid="${station.id}" data-i="${i}" value="${esc(p.cap || '')}">
          <button class="link" data-act="delSPhoto" data-sid="${station.id}" data-i="${i}">remove photo</button>
        </div>
      </div>`).join('')}
      <div class="btnrow">
        <label class="btn">📷 Take photo<input type="file" accept="image/*" capture="environment" data-act="sPhoto" data-sid="${station.id}" hidden></label>
        <label class="btn">🖼 Add from library<input type="file" accept="image/*" multiple data-act="sPhoto" data-sid="${station.id}" hidden></label>
      </div>
    </section>`;

  return `${topbar(`${idx + 1}. ${station.name}`, true)}
  <main>
    ${A.wo ? `<div class="wobar">WO ${esc(A.wo.number || '')} · ${esc(A.wo.size || '')} · ${esc(A.wo.grade || '')} · ${esc(MAT_TYPES[A.matType] || '')}</div>` : `<div class="wobar warnbar">No work order loaded: all questions shown, no tolerances</div>`}
    ${body}
    <div class="footer-actions">
      ${!s.skipped ? `<button class="btn" data-act="skip" data-sid="${station.id}">Line not running</button>` : ''}
      ${s.done ? `<button class="btn" data-act="reopen" data-sid="${station.id}">Reopen (done ${fmtTime(s.done)})</button>` : `<button class="btn primary" data-act="done" data-sid="${station.id}">✓ Station done</button>`}
    </div>
    <div class="btnrow nav">
      ${idx > 0 ? `<button class="btn" data-act="open" data-sid="${STATIONS[idx - 1].id}">‹ ${esc(STATIONS[idx - 1].name)}</button>` : '<span></span>'}
      ${idx < STATIONS.length - 1 ? `<button class="btn" data-act="open" data-sid="${STATIONS[idx + 1].id}">${esc(STATIONS[idx + 1].name)} ›</button>` : ''}
    </div>
  </main>`;
}


function renderGauges(station, s) {
  const last = S.lastGauges[station.id] || [];
  return `<section class="card">
    <h2>Gauges <span class="muted small">calibration checked automatically</span></h2>
    ${s.gauges.map((g, i) => {
      const gs = gaugeStatus(g, S.dueSoonDays);
      return `<div class="gauge">
        ${g.photo && A.photos[g.photo] ? `<img class="thumb" src="${A.photos[g.photo]}">` : '<div class="thumb ph">⌀</div>'}
        <div class="ginfo"><b>${esc(g.type || 'Gauge')}</b> · S/N ${esc(g.serial || '—')}<br><span class="muted small">Cal ${esc(fmtDate(g.calDate) || '—')}${g.dofu ? ` · DOFU ${esc(fmtDate(g.dofu))}` : ''} · Due ${esc(fmtDate(g.due) || '—')}</span></div>
        <span class="chip ${gs.cls}">${esc(gs.label)}</span>
        <button class="link" data-act="gEdit" data-sid="${station.id}" data-i="${i}">edit</button>
      </div>`;
    }).join('') || '<p class="muted small">No gauges added yet.</p>'}
    <div class="btnrow">
      <label class="btn primary">📷 Scan sticker<input type="file" accept="image/*" capture="environment" data-act="gScan" data-sid="${station.id}" hidden></label>
      <label class="btn">🖼 Scan saved photo<input type="file" accept="image/*" data-act="gScan" data-sid="${station.id}" hidden></label>
      <button class="btn" data-act="gManual" data-sid="${station.id}">+ Enter manually</button>
    </div>
    <p class="muted small">Tip: get close so the sticker fills most of the photo, straight on, no glare.</p>
    ${last.length && !s.gauges.length ? `<div class="btnrow"><button class="btn" data-act="gLast" data-sid="${station.id}">↺ Use last gauges from this station (${last.length})</button></div>` : ''}
  </section>`;
}

function renderSettings() {
  const types = Object.keys(MAT_TYPES);
  return `${topbar('Settings', true)}
  <main>
    <section class="card">
      <h2>Auditors</h2>
      ${S.auditors.map((n, i) => `<div class="listrow"><span>${esc(n)}</span><button class="link" data-act="delAuditor" data-i="${i}">remove</button></div>`).join('') || '<p class="muted small">No names yet.</p>'}
      <div class="btnrow"><input type="text" id="newAuditor" placeholder="Name"><button class="btn" data-act="addAuditor">Add</button></div>
    </section>
    <section class="card">
      <h2>Appearance</h2>
      <div class="seg">${[['auto', 'Match phone'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button data-act="theme" data-v="${v}" class="${S.theme === v ? 'on' : ''}">${l}</button>`).join('')}</div>
    </section>
    <section class="card">
      <h2>Gauges</h2>
      <label>Warn "due soon" this many days ahead<input type="number" data-bind-s="dueSoonDays" value="${S.dueSoonDays}"></label>
    </section>
    <section class="card">
      <h2>Conditional question rules</h2>
      <p class="muted small">Which questions apply to each material type. "From WO" = decided by the work order (bevel values vs. N/A / No Burrs, No Lips).</p>
      <div class="tablewrap"><table class="rules">
        <tr><th></th>${types.map(t => `<th>${esc(MAT_TYPES[t])}</th>`).join('')}</tr>
        ${Object.entries(S.rules).map(([k, r]) => `<tr><td>${esc(r.label)}</td>${types.map(t => `<td><select data-rule="${k}" data-t="${t}">
          ${['yes', 'no', 'wo'].map(v => `<option value="${v}" ${r[t] === v ? 'selected' : ''}>${{ yes: 'Applies', no: 'N/A', wo: 'From WO' }[v]}</option>`).join('')}
        </select></td>`).join('')}</tr>`).join('')}
      </table></div>
      <div class="btnrow"><button class="btn" data-act="resetRules">Reset to defaults</button></div>
    </section>
    <section class="card">
      <p class="muted small">Everything is stored only on this phone until you create the PDF/Excel and share them.</p>
    </section>
  </main>`;
}

// ---------- Modals ----------
function modal(html) {
  closeModal();
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="sheet">${html}</div>`;
  document.body.appendChild(m);
  document.body.classList.add('noscroll');
  return m;
}
function closeModal() {
  document.querySelector('.modal')?.remove();
  document.body.classList.remove('noscroll');
}
// In-app "Are you sure?" dialog (the browser's own confirm() is blocked in some places)
function askConfirm(title, body = '', okLabel = 'OK', danger = false) {
  return new Promise(resolve => {
    const m = modal(`<h2>${esc(title)}</h2>${body ? `<p>${body}</p>` : ''}
      <div class="btnrow"><button class="btn" id="cfNo">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" id="cfYes">${esc(okLabel)}</button></div>`);
    m.querySelector('#cfNo').onclick = () => { closeModal(); resolve(false); };
    m.querySelector('#cfYes').onclick = () => { closeModal(); resolve(true); };
  });
}

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}

function limRow(label, l, unit = '') {
  if (!l) return `<tr><td>${esc(label)}</td><td colspan="2" class="muted">—</td></tr>`;
  return `<tr><td>${esc(label)}</td><td>${l.min ?? '—'}${l.min != null ? unit : ''}</td><td>${l.max ?? '—'}${l.max != null ? unit : ''}</td></tr>`;
}

function showWoReview(wo, isNew) {
  const mt = isNew ? wo.matType : A.matType;
  const m = modal(`
    <h2>${isNew ? 'Check the work order' : 'Work order details'}</h2>
    ${(wo.warnings || []).map(w => `<div class="flag">⚠ ${esc(w)}</div>`).join('')}
    <table class="kv">
      <tr><td>WO number</td><td><b>${esc(wo.number || '—')}</b></td></tr>
      <tr><td>Spec</td><td>${esc(wo.spec || '—')}</td></tr>
      <tr><td>Size / wall</td><td>${esc(wo.size || '—')} / ${esc(wo.wall || '—')}</td></tr>
      <tr><td>Grade</td><td>${esc(wo.grade || '—')}</td></tr>
      <tr><td>Weight/ft</td><td>${esc(wo.weightFt || '—')}</td></tr>
      <tr><td>Test pressure</td><td>${esc(wo.testPressure || '—')}</td></tr>
      <tr><td>Ends</td><td>${wo.beveled ? 'Beveled' : 'Plain end' + (wo.endNote ? ` (${esc(wo.endNote)})` : '')}</td></tr>
      <tr><td>WLUT criteria</td><td>${esc(wo.wlut || '—')}</td></tr>
      <tr><td>Stencil</td><td class="small">${esc(wo.stencil || '—')}</td></tr>
      ${wo.special?.length ? `<tr><td>Special instructions</td><td class="small">${wo.special.map(esc).join('<br>')}</td></tr>` : ''}
    </table>
    <h3>Tolerances</h3>
    <table class="kv lims"><tr><th></th><th>Min</th><th>Max</th></tr>
      ${limRow('OD', wo.lim?.od, '"')}${limRow('Ovality', wo.lim?.ovality, '"')}${limRow('Weight', wo.lim?.weight)}
      ${limRow('Bevel angle', wo.lim?.bevelAngle, '°')}${limRow('Bevel land', wo.lim?.bevelLand, '"')}
      ${limRow('Hooked ends', wo.lim?.hookedEnds, '"')}${limRow('Straightness', wo.lim?.straightness, '"')}
      ${limRow('Crush-crop', wo.lim?.crush)}
      ${limRow('Hydro pressure (psi)', wo.lim?.pressure)}${limRow('Dwell (sec)', wo.lim?.dwell)}
    </table>
    <label>Material type
      <select id="mtSel"><option value="">Select…</option>${Object.entries(MAT_TYPES).map(([k, v]) => `<option value="${k}" ${mt === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
    </label>
    <div class="btnrow">
      <button class="btn" data-act="closeModal">${isNew ? 'Cancel' : 'Close'}</button>
      <button class="btn primary" id="woUse">${isNew ? 'Use this work order' : 'Save'}</button>
    </div>`);
  m.querySelector('#woUse').onclick = () => {
    const sel = m.querySelector('#mtSel').value || null;
    if (!sel) { toast('Pick the material type'); return; }
    if (isNew) {
      A.wo = wo;
      A.wos = A.wos.filter(w => w.number !== wo.number).concat([{ number: wo.number, loaded: new Date().toISOString() }]);
    }
    A.matType = sel;
    save(); closeModal(); render();
  };
}

function showWoManual() {
  const m = modal(`
    <h2>Work order (manual)</h2>
    <p class="muted small">Without the PDF, no tolerances are checked.</p>
    <label>WO number<input id="mwo" type="text" inputmode="numeric"></label>
    <label>Material type<select id="mmt">${Object.entries(MAT_TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
    <label class="toggle"><input type="checkbox" id="mbev"> Pipe is beveled</label>
    <div class="btnrow"><button class="btn" data-act="closeModal">Cancel</button><button class="btn primary" id="mUse">Use</button></div>`);
  m.querySelector('#mUse').onclick = () => {
    const number = m.querySelector('#mwo').value.trim();
    A.wo = { number, beveled: m.querySelector('#mbev').checked, lim: {}, manual: true };
    A.wos = A.wos.concat([{ number, loaded: new Date().toISOString() }]);
    A.matType = m.querySelector('#mmt').value;
    save(); closeModal(); render();
  };
}

function showGaugeEditor(sid, idx, preset) {
  const s = st(sid);
  const g = idx != null ? { ...s.gauges[idx] } : { type: '', serial: '', calDate: '', dofu: '', due: '', photo: null, ...preset };
  const knownTypes = [...new Set(Object.values(S.gaugeTypes).filter(Boolean))];
  const m = modal(`
    <h2>${idx != null ? 'Edit gauge' : 'Add gauge'}</h2>
    ${g.photo && A.photos[g.photo] ? `<img class="preview" src="${A.photos[g.photo]}">` : ''}
    <div id="ocrStatus"></div>
    <label>Gauge type<input id="gType" list="gTypes" value="${esc(g.type)}" placeholder="e.g. Pi tape, Micrometer"></label>
    <datalist id="gTypes">${knownTypes.map(t => `<option value="${esc(t)}">`).join('')}</datalist>
    <label>Serial number<input id="gSerial" value="${esc(g.serial)}" autocapitalize="characters"></label>
    <div class="row2">
      <label>Cal date<input id="gCal" type="date" value="${esc(g.calDate)}"></label>
      <label>DOFU <span class="muted small">(optional)</span><input id="gDofu" type="date" value="${esc(g.dofu)}"></label>
    </div>
    <label>Cal due<input id="gDue" type="date" value="${esc(g.due)}"></label>
    <div id="gStatus"></div>
    <div class="btnrow">
      ${idx != null ? `<button class="btn danger-outline" id="gDel">Remove</button>` : ''}
      <button class="btn" data-act="closeModal">Cancel</button>
      <button class="btn primary" id="gSave">Confirm</button>
    </div>`);
  const upd = () => {
    const gs = gaugeStatus({ due: m.querySelector('#gDue').value }, S.dueSoonDays);
    m.querySelector('#gStatus').innerHTML = `<span class="chip ${gs.cls}">${esc(gs.label)}</span>`;
  };
  m.querySelector('#gDue').oninput = upd; upd();
  m.querySelector('#gSerial').oninput = e => {
    const t = S.gaugeTypes[e.target.value.trim().toUpperCase()];
    if (t && !m.querySelector('#gType').value) m.querySelector('#gType').value = t;
  };
  m.querySelector('#gSave').onclick = () => {
    const ng = {
      ...g,
      type: m.querySelector('#gType').value.trim(),
      serial: m.querySelector('#gSerial').value.trim().toUpperCase(),
      calDate: m.querySelector('#gCal').value,
      dofu: m.querySelector('#gDofu').value,
      due: m.querySelector('#gDue').value,
    };
    if (!ng.serial) { toast('Serial number is needed'); return; }
    S.gaugeTypes[ng.serial] = ng.type || S.gaugeTypes[ng.serial] || '';
    if (idx != null) s.gauges[idx] = ng; else s.gauges.push(ng);
    saveSettings(); save(); closeModal(); rerender();
  };
  const del = m.querySelector('#gDel');
  if (del) del.onclick = () => { s.gauges.splice(idx, 1); save(); closeModal(); rerender(); };
  return m;
}

async function scanGauge(sid, file) {
  const dataUrl = await fileToDataUrl(file, 2400, 0.9); // full detail for reading; only a small copy is kept
  const pid = uid();
  A.photos[pid] = await shrinkDataUrl(dataUrl, 700, 0.7);
  const m = showGaugeEditor(sid, null, { photo: pid });
  const status = m.querySelector('#ocrStatus');
  status.innerHTML = `<div class="hint">Reading sticker… <span id="ocrPct">0</span>%<span id="ocrTry"></span></div>`;
  try {
    const r = await readSticker(dataUrl, (p, msg) => {
      const el = m.querySelector('#ocrPct'); if (el) el.textContent = p;
      const tr = m.querySelector('#ocrTry'); if (tr) tr.textContent = msg ? ` (${msg})` : '';
    });
    if (!document.body.contains(m)) return;
    const set = (id, v) => { const el = m.querySelector(id); if (v && el && !el.value) el.value = v; };
    const known = Object.keys(S.gaugeTypes);
    const snap = matchKnownSerial(r.serial, known);
    set('#gSerial', snap.serial); set('#gCal', r.calDate); set('#gDofu', r.dofu); set('#gDue', r.due);
    // Type: the one saved for this serial, else what the sticker says, snapped to the closest known type
    set('#gType', S.gaugeTypes[snap.serial] || snapType(r.type, Object.values(S.gaugeTypes)));
    m.querySelector('#gDue').oninput();
    const found = [r.serial, r.calDate, r.due].filter(Boolean).length;
    const snapMsg = snap.matched ? `<div class="hint">Serial read as ${esc(snap.read)}; matched to known gauge <b>${esc(snap.serial)}</b>.</div>` : '';
    status.innerHTML = snapMsg + (found === 3
      ? `<div class="hint good">Read from photo. Check each value against the sticker (watch 1/I, 0/O, 6/8), then confirm.</div>`
      : `<div class="flag">Could only read ${found} of 3 key values. Fill in the rest, or retake the photo closer and straight on, with the sticker filling most of the frame.</div>`);
  } catch (e) {
    status.innerHTML = `<div class="flag">Could not read the sticker (${esc(e.message)}). Enter the values by hand.</div>`;
  }
}

function shrinkDataUrl(dataUrl, maxSide, q) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      const sc = Math.min(1, maxSide / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', q));
    };
    img.src = dataUrl;
  });
}

// ---------- Validation ----------
function stationProblems(station) {
  const s = st(station.id);
  const p = [];
  if (s.skipped) return p;
  for (const i of station.items) {
    if (!isQ(i)) continue;
    const a = s.q[i.id];
    if (isBad(i, a) && !a.c?.trim()) p.push(`Comment needed: "${questionText(i)}"`);
  }
  for (const i of visibleItems(station)) if (isQ(i) && !s.q[i.id]?.v) p.push(`Not answered: "${questionText(i)}"`);
  if (station.docs && DOC_KEYS.some(([k]) => !s.docs[k])) p.push('Document access not checked');
  if (station.docs && DOC_KEYS.some(([k]) => s.docs[k] === 'fail') && !s.docsNote.trim()) p.push('Document access: explain what failed');
  return p;
}

// ---------- Events ----------
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'INPUT') return;
  const act = el.dataset.act, sid = el.dataset.sid;
  const s = sid ? st(sid) : null;
  switch (act) {
    case 'home': view = { name: 'home' }; render(); break;
    case 'settings': view = { name: 'settings' }; render(); break;
    case 'open': view = { name: 'station', sid }; render(); break;
    case 'closeModal': closeModal(); break;
    case 'shift': A.shift = el.dataset.v; save(); rerender(); break;
    case 'theme': S.theme = el.dataset.v; saveSettings(); applyTheme(); rerender(); break;
    case 'answer': {
      const a = (s.q[el.dataset.id] ||= {});
      a.v = a.v === el.dataset.v ? undefined : el.dataset.v;
      a.auto = false; // picked by hand: readings no longer change it
      if (a.cAuto) { a.c = a.v === 'fail' ? a.c : ''; a.cAuto = a.v === 'fail'; }
      if (!a.v) autoAnswer(STATIONS.find(x => x.id === sid)); // cleared: let readings decide again
      save(); rerender(); break;
    }
    case 'doc': {
      const k = el.dataset.k;
      s.docs[k] = s.docs[k] === 'ok' ? 'fail' : s.docs[k] === 'fail' ? undefined : 'ok';
      save(); rerender(); break;
    }
    case 'docsAll': DOC_KEYS.forEach(([k]) => (s.docs[k] = 'ok')); save(); rerender(); break;
    case 'skip': s.skipped = !s.skipped; s.done = s.skipped ? new Date().toISOString() : null; save(); rerender(); break;
    case 'done': {
      const probs = stationProblems(STATIONS.find(x => x.id === sid));
      if (probs.length) {
        modal(`<h2>Before finishing this station</h2><ul class="probs">${probs.map(p => `<li>${esc(p)}</li>`).join('')}</ul>
          <div class="btnrow"><button class="btn" data-act="closeModal">Go back</button>${probs.every(p => p.startsWith('Not answered') || p.startsWith('Document access not')) ? `<button class="btn primary" data-act="forceDone" data-sid="${sid}">Finish anyway</button>` : ''}</div>`);
        break;
      }
      finishStation(sid); break;
    }
    case 'forceDone': closeModal(); finishStation(sid); break;
    case 'reopen': s.done = null; save(); rerender(); break;
    case 'gManual': showGaugeEditor(sid, null); break;
    case 'gEdit': showGaugeEditor(sid, +el.dataset.i); break;
    case 'gLast': s.gauges = JSON.parse(JSON.stringify(S.lastGauges[sid] || [])).map(g => ({ ...g, photo: null })); save(); rerender(); toast('Check that these are still the gauges in use'); break;
    case 'delPhoto': {
      if (!(await askConfirm('Remove this photo?', '', 'Remove', true))) break;
      const a = s.q[el.dataset.id];
      a.photos = a.photos.filter(p => p !== el.dataset.pid);
      delete A.photos[el.dataset.pid];
      save(); rerender(); break;
    }
    case 'delSPhoto': {
      if (!(await askConfirm('Remove this photo?', '', 'Remove', true))) break;
      const [p] = s.photos.splice(+el.dataset.i, 1);
      if (p) delete A.photos[p.id];
      save(); rerender(); break;
    }
    case 'woReview': showWoReview(A.wo, false); break;
    case 'woManual': showWoManual(); break;
    case 'addAuditor': {
      const inp = document.getElementById('newAuditor');
      const n = inp.value.trim();
      if (n && !S.auditors.includes(n)) { S.auditors.push(n); saveSettings(); }
      rerender(); break;
    }
    case 'delAuditor': S.auditors.splice(+el.dataset.i, 1); saveSettings(); rerender(); break;
    case 'resetRules': S.rules = JSON.parse(JSON.stringify(DEFAULT_RULES)); saveSettings(); rerender(); break;
    case 'export': await doExport(); break;
    case 'newAudit': await newAuditFlow(); break;
  }
});

function finishStation(sid) {
  const s = st(sid);
  s.done = new Date().toISOString();
  s.woNo = A.wo?.number || '';
  if (s.gauges.length) { S.lastGauges[sid] = s.gauges.map(({ photo, ...g }) => g); saveSettings(); }
  save();
  const idx = STATIONS.findIndex(x => x.id === sid);
  // Go straight to the next station that isn't finished; home when all are done
  const next = STATIONS.slice(idx + 1).concat(STATIONS.slice(0, idx)).find(x => !st(x.id).done && !st(x.id).skipped);
  toast(`${STATIONS[idx].name} done at ${fmtTime(s.done)}${next ? ` · now ${next.name}` : ' · all stations done'}`);
  view = next ? { name: 'station', sid: next.id } : { name: 'home' };
  render();
}

document.addEventListener('input', e => {
  const el = e.target;
  const sid = el.dataset.sid;
  if (el.dataset.bind) { A[el.dataset.bind] = el.value; if (el.dataset.bind === 'auditor') { S.lastAuditor = el.value; saveSettings(); } save(); return; }
  if (el.dataset.bindS) { S[el.dataset.bindS] = +el.value || 0; saveSettings(); return; }
  if (el.dataset.rule) { S.rules[el.dataset.rule][el.dataset.t] = el.value; saveSettings(); return; }
  const f = el.dataset.field;
  if (!f) return;
  const s = st(sid);
  if (f === 't') s.t[el.dataset.id] = el.value;
  else if (f === 'm') {
    s.m[el.dataset.id] = el.value;
    const item = STATIONS.find(x => x.id === sid).items.find(i => i.id === el.dataset.id);
    const ms = measStatus(item, el.value);
    const chip = document.getElementById(`ms-${sid}-${el.dataset.id}`);
    if (chip) { chip.className = 'chip ' + (ms?.cls || 'hidden'); chip.textContent = ms?.label || ''; }
    // Pi tape questions answer themselves; redraw just those questions so typing isn't interrupted
    const station = STATIONS.find(x => x.id === sid);
    for (const q of autoAnswer(station)) {
      const node = document.getElementById(`q-${sid}-${q.id}`);
      if (node) node.outerHTML = renderItem(station, q, s);
    }
  }
  else if (f === 'qc') {
    const a = (s.q[el.dataset.id] ||= {});
    a.c = el.value; a.cAuto = false;
    const item = STATIONS.find(x => x.id === sid).items.find(i => i.id === el.dataset.id);
    el.classList.toggle('need', !el.value.trim() && isBad(item, a));
  }
  else if (f === 'qn') (s.q[el.dataset.id] ||= {}).n = el.value;
  else if (f === 'docsNote') { s.docsNote = el.value; el.classList.toggle('need', !el.value.trim()); }
  else if (f === 'notes') s.notes = el.value;
  else if (f === 'sPhotoCap') s.photos[+el.dataset.i].cap = el.value;
  save();
});

document.addEventListener('change', async e => {
  const el = e.target;
  const act = el.dataset.act;
  if (act === 'bypass') { st(el.dataset.sid).bypass = el.checked; save(); rerender(); return; }
  if (!el.files || !el.files[0]) return;
  if (act === 'sPhoto') {
    const files = [...el.files];
    el.value = '';
    const s = st(el.dataset.sid);
    for (const f of files) {
      const id = uid();
      A.photos[id] = await fileToDataUrl(f, 1200, 0.7);
      s.photos.push({ id, cap: '' });
    }
    save(); rerender();
    toast(files.length > 1 ? `${files.length} photos added` : 'Photo added');
    return;
  }
  const file = el.files[0];
  el.value = '';
  if (act === 'woFile') {
    const m = modal('<h2>Reading work order…</h2><div class="spinner"></div>');
    try {
      const wo = await readWorkOrderFile(file);
      closeModal();
      showWoReview(wo, true);
    } catch (err) {
      m.querySelector('.sheet').innerHTML = `<h2>Could not read this PDF</h2><p>${esc(err.message)}</p><div class="btnrow"><button class="btn" data-act="closeModal">OK</button></div>`;
    }
  } else if (act === 'gScan') {
    scanGauge(el.dataset.sid, file);
  } else if (act === 'qPhoto') {
    const pid = uid();
    A.photos[pid] = await fileToDataUrl(file, 1200, 0.7);
    const a = (st(el.dataset.sid).q[el.dataset.id] ||= {});
    (a.photos ||= []).push(pid);
    save(); rerender();
  }
});

// Creates the PDF + Excel and offers to share them (SharePoint/OneDrive) or save them on the phone.
// With thenNew, the dialog also has a "Start new audit" button for after saving.
async function doExport({ thenNew = false } = {}) {
  const missing = [];
  if (!A.shift) missing.push('shift');
  if (!A.auditor) missing.push('auditor');
  if (missing.length) { toast('Set the ' + missing.join(' and ') + ' first'); return; }
  const open = STATIONS.filter(s => !st(s.id).done && !st(s.id).skipped);
  if (open.length && !(await askConfirm(`${open.length} station(s) not marked done`, `${open.map(s => esc(s.name)).join(', ')}<br><br>Create the report anyway?`, 'Create anyway'))) return;
  const m = modal('<h2>Creating PDF and Excel…</h2><div class="spinner"></div>');
  let files;
  try {
    files = await buildExports(A, S);
  } catch (err) {
    m.querySelector('.sheet').innerHTML = `<h2>Could not create the files</h2><p>${esc(err.message)}</p><div class="btnrow"><button class="btn" data-act="closeModal">OK</button></div>`;
    return;
  }
  const canShare = !!(navigator.canShare && navigator.canShare({ files }));
  // Build the zip now, not on tap: iPhones only open the share menu straight after a tap
  let zip = null;
  try { zip = await makeZip(files, files[0].name.replace(/\.pdf$/i, '') + '.zip'); } catch (e) { zip = null; }
  const download = f => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const markSaved = () => {
    A.savedAt = new Date().toISOString(); save(false);
    const nb = m.querySelector('#newBtn');
    if (nb) { nb.textContent = '✓ Saved · Start new audit'; nb.className = 'btn primary'; }
  };
  m.querySelector('.sheet').innerHTML = `
    <h2>${thenNew ? 'Save this audit first' : 'Report ready'}</h2>
    <p class="small">${files.map(f => `📄 ${esc(f.name)}`).join('<br>')}</p>
    <p class="muted small"><b>Save as folder</b> puts both files in one zip${canShare ? ' (pick <b>Save to Files</b>)' : ''}. Tap the zip in the Files app and it opens into a folder with the PDF and Excel inside.</p>
    <div class="btnrow">
      <button class="btn primary" id="zipBtn">🗂 Save as folder (.zip)</button>
    </div>
    <p class="muted small" style="margin-top:12px">Or save the two files separately:</p>
    <div class="btnrow">
      ${canShare ? `<button class="btn" id="shareBtn">📁 Save / Share</button>` : ''}
      <button class="btn" id="dlBtn">⬇ Download</button>
    </div>
    <div class="btnrow">
      ${thenNew ? `<button class="btn danger-outline" id="newBtn">Start new audit</button>` : ''}
      <button class="btn" data-act="closeModal">${thenNew ? 'Cancel' : 'Close'}</button>
    </div>`;
  m.querySelector('#zipBtn').onclick = async () => {
    const z = zip;
    if (!z) { toast('Could not create the zip; save the two files instead'); return; }
    if (navigator.canShare && navigator.canShare({ files: [z] })) {
      try { await navigator.share({ files: [z] }); markSaved(); toast('Saved'); }
      catch (e) { if (e.name !== 'AbortError') { download(z); markSaved(); toast('Downloaded to your phone'); } }
    } else { download(z); markSaved(); toast('Downloaded to your phone'); }
  };
  const sb = m.querySelector('#shareBtn');
  if (sb) sb.onclick = async () => {
    try { await navigator.share({ files }) /* no title/text: iPhone saves those as an extra .txt */; markSaved(); toast('Saved'); }
    catch (e) { if (e.name !== 'AbortError') toast('Could not open the share menu; try Download'); }
  };
  m.querySelector('#dlBtn').onclick = () => {
    files.forEach(download);
    markSaved();
    toast('Downloaded to your phone');
  };
  const nb = m.querySelector('#newBtn');
  if (nb) nb.onclick = async () => {
    if (!isSaved() && !(await askConfirm('Start without saving?', 'This audit has not been saved yet and will be cleared from this phone.', 'Start without saving', true))) return;
    await startNewAudit();
  };
}

function auditIsEmpty() {
  return !A.wo && STATIONS.every(s => {
    const x = A.stations[s.id];
    return !x || (!x.done && !x.skipped && !Object.keys(x.q || {}).length && !Object.keys(x.m || {}).length && !(x.gauges || []).length && !(x.photos || []).length && !x.notes);
  });
}

async function startNewAudit() {
  closeModal();
  A = newAudit();
  await DB.put('kv', 'audit', A);
  view = { name: 'home' }; render();
  toast('New audit started');
}

const isSaved = () => !!A.savedAt && (!A.changedAt || A.savedAt >= A.changedAt);

async function newAuditFlow() {
  if (auditIsEmpty()) return startNewAudit();
  const saved = isSaved()
    ? `This audit was saved at ${fmtTime(A.savedAt)}.`
    : A.savedAt
      ? `<b>This audit changed after it was saved at ${fmtTime(A.savedAt)}.</b>`
      : '<b>This audit has not been saved to your phone yet.</b>';
  const m = modal(`<h2>Start a new audit?</h2>
    <p>${saved} Starting a new audit clears it from this app.</p>
    <div class="btnrow"><button class="btn primary" id="naSave">💾 Save to phone first</button></div>
    <div class="btnrow"><button class="btn danger-outline" id="naNew">${isSaved() ? 'Start new audit' : 'Start new without saving'}</button><button class="btn" data-act="closeModal">Cancel</button></div>`);
  m.querySelector('#naSave').onclick = () => { closeModal(); doExport({ thenNew: true }); };
  m.querySelector('#naNew').onclick = async () => {
    if (!isSaved() && !(await askConfirm('Start without saving?', 'This audit has not been saved yet and will be cleared from this phone.', 'Start without saving', true))) return;
    await startNewAudit();
  };
}

// ---------- Start ----------
(async () => {
  try { A = await DB.get('kv', 'audit'); } catch (e) {}
  if (!A) A = newAudit();
  render();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
