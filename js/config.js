// Mill Audit configuration: material types, conditional rules, stations and questions.
// Pass/Fail questions are worded so that PASS always means "good".
// Yes/No questions ('yn') use `bad` to say which answer is a finding (e.g. defects reported = yes).
// `autoFrom` = the question answers itself from those measurements (all in spec = Pass, any out = Fail).

const MAT_TYPES = {
  linepipe: 'Line pipe (5L)',
  astm: 'ASTM',
  fin5ct: 'Finished 5CT (J55)',
  upg: '5CT UPG (plain end)',
};

// Values per material type: 'yes' = applies, 'no' = N/A, 'wo' = decided by the work order
const DEFAULT_RULES = {
  paintMarker: { label: 'Seam anneal paint marker', linepipe: 'yes', astm: 'yes', fin5ct: 'yes', upg: 'no' },
  bevel:       { label: 'Bevel angle + landing',      linepipe: 'yes', astm: 'yes', fin5ct: 'wo',  upg: 'no' },
  plainEnd:    { label: 'Plain end (no burrs / lips)', linepipe: 'no', astm: 'no',  fin5ct: 'wo',  upg: 'yes' },
  length:      { label: 'Length verification',         linepipe: 'yes', astm: 'yes', fin5ct: 'no',  upg: 'no' },
  squareness:  { label: 'Out of squareness',           linepipe: 'yes', astm: 'yes', fin5ct: 'no',  upg: 'no' },
  drift:       { label: 'Drifts',                      linepipe: 'no',  astm: 'no',  fin5ct: 'yes', upg: 'no' },
  numbering:   { label: 'Pipe numbering',              linepipe: 'yes', astm: 'yes', fin5ct: 'no',  upg: 'no' },
};

// Item types:
//  q    = Pass / Fail / N/A question
//  m    = measurement (number), lim = key into work order limits
//  t    = short text field
// Optional: rule = key into rules, hint = function(wo) returning a reminder line
const MATERIAL_Q = { type: 'q', id: 'material', text: 'Material being processed matches the work order' };
const MDV_Q = { type: 'q', id: 'mdvlog', text: 'Measurement Devices Verification log is being used' };

const STATIONS = [
  {
    id: 'slitter', name: 'Slitter', docs: 'operator', gauges: true,
    items: [
      { type: 't', id: 'slitOrder', label: 'Slit order number' },
      { type: 'm', id: 'width', label: 'Width', unit: 'in' },
      { type: 'm', id: 'matGauge', label: 'Material gauge (thickness)', unit: 'in' },
      MATERIAL_Q, MDV_Q,
      { type: 'q', id: 'coils', text: 'Coils being processed are free of defects (visually spot check mults already processed)' },
    ],
  },
  {
    id: 'entry', name: 'Entry', docs: 'operator',
    items: [
      MATERIAL_Q,
      { type: 'q', id: 'slitEdge', text: 'Slit edge is free of issues' },
    ],
  },
  {
    id: 'forming', name: 'Forming Mill', docs: 'operator', gauges: true,
    items: [
      { type: 'group', label: 'Process values' },
      { type: 'm', id: 'speedGain', label: 'Speed gain' },
      { type: 'm', id: 'outPower', label: 'Output power' },
      { type: 'm', id: 'acCurrent', label: 'AC current' },
      { type: 'm', id: 'frequency', label: 'Frequency' },
      { type: 'm', id: 'dcVoltage', label: 'DC voltage' },
      { type: 'm', id: 'powerOffset', label: 'Power offset' },
      { type: 'm', id: 'lineSpeedPct', label: 'Line speed', unit: '%' },
      { type: 'm', id: 'lineSpeedFt', label: 'Line speed', unit: 'ft/min' },
      { type: 'm', id: 'annealTemp', label: 'Annealing temperature', unit: '°F' },
      { type: 'group', label: 'Checks' },
      MATERIAL_Q, MDV_Q,
      { type: 'q', id: 'annealMin', text: 'Annealing temperature is above minimum requirement' },
      { type: 'q', id: 'visual', text: 'Pipe leaving the Forming Mill is free of visual defects' },
      { type: 'q', id: 'splatter', text: 'Pipe is free of mill splatter or other imperfections' },
      { type: 'q', id: 'paintMarker', rule: 'paintMarker', text: 'Seam anneal paint marker is working properly and has ink (if not, shut down line to fix)' },
    ],
  },
  {
    id: 'inlineut', name: 'Inline UT',
    items: [
      { type: 'q', id: 'calibrated', text: 'Inline UT has been calibrated in the proper intervals (every 4 hours)' },
      { type: 'yn', id: 'defects', bad: 'yes', text: 'Is the Inline UT reporting any significant defects?' },
    ],
  },
  {
    id: 'sizing', name: 'Sizing / Cut Off', docs: 'operator', gauges: true,
    items: [
      MATERIAL_Q, MDV_Q,
      { type: 'q', id: 'visual', text: 'Pipe leaving Sizing / Cut-Off is free of visual defects' },
      { type: 'q', id: 'lengthMes', text: 'Cut-off operator is verifying actual pipe length against MES (at least once per hour)' },
      { type: 'q', id: 'micPi', text: 'Micrometer and Pi tape readings are within spec', autoFrom: ['pi1', 'pi2', 'pi3', 'piOval'] },
      { type: 'q', id: 'rollMarks', text: 'Pipe is free of roll marks' },
      { type: 'q', id: 'flatSpots', text: 'Pipe is free of flat spots' },
      { type: 'group', label: 'Pi tape readings' },
      { type: 'm', id: 'pi1', label: 'Pi tape 1', unit: 'in', lim: 'od' },
      { type: 'm', id: 'pi2', label: 'Pi tape 2', unit: 'in', lim: 'od' },
      { type: 'm', id: 'pi3', label: 'Pi tape 3', unit: 'in', lim: 'od' },
      { type: 'm', id: 'piOval', label: 'Ovality', unit: 'in', lim: 'ovality' },
    ],
  },
  {
    id: 'flattening', name: 'Flattening', docs: 'operator', gauges: true,
    items: [
      MATERIAL_Q,
      { type: 'q', id: 'crushPlates', text: 'Crush/crop operator is using the right plate measurement', hint: wo => wo?.lim?.crush?.min != null ? `WO crush-crop value: ${wo.lim.crush.min}` : null },
      { type: 'q', id: 'samples', text: 'Operator is taking leading end (first coil), trailing end (middle of coil) and trailing end samples' },
      { type: 'q', id: 'tests', text: 'No issues with failed tests' },
      { type: 'q', id: 'numbering', rule: 'numbering', text: 'Pipe is being numbered correctly', numbering: true },
    ],
  },
  {
    id: 'straightener', name: 'Straightener', docs: 'operator',
    items: [
      MATERIAL_Q,
      { type: 'q', id: 'straight', text: 'Pipe is reasonably straight' },
      { type: 'q', id: 'damage', text: 'Straightener is not leaving any damage or imperfections on the pipe' },
    ],
  },
  {
    id: 'bevel', name: 'Beveling / Stencil', docs: 'operator', gauges: true,
    items: [
      MATERIAL_Q,
      { type: 'q', id: 'stencil', text: 'Stencil is legible and matches the work order', hint: wo => wo?.stencil ? `Expected: ${wo.stencil}` : null },
      { type: 'q', id: 'protractors', rule: 'bevel', text: 'Protractors have been visually verified' },
      { type: 'q', id: 'bevelAngle', rule: 'bevel', text: 'Bevels are within the work order angle', hint: wo => limText(wo?.lim?.bevelAngle, '°') },
      { type: 'q', id: 'rootFace', rule: 'bevel', text: 'Root faces (landing) are the correct size', hint: wo => limText(wo?.lim?.bevelLand, '"') },
      { type: 'q', id: 'plainEnd', rule: 'plainEnd', text: 'Plain ends are free of burrs and lips' },
      { type: 'q', id: 'piSpec', text: 'Pi tape readings are within spec', autoFrom: ['e1', 'e2', 'e4', 'eBody', 'eOval', 'w1', 'w2', 'w4', 'wBody', 'wOval'] },
      { type: 'group', label: 'OD readings: East' },
      { type: 'm', id: 'e1', label: 'East 1"', unit: 'in', lim: 'od' },
      { type: 'm', id: 'e2', label: 'East 2"', unit: 'in', lim: 'od' },
      { type: 'm', id: 'e4', label: 'East 4"', unit: 'in', lim: 'od' },
      { type: 'm', id: 'eBody', label: 'East body', unit: 'in', lim: 'od' },
      { type: 'm', id: 'eOval', label: 'East ovality', unit: 'in', lim: 'ovality' },
      { type: 'group', label: 'OD readings: West' },
      { type: 'm', id: 'w1', label: 'West 1"', unit: 'in', lim: 'od' },
      { type: 'm', id: 'w2', label: 'West 2"', unit: 'in', lim: 'od' },
      { type: 'm', id: 'w4', label: 'West 4"', unit: 'in', lim: 'od' },
      { type: 'm', id: 'wBody', label: 'West body', unit: 'in', lim: 'od' },
      { type: 'm', id: 'wOval', label: 'West ovality', unit: 'in', lim: 'ovality' },
    ],
  },
  {
    id: 'hydro', name: 'Hydrotest', docs: 'operator', gauges: true, hydroBypass: true,
    items: [
      MATERIAL_Q,
      { type: 'm', id: 'manualPsi', label: 'Manual pressure gauge reading', unit: 'psi', lim: 'pressure', hydro: true },
      { type: 'm', id: 'boothPsi', label: 'Hydro booth reading', unit: 'psi', lim: 'pressure', hydro: true },
      { type: 'm', id: 'dwell', label: 'Dwell time', unit: 'sec', lim: 'dwell', hydro: true },
      { type: 'q', id: 'minPressure', text: 'Minimum pressures are being met for the specified dwell time', hydro: true },
    ],
  },
  {
    id: 'wlut', name: 'WLUT / UT Prove Up', gauges: true,
    items: [
      { type: 'group', label: 'WLUT' },
      { type: 'q', id: 'calibrated', text: 'WLUT has been calibrated in the proper intervals (every 4 hours)', hint: wo => wo?.wlut ? `WO WLUT inspection criteria: ${wo.wlut}` : null },
      { type: 'yn', id: 'defects', bad: 'yes', text: 'Is the WLUT reporting any significant defects?' },
      { type: 'group', label: 'UT Prove Up' },
      { type: 'yn', id: 'proveup', bad: 'yes', text: 'Is the UT prove up reporting any significant defects?' },
    ],
  },
  {
    id: 'final', name: 'Final Inspection', docs: 'inspector', gauges: true,
    items: [
      MATERIAL_Q,
      { type: 'q', id: 'piSpec', text: 'Pi tape readings are within specification', autoFrom: ['w1', 'w2', 'w4', 'wBody', 'wOval', 'e1', 'e2', 'e4', 'eBody', 'eOval'] },
      { type: 'q', id: 'stencil', text: 'Stencil matches the work order', hint: wo => wo?.stencil ? `Expected: ${wo.stencil}` : null },
      { type: 'q', id: 'allMeas', text: 'All required measurements are being recorded and taken' },
      { type: 'q', id: 'drifts', rule: 'drift', text: 'All drifts are accounted for' },
      { type: 'group', label: 'OD readings: East' },
      { type: 'm', id: 'e1', label: 'East 1"', unit: 'in', lim: 'od' },
      { type: 'm', id: 'e2', label: 'East 2"', unit: 'in', lim: 'od' },
      { type: 'm', id: 'e4', label: 'East 4"', unit: 'in', lim: 'od' },
      { type: 'm', id: 'eBody', label: 'East body', unit: 'in', lim: 'od' },
      { type: 'm', id: 'eOval', label: 'East ovality', unit: 'in', lim: 'ovality' },
      { type: 'm', id: 'eSaddle', label: 'East saddle', unit: 'in', lim: 'hookedEnds' },
      { type: 'group', label: 'OD readings: West' },
      { type: 'm', id: 'w1', label: 'West 1"', unit: 'in', lim: 'od' },
      { type: 'm', id: 'w2', label: 'West 2"', unit: 'in', lim: 'od' },
      { type: 'm', id: 'w4', label: 'West 4"', unit: 'in', lim: 'od' },
      { type: 'm', id: 'wBody', label: 'West body', unit: 'in', lim: 'od' },
      { type: 'm', id: 'wOval', label: 'West ovality', unit: 'in', lim: 'ovality' },
      { type: 'm', id: 'wSaddle', label: 'West saddle', unit: 'in', lim: 'hookedEnds' },
      { type: 'group', label: 'Weld area' },
      { type: 'm', id: 'weld1', label: '1" from weld', unit: 'in' },
      { type: 'm', id: 'weld', label: 'Weld', unit: 'in' },
      { type: 'm', id: 'weld2', label: '2" from weld', unit: 'in' },
      { type: 'm', id: 'straightness', label: 'Overall straightness', unit: 'in', lim: 'straightness' },
      { type: 'group', label: 'Ends, length and drifts' },
      { type: 'm', id: 'bevelE', label: 'Bevel angle East', unit: '°', lim: 'bevelAngle', rule: 'bevel' },
      { type: 'm', id: 'bevelW', label: 'Bevel angle West', unit: '°', lim: 'bevelAngle', rule: 'bevel' },
      { type: 'm', id: 'landE', label: 'Bevel landing East', unit: 'in', lim: 'bevelLand', rule: 'bevel' },
      { type: 'm', id: 'landW', label: 'Bevel landing West', unit: 'in', lim: 'bevelLand', rule: 'bevel' },
      { type: 'q', id: 'plainEnd', rule: 'plainEnd', text: 'Plain ends are free of burrs and lips' },
      { type: 'm', id: 'length', label: 'Length verification', unit: 'ft', rule: 'length' },
      { type: 'm', id: 'square', label: 'Out of squareness', unit: 'in', rule: 'squareness' },
      { type: 'm', id: 'driftTop', label: 'Drift measurement: Top', unit: 'in', rule: 'drift' },
      { type: 'm', id: 'driftMid', label: 'Drift measurement: Middle', unit: 'in', rule: 'drift' },
      { type: 'm', id: 'driftBot', label: 'Drift measurement: Bottom', unit: 'in', rule: 'drift' },
    ],
  },
];

const DOC_KEYS = [
  ['wo', 'Work order'],
  ['pqp', 'PQP'],
  ['sop', 'SOP'],
  ['hseq', 'HSEQ policy'],
];

function limText(l, unit = '') {
  if (!l) return null;
  const parts = [];
  if (l.min != null) parts.push(`min ${l.min}${unit}`);
  if (l.max != null) parts.push(`max ${l.max}${unit}`);
  return parts.length ? 'WO limits: ' + parts.join(' / ') : null;
}
