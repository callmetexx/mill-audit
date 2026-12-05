// Builds the PDF report and Excel file on the phone.

const JSPDF_URL = 'https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js';
const AUTOTABLE_URL = 'https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/dist/jspdf.plugin.autotable.min.js';
const XLSX_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';


function baseName(A) {
  const who = (A.auditor || 'Auditor').replace(/[^A-Za-z0-9]+/g, '');
  const wo = A.wo?.number ? `_WO${A.wo.number}` : '';
  return `${A.date}_${A.shift || 'Shift'}_MillAudit${wo}_${who}`;
}

// Flatten the audit into rows (shared by PDF and Excel)
function collectRows(A, S) {
  const rows = []; // {station, kind, item, result, value, min, max, status, comment, time, wo}
  const failures = [];
  for (const station of STATIONS) {
    const s = A.stations[station.id] || { q: {}, m: {}, t: {}, docs: {}, gauges: [], photos: [] };
    const base = { station: station.name, time: s.done ? fmtTime(s.done) : '', wo: s.woNo || A.wo?.number || '' };
    if (s.skipped) { rows.push({ ...base, kind: 'Station', item: 'Line not running', result: 'Skipped' }); continue; }
    if (station.docs) {
      const docVals = DOC_KEYS.map(([k, l]) => `${l}: ${s.docs[k] === 'ok' ? 'OK' : s.docs[k] === 'fail' ? 'FAIL' : '—'}`).join(', ');
      const anyFail = DOC_KEYS.some(([k]) => s.docs[k] === 'fail');
      rows.push({ ...base, kind: 'Question', item: `Document access (${station.docs})`, result: anyFail ? 'FAIL' : DOC_KEYS.every(([k]) => s.docs[k] === 'ok') ? 'Pass' : '', value: docVals, comment: s.docsNote || '' });
      if (anyFail) failures.push({ station: station.name, item: 'Document access', detail: `${docVals}. ${s.docsNote || ''}` });
    }
    if (station.hydroBypass && s.bypass) rows.push({ ...base, kind: 'Station', item: 'Hydro', result: 'Bypassed in mill' });
    for (const item of station.items) {
      if (item.type === 'group') continue;
      if (item.hydro && s.bypass) continue;
      const ap = applies(item);
      if (isQ(item)) {
        const a = s.q[item.id];
        if (!ap.show && !a?.v) { rows.push({ ...base, kind: 'Question', item: questionText(item), result: 'N/A (auto)', comment: ap.reason }); continue; }
        const bad = isBad(item, a);
        let result = a?.v ? answerText(item, a.v) : 'Not answered';
        if (bad) result = result.toUpperCase();
        if (a?.auto) result += ' (auto)';
        rows.push({ ...base, kind: 'Question', item: questionText(item), result, value: a?.n || '', comment: a?.c || '', photos: a?.photos || [] });
        if (bad) failures.push({ station: station.name, item: `${questionText(item)}${item.type === 'yn' ? ' — ' + result : ''}`, detail: a.c || '', photos: a.photos || [] });
      } else if (item.type === 'm') {
        const v = s.m[item.id];
        if (!ap.show && !v) continue;
        const l = limitFor(item);
        const ms = measStatus(item, v);
        const label = item.label + (item.unit ? ` (${item.unit})` : '');
        rows.push({ ...base, kind: 'Measurement', item: label, value: v || '', min: l?.min ?? '', max: l?.max ?? '', result: ms ? (ms.cls === 'bad' ? 'OUT OF SPEC' : ms.cls === 'good' ? 'In spec' : ms.label) : '' });
        if (ms?.cls === 'bad') failures.push({ station: station.name, item: label, detail: `${v} — ${ms.label}` });
      } else if (item.type === 't') {
        if (s.t[item.id]) rows.push({ ...base, kind: 'Info', item: item.label, value: s.t[item.id] });
      }
    }
    for (const g of s.gauges) {
      const gs = gaugeStatus(g, S.dueSoonDays);
      if (gs.key === 'overdue') failures.push({ station: station.name, item: `Gauge ${g.type || ''} S/N ${g.serial}`, detail: `Calibration overdue (due ${fmtDate(g.due)})` });
    }
    if (s.notes) rows.push({ ...base, kind: 'Notes', item: 'Station notes', comment: s.notes });
    if (s.photos?.length) rows.push({ ...base, kind: 'Photos', item: 'Station photos (see Photos page in PDF)', value: s.photos.length, comment: s.photos.map((p, i) => `${i + 1}: ${p.cap || 'no caption'}`).join('; ') });
  }
  return { rows, failures };
}

function gaugeRows(A, S) {
  const out = [];
  for (const station of STATIONS) {
    const s = A.stations[station.id];
    if (!s) continue;
    for (const g of s.gauges) out.push({ station: station.name, ...g, status: gaugeStatus(g, S.dueSoonDays).label });
  }
  return out;
}

async function buildPdf(A, S) {
  await loadScript(JSPDF_URL);
  await loadScript(AUTOTABLE_URL);
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const W = doc.internal.pageSize.getWidth();
  const M = 36;
  const { rows, failures } = collectRows(A, S);
  const gauges = gaugeRows(A, S);
  const red = [176, 32, 32], green = [30, 120, 60], amber = [170, 110, 0];

  // Header
  doc.setFont('helvetica', 'bold'); doc.setFontSize(18);
  doc.text('Mill Audit Report', M, 50);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text(`Created ${new Date().toLocaleString()}`, W - M, 50, { align: 'right' });

  const wo = A.wo || {};
  doc.autoTable({
    startY: 64, theme: 'grid', styles: { fontSize: 9, cellPadding: 4 }, margin: { left: M, right: M },
    body: [
      ['Date', fmtDate(A.date), 'Shift', A.shift || '', 'Auditor', A.auditor || ''],
      ['Work order', wo.number || '—', 'Size / wall', `${wo.size || ''} / ${wo.wall || ''}`, 'Grade', wo.grade || ''],
      ['Spec', wo.spec || '', 'Material type', MAT_TYPES[A.matType] || '', 'Ends', wo.beveled ? 'Beveled' : 'Plain end'],
    ],
    columnStyles: { 0: { fontStyle: 'bold', fillColor: [240, 240, 240] }, 2: { fontStyle: 'bold', fillColor: [240, 240, 240] }, 4: { fontStyle: 'bold', fillColor: [240, 240, 240] } },
  });
  if (A.wos.length > 1) {
    doc.setFontSize(9);
    doc.text(`Work orders this shift: ${A.wos.map(w => w.number).join(', ')}`, M, doc.lastAutoTable.finalY + 12);
  }

  // Station summary
  doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
  doc.text('Summary', M, doc.lastAutoTable.finalY + 30);
  doc.autoTable({
    startY: doc.lastAutoTable.finalY + 36, margin: { left: M, right: M }, styles: { fontSize: 9, cellPadding: 4 },
    headStyles: { fillColor: [40, 50, 60] },
    head: [['#', 'Station', 'Time', 'WO', 'Result']],
    body: STATIONS.map((station, i) => {
      const s = A.stations[station.id] || {};
      const sum = stationSummary(station);
      const result = s.skipped ? 'Line not running' : !s.done ? 'Not completed' : sum.fails ? `${sum.fails} issue(s)` : 'No issues';
      return [i + 1, station.name, s.done && !s.skipped ? fmtTime(s.done) : '', s.woNo || '', result];
    }),
    didParseCell: d => {
      if (d.section === 'body' && d.column.index === 4) {
        const t = d.cell.raw;
        d.cell.styles.textColor = /^No issues/.test(t) ? green : /issue/.test(t) ? red : /Not completed/.test(t) ? amber : [90, 90, 90];
        d.cell.styles.fontStyle = 'bold';
      }
    },
  });

  // Failures
  doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
  doc.text(`Findings (${failures.length})`, M, doc.lastAutoTable.finalY + 26);
  // Photos of a finding sit in its own row, in the Photo column
  const PHOTO_COL_W = 160, PHOTO_ROW_H = 120, GAP = 4;
  const findingPhotos = [];
  for (const f of failures) {
    const list = [];
    for (const pid of f.photos || []) if (A.photos[pid]) list.push({ src: A.photos[pid], ...(await imgDims(A.photos[pid])) });
    findingPhotos.push(list);
  }
  const anyFindingPhotos = findingPhotos.some(l => l.length);
  doc.autoTable({
    startY: doc.lastAutoTable.finalY + 32, margin: { left: M, right: M }, styles: { fontSize: 9, cellPadding: 4, valign: 'top' },
    headStyles: { fillColor: red },
    head: [anyFindingPhotos ? ['Station', 'Item', 'Details', 'Photo'] : ['Station', 'Item', 'Details']],
    body: failures.length
      ? failures.map(f => (anyFindingPhotos ? [f.station, f.item, f.detail, ''] : [f.station, f.item, f.detail]))
      : [['—', 'No failures, out-of-spec readings or overdue gauges', '']],
    columnStyles: anyFindingPhotos
      ? { 0: { cellWidth: 70 }, 1: { cellWidth: 140 }, 3: { cellWidth: PHOTO_COL_W } }
      : { 0: { cellWidth: 90 }, 1: { cellWidth: 200 } },
    didParseCell: d => {
      if (d.section === 'body' && anyFindingPhotos && findingPhotos[d.row.index]?.length) d.cell.styles.minCellHeight = PHOTO_ROW_H + 8;
    },
    didDrawCell: d => {
      if (d.section !== 'body' || d.column.index !== 3) return;
      const list = findingPhotos[d.row.index] || [];
      if (!list.length) return;
      // Fit the photos side by side inside the cell, keeping their shape
      const boxW = (d.cell.width - 8 - GAP * (list.length - 1)) / list.length;
      const boxH = Math.min(PHOTO_ROW_H, d.cell.height - 8);
      let x = d.cell.x + 4;
      for (const p of list) {
        const sc = Math.min(boxW / p.w, boxH / p.h);
        doc.addImage(p.src, 'JPEG', x, d.cell.y + 4, p.w * sc, p.h * sc);
        x += boxW + GAP;
      }
    },
  });

  if (wo.special?.length) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
    // A paragraph can be long: wrap it and continue on a new page if it runs off the bottom
    const lines = doc.splitTextToSize(`WO special instructions: ${wo.special.join(' | ')}`, W - 2 * M);
    const pageH = doc.internal.pageSize.getHeight();
    let ty = doc.lastAutoTable.finalY + 16;
    for (const ln of lines) {
      if (ty > pageH - 40) { doc.addPage(); doc.setFont('helvetica', 'normal'); doc.setFontSize(9); ty = 50; }
      doc.text(ln, M, ty);
      ty += 11;
    }
  }

  // Details per station
  doc.addPage();
  doc.setFont('helvetica', 'bold'); doc.setFontSize(14);
  doc.text('Station details', M, 50);
  let y = 60;
  for (const station of STATIONS) {
    const srows = rows.filter(r => r.station === station.name && !(r.kind === 'Measurement' && !r.value));
    if (!srows.length) continue;
    doc.autoTable({
      startY: y + 10, margin: { left: M, right: M }, styles: { fontSize: 8, cellPadding: 3, overflow: 'linebreak' },
      headStyles: { fillColor: [40, 50, 60] },
      head: [[{ content: `${station.name}${A.stations[station.id]?.done ? ' — done ' + fmtTime(A.stations[station.id].done) : ''}`, colSpan: 5 }], ['Item', 'Result', 'Value', 'Limits', 'Comment']],
      body: srows.map(r => [r.item, r.result || '', r.value || '', [r.min !== '' && r.min != null ? 'min ' + r.min : '', r.max !== '' && r.max != null ? 'max ' + r.max : ''].filter(Boolean).join(' / '), r.comment || '']),
      columnStyles: { 0: { cellWidth: 190 }, 1: { cellWidth: 60 }, 2: { cellWidth: 70 }, 3: { cellWidth: 80 } },
      didParseCell: d => {
        if (d.section === 'body' && d.column.index === 1) {
          if (/FAIL|OUT OF SPEC|^YES/.test(d.cell.raw)) { d.cell.styles.textColor = red; d.cell.styles.fontStyle = 'bold'; }
          else if (/^(Pass|In spec|No)\b/.test(d.cell.raw)) d.cell.styles.textColor = green;
          else if (/Not answered/.test(d.cell.raw)) d.cell.styles.textColor = amber;
        }
      },
    });
    y = doc.lastAutoTable.finalY;
  }

  // Gauges
  if (gauges.length) {
    doc.addPage();
    doc.setFont('helvetica', 'bold'); doc.setFontSize(14);
    doc.text('Gauges', M, 50);
    doc.autoTable({
      startY: 60, margin: { left: M, right: M }, styles: { fontSize: 8, cellPadding: 3 },
      headStyles: { fillColor: [40, 50, 60] },
      head: [['Station', 'Type', 'Serial', 'Cal date', 'DOFU', 'Cal due', 'Status']],
      body: gauges.map(g => [g.station, g.type || '', g.serial, fmtDate(g.calDate), fmtDate(g.dofu), fmtDate(g.due), g.status]),
      didParseCell: d => {
        if (d.section === 'body' && d.column.index === 6) {
          const t = d.cell.raw;
          d.cell.styles.textColor = /OVERDUE/.test(t) ? red : /soon|No due/.test(t) ? amber : green;
          d.cell.styles.fontStyle = 'bold';
        }
      },
    });
  }

  // Photos
  // Finding photos are already in the Findings table; this page has station notes photos and gauge stickers
  const photoList = [];
  for (const station of STATIONS) for (const p of A.stations[station.id]?.photos || []) if (A.photos[p.id]) photoList.push({ src: A.photos[p.id], cap: `${station.name}: ${p.cap || 'station photo'}` });
  for (const station of STATIONS) for (const g of A.stations[station.id]?.gauges || []) if (g.photo && A.photos[g.photo]) photoList.push({ src: A.photos[g.photo], cap: `${station.name}: gauge S/N ${g.serial}` });
  if (photoList.length) {
    doc.addPage();
    doc.setFont('helvetica', 'bold'); doc.setFontSize(14);
    doc.text('Photos', M, 50);
    const cw = (W - 2 * M - 20) / 2, ch = 200;
    let px = M, py = 64;
    for (const p of photoList) {
      const dims = await imgDims(p.src);
      const sc = Math.min(cw / dims.w, (ch - 16) / dims.h);
      if (py + ch > doc.internal.pageSize.getHeight() - M) { doc.addPage(); py = 50; px = M; }
      doc.addImage(p.src, 'JPEG', px, py, dims.w * sc, dims.h * sc);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
      doc.text(p.cap, px, py + dims.h * sc + 10, { maxWidth: cw });
      if (px === M) px = M + cw + 20; else { px = M; py += ch + 10; }
    }
  }

  // Footer
  const n = doc.internal.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(120);
    doc.text(`${baseName(A)}   ·   Page ${i} of ${n}`, W / 2, doc.internal.pageSize.getHeight() - 18, { align: 'center' });
    doc.setTextColor(0);
  }
  return doc.output('blob');
}

function imgDims(src) {
  return new Promise(r => { const i = new Image(); i.onload = () => r({ w: i.width, h: i.height }); i.src = src; });
}

async function buildXlsx(A, S) {
  await loadScript(XLSX_URL);
  const { rows } = collectRows(A, S);
  const wo = A.wo || {};
  const wb = XLSX.utils.book_new();
  const info = [
    ['Date', A.date], ['Shift', A.shift], ['Auditor', A.auditor],
    ['Work order', wo.number || ''], ['Work orders this shift', A.wos.map(w => w.number).join(', ')],
    ['Spec', wo.spec || ''], ['Size', wo.size || ''], ['Wall', wo.wall || ''], ['Grade', wo.grade || ''],
    ['Material type', MAT_TYPES[A.matType] || ''], ['Ends', wo.beveled ? 'Beveled' : 'Plain end'],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(info), 'Audit');
  const head = ['Date', 'Shift', 'Auditor', 'WO', 'Station', 'Time', 'Type', 'Item', 'Result', 'Value', 'Min', 'Max', 'Comment'];
  const data = rows.map(r => [A.date, A.shift, A.auditor, r.wo, r.station, r.time, r.kind, r.item, r.result || '', numOr(r.value), r.min ?? '', r.max ?? '', r.comment || '']);
  const ws = XLSX.utils.aoa_to_sheet([head, ...data]);
  ws['!cols'] = [10, 7, 14, 12, 16, 8, 12, 60, 12, 12, 8, 8, 40].map(w => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws, 'Results');
  const g = gaugeRows(A, S);
  const gws = XLSX.utils.aoa_to_sheet([['Date', 'Shift', 'Station', 'Type', 'Serial', 'Cal date', 'DOFU', 'Cal due', 'Status'], ...g.map(x => [A.date, A.shift, x.station, x.type || '', x.serial, x.calDate, x.dofu, x.due, x.status])]);
  gws['!cols'] = [10, 7, 16, 14, 16, 11, 11, 11, 16].map(w => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, gws, 'Gauges');
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  return new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
const numOr = v => (v !== '' && v != null && !isNaN(+v) ? +v : v || '');

async function buildExports(A, S) {
  const name = baseName(A);
  const [pdf, xlsx] = await Promise.all([buildPdf(A, S), buildXlsx(A, S)]);
  return [
    new File([pdf], name + '.pdf', { type: 'application/pdf' }),
    new File([xlsx], name + '.xlsx', { type: xlsx.type }),
  ];
}

// Packs files into one .zip (stored, no compression: PDF and XLSX are already compressed).
// Opening it in the phone's Files app unpacks it into a folder named after the zip.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
async function makeZip(files, zipName) {
  const enc = new TextEncoder();
  const d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const data = new Uint8Array(await f.arrayBuffer());
    const name = enc.encode(f.name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true); local.setUint16(10, dosTime, true); local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
    parts.push(local, name, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true); cen.setUint16(12, dosTime, true); cen.setUint16(14, dosDate, true);
    cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
    cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
    central.push(cen, name);
    offset += 30 + name.length + data.length;
  }
  const cenSize = central.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cenSize, true); end.setUint32(16, offset, true);
  return new File([...parts, ...central, end], zipName, { type: 'application/zip' });
}
