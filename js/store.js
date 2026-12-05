// Storage: the audit and photos live in IndexedDB on the phone; settings in localStorage.
// Nothing is sent anywhere.

const DB = (() => {
  let dbp;
  function open() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open('mill-audit', 1);
        req.onupgradeneeded = () => {
          req.result.createObjectStore('kv');
          req.result.createObjectStore('photos');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbp;
  }
  async function tx(store, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const r = fn(t.objectStore(store));
      t.oncomplete = () => resolve(r && r.result);
      t.onerror = () => reject(t.error);
    });
  }
  return {
    get: (store, key) => tx(store, 'readonly', s => s.get(key)),
    put: (store, key, val) => tx(store, 'readwrite', s => s.put(val, key)),
    del: (store, key) => tx(store, 'readwrite', s => s.delete(key)),
    clear: store => tx(store, 'readwrite', s => s.clear()),
  };
})();

const Settings = {
  load() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem('mill-audit-settings') || '{}'); } catch (e) {}
    const rules = JSON.parse(JSON.stringify(DEFAULT_RULES));
    for (const k in (s.rules || {})) if (rules[k]) Object.assign(rules[k], s.rules[k], { label: rules[k].label });
    return {
      auditors: s.auditors || [],
      lastAuditor: s.lastAuditor || '',
      dueSoonDays: s.dueSoonDays ?? 30,
      theme: ['light', 'dark'].includes(s.theme) ? s.theme : 'auto', // auto = follow the phone
      rules,
      lastGauges: s.lastGauges || {},
      gaugeTypes: s.gaugeTypes || {},
    };
  },
  save(s) {
    localStorage.setItem('mill-audit-settings', JSON.stringify(s));
  },
};

// Resize an image file to a JPEG data URL (keeps storage and PDF size small)
function fileToDataUrl(file, maxSide = 1400, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = reject;
    img.src = url;
  });
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load ' + src + ' (check internet connection)'));
    document.head.appendChild(s);
  });
}
