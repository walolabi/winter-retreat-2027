/* Storage backend, swappable:
 *  - remote: Google Apps Script web app (WR_CONFIG.API_URL) — Sheet + private Drive folder, OCR by Google Drive.
 *  - demo:   this browser's localStorage, OCR in the browser (Tesseract.js). Same rules (shared.js).
 * Every page talks only to API.call(action, payload) -> Promise<result>. */
var API = (function () {
  var URL_ = (window.WR_CONFIG && WR_CONFIG.API_URL || '').trim();
  var DEMO = !URL_;
  var KEY = 'wr27_demo_v1';
  var DEMO_DOOR_PIN = '1234', DEMO_ADMIN_PIN = '12345678', DEMO_REPORT_PIN = '87654321';   // demo-mode fixtures only (this browser), not the real codes

  // Trust tokens: after a right code the server hands this device a token (useless without the code).
  // Sent with every call, it lets the right code in even while strangers' wrong guesses have locked new logins.
  var TKEY = 'wr27_trust';
  function trusts() { try { return JSON.parse(localStorage.getItem(TKEY)) || {}; } catch (e) { return {}; } }
  function keepTrust(t) {
    if (typeof t !== 'string' || !/^(door|admin)\.[a-f0-9]{16}\.[a-f0-9]{40}$/.test(t)) return;
    var all = trusts(); all[t.split('.')[0]] = t;
    try { localStorage.setItem(TKEY, JSON.stringify(all)); } catch (e) {}
  }
  function remote(action, payload) {
    var body = Object.assign({ action: action }, payload || {});
    var all = trusts(), list = [all.door, all.admin].filter(Boolean);
    if (list.length && (body.pin || body.testPin)) body.trust = list.join(',');
    // text/plain avoids a CORS preflight; Apps Script reads e.postData.contents
    return fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (r) { if (r && r.trust) { keepTrust(r.trust); delete r.trust; } return r; })
      .catch(function () { return { ok: false, error: 'تعذّر الاتصال، تأكد من الإنترنت وحاول مرة أخرى' }; });
  }

  // ---------------------------------------------------------------- demo store
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || { seq: 0, rows: [] }; } catch (e) { return { seq: 0, rows: [] }; } }
  function save(db) { localStorage.setItem(KEY, JSON.stringify(db)); }
  function token() { var a = new Uint8Array(10); crypto.getRandomValues(a); return Array.from(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function clock(ms) { var d = new Date(ms + 3 * 3600e3), h = d.getUTCHours(), m = ('0' + d.getUTCMinutes()).slice(-2); return ((h % 12) || 12) + ':' + m + (h < 12 ? ' ص' : ' م'); }
  function stamp(ms) { return new Date(ms + 3 * 3600e3).toISOString().slice(0, 16).replace('T', ' '); }
  function stats(db) {
    var s = { inside: 0, total: 0, pending: 0 };
    db.rows.forEach(function (r) { if (r.status === 'مقبول') { s.total++; if (r.checkin) s.inside++; } else if (r.status === 'بانتظار التحقق') s.pending++; });
    return s;
  }
  function pinOk(pin, adminOnly) { pin = WR.toLatinDigits(String(pin || '')).trim(); return pin === DEMO_ADMIN_PIN || (!adminOnly && pin === DEMO_DOOR_PIN); }
  function sha256(buf) { return crypto.subtle.digest('SHA-256', buf).then(function (h) { return Array.from(new Uint8Array(h), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }); }
  function b64ToBuf(b64) { var s = atob(b64), a = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a.buffer; }

  var tessP = null;
  function ocrInBrowser(file) {
    if (!/^image\//.test(file.type)) return Promise.resolve('');      // PDF: the officer checks it
    if (!tessP) tessP = new Promise(function (ok, bad) {
      var s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      s.onload = ok; s.onerror = bad; document.head.appendChild(s);
    });
    return tessP.then(function () {
      return Tesseract.recognize('data:' + file.type + ';base64,' + file.data, 'ara+eng');
    }).then(function (r) { return r.data.text || ''; });
  }

  function demo(action, p) {
    var db = load();
    switch (action) {
      case 'register': {
        if (!WR.registrationOpen()) return Promise.resolve({ ok: false, error: 'انتهى التسجيل' });
        var phone = WR.normalizePhone(p.phone), price = WR.priceFor();
        var cleanDate = WR.parseCleanDate(p.clean);
        if (!p.name || !phone || !cleanDate || !p.file) return Promise.resolve({ ok: false, error: 'أكمل الحقول' });
        var text = '';
        return ocrInBrowser(p.file).catch(function () { return ''; }).then(function (t) {
          text = t; return sha256(b64ToBuf(p.file.data));
        }).then(function (hash) {
          db = load();
          var check = text ? WR.matchReceipt(text, price) : { ok: false, by: 'تعذّرت قراءة الإيصال آليًا' };
          var notes = [], dup = null, same = 0;
          db.rows.forEach(function (r) { if (r.hash === hash && r.status !== 'ملغاة') dup = r; if (r.phone === phone) same++; });
          if (same) notes.push('الرقم نفسه مسجّل ' + same + ' مرة قبل هذا');
          var ok = check.ok;
          if (ok && dup) { ok = false; notes.push('الإيصال نفسه مرفوع في تسجيل سابق' + (dup.entry ? ' (' + dup.entry + ')' : '')); }
          var row = { id: token(), time: Date.now(), name: p.name, phone: phone, clean: cleanDate, price: price,
            status: ok ? 'مقبول' : 'بانتظار التحقق', entry: ok ? WR.formatEntry(++db.seq) : '', hash: hash,
            check: check.suspect ? 'غير مطابق — ' + check.by : check.ok ? 'مطابق — ' + check.by + ' + المبلغ ' + price
              : check.accountOk ? 'الحساب مطابق (' + check.by + ') لكن المبلغ ' + price + ' لم يظهر' : check.amountOk ? 'المبلغ ظهر لكن لم يظهر حساب اللجنة' : 'غير مطابق',
            notes: notes.join(' • '), checkin: 0, ocr: String(text).replace(/\s+/g, ' ').slice(0, 400),
            paid: ok ? price : null, method: WR.METHOD.TRANSFER, source: WR.SOURCE.WEB };
          db.rows.push(row); save(db);
          return ok ? { ok: true, status: 'accepted', name: row.name, entry: row.entry, token: row.id } : { ok: true, status: 'pending' };
        });
      }
      case 'invite': {
        var r = db.rows.filter(function (x) { return x.id === p.t; })[0];
        if (!r) return Promise.resolve({ ok: false, error: 'الرابط غير صحيح' });
        if (r.status === 'مقبول') return Promise.resolve({ ok: true, status: 'accepted', name: r.name, entry: r.entry });
        return Promise.resolve({ ok: true, status: r.status === 'ملغاة' ? 'cancelled' : 'pending' });
      }
      case 'login':
        return Promise.resolve(pinOk(p.pin, !!p.admin) ? { ok: true } : { ok: false, auth: false, error: 'الرمز غير صحيح' });
      case 'stats':
        if (!pinOk(p.pin)) return Promise.resolve({ ok: false, auth: false, error: 'الرمز غير صحيح' });
        return Promise.resolve({ ok: true, stats: stats(db) });
      case 'checkin': {
        if (!pinOk(p.pin)) return Promise.resolve({ ok: false, auth: false, error: 'الرمز غير صحيح' });
        var e = WR.parseEntryCode(p.code), res = { ok: true, result: 'notfound', entry: e || String(p.code || '').slice(0, 20) };
        db.rows.forEach(function (x) {
          if (!e || x.entry !== e) return;
          if (x.status === 'ملغاة') res = { ok: true, result: 'cancelled', entry: e, name: x.name };
          else if (x.status !== 'مقبول') res = { ok: true, result: 'notfound', entry: e };
          else if (x.checkin) res = { ok: true, result: 'used', entry: e, name: x.name, time: clock(x.checkin) };
          else { x.checkin = Date.now(); res = { ok: true, result: 'allowed', entry: e, name: x.name, time: clock(x.checkin) }; }
        });
        save(db); res.stats = stats(db);
        return Promise.resolve(res);
      }
      case 'roster':
        if (!pinOk(p.pin)) return Promise.resolve({ ok: false, auth: false, error: 'الرمز غير صحيح' });
        return Promise.resolve({ ok: true, stats: stats(db), rows: db.rows.filter(function (x) { return x.entry && x.status !== 'بانتظار التحقق'; })
          .map(function (x) { return { entry: x.entry, name: x.name, cancelled: x.status === 'ملغاة', checkin: x.checkin ? clock(x.checkin) : '' }; })
          .sort(function (a, b) { return a.entry < b.entry ? -1 : 1; }) });
      case 'mark': {
        if (!pinOk(p.pin)) return Promise.resolve({ ok: false, auth: false, error: 'الرمز غير صحيح' });
        var me = WR.parseEntryCode(p.entry), mx = db.rows.filter(function (x) { return me && x.entry === me; })[0], out;
        if (!me) out = { ok: false, error: 'رقم الدعوة غير صحيح' };
        else if (!mx) out = { ok: false, error: 'لا توجد دعوة بهذا الرقم' };
        else if (mx.status === 'ملغاة') out = { ok: false, error: 'هذه الدعوة ملغاة — لا يدخل' };
        else if (mx.status !== 'مقبول') out = { ok: false, error: 'الدعوة غير مؤكدة — راجع مسؤول التسجيل' };
        else {
          var already = !!(p['in'] && mx.checkin);
          if (p['in'] && !mx.checkin) mx.checkin = Date.now();
          if (!p['in']) mx.checkin = 0;
          save(db);
          out = { ok: true, already: already, row: { entry: mx.entry, name: mx.name, cancelled: false, checkin: mx.checkin ? clock(mx.checkin) : '' } };
        }
        out.stats = stats(db); return Promise.resolve(out);
      }
      case 'list':
        if (!pinOk(p.pin, true)) return Promise.resolve({ ok: false, auth: false, error: 'الرمز غير صحيح' });
        return Promise.resolve({ ok: true, stats: stats(db), rows: db.rows.map(function (x) {
          return { id: x.id, time: stamp(x.time), name: x.name, phone: x.phone, clean: x.clean, status: x.status, entry: x.entry,
            price: x.price, check: x.check, receipt: '', checkin: x.checkin ? clock(x.checkin) : '', notes: x.notes,
            paid: x.paid == null ? null : x.paid, method: x.method || '', source: x.source || WR.SOURCE.WEB };
        }) });
      case 'approve': case 'cancel': case 'restore': {
        if (!pinOk(p.pin, true)) return Promise.resolve({ ok: false, auth: false, error: 'الرمز غير صحيح' });
        var row = db.rows.filter(function (x) { return x.id === p.id; })[0];
        if (!row) return Promise.resolve({ ok: false, error: 'لم يُعثر على التسجيل' });
        if (action === 'approve' && row.status !== 'مقبول') { row.entry = row.entry || WR.formatEntry(++db.seq); row.status = 'مقبول'; if (row.paid == null) row.paid = row.price; row.notes = (row.notes ? row.notes + ' • ' : '') + 'اعتُمد يدويًا ' + stamp(Date.now()); }
        if (action === 'cancel') { row.status = 'ملغاة'; row.notes = (row.notes ? row.notes + ' • ' : '') + 'أُلغيت ' + stamp(Date.now()); }
        if (action === 'restore') { row.status = row.entry ? 'مقبول' : 'بانتظار التحقق'; row.notes = (row.notes ? row.notes + ' • ' : '') + 'أُعيدت ' + stamp(Date.now()); }
        save(db);
        return Promise.resolve({ ok: true, status: row.status, entry: row.entry, token: row.id });
      }
      case 'walkin': {
        if (!pinOk(p.pin, true)) return Promise.resolve({ ok: false, auth: false, error: 'الرمز غير صحيح' });
        var wn = String(p.name || '').trim().slice(0, 60), wph = WR.normalizePhone(p.phone), wc = WR.parseCleanDate(p.clean),
            wm = WR.normMethod(p.method), wa = WR.parseAmount(p.amount);
        var we = !wn ? 'اكتب الاسم' : !wc ? 'اختر تاريخ الامتناع (يوم، شهر، سنة)' : !wph ? 'رقم الجوال غير صحيح' : !wm ? 'اختر طريقة الدفع: نقدًا أو تحويل' : wa === null ? 'اكتب المبلغ المدفوع بالأرقام (صفر مسموح)' : '';
        if (we) return Promise.resolve({ ok: false, error: we });
        var same2 = db.rows.filter(function (x) { return x.phone === wph; }).length;
        var wrow = { id: token(), time: Date.now(), name: wn, phone: wph, clean: wc, price: WR.priceFor(), status: 'مقبول', entry: WR.formatEntry(++db.seq),
          hash: '', check: 'بدون إيصال — سجّله مسؤول التسجيل', checkin: p.inNow ? Date.now() : 0, ocr: '',
          notes: (p.test === true ? 'تسجيل تجريبي • ' : '') + 'سجّله مسؤول التسجيل عند الباب ' + stamp(Date.now()) + (same2 ? ' • الرقم نفسه مسجّل ' + same2 + ' مرة قبل هذا' : ''),
          paid: wa, method: wm, source: WR.SOURCE.DOOR };
        db.rows.push(wrow); save(db);
        return Promise.resolve({ ok: true, entry: wrow.entry, token: wrow.id, name: wn, price: wrow.price, paid: wa, method: wm,
          checkin: wrow.checkin ? clock(wrow.checkin) : '', stats: stats(db) });
      }
      case 'setpaid': {
        if (!pinOk(p.pin, true)) return Promise.resolve({ ok: false, auth: false, error: 'الرمز غير صحيح' });
        var sa = WR.parseAmount(p.amount), sm = p.method ? WR.normMethod(p.method) : '';
        if (sa === null) return Promise.resolve({ ok: false, error: 'اكتب المبلغ بالأرقام (صفر مسموح)' });
        if (p.method && !sm) return Promise.resolve({ ok: false, error: 'طريقة الدفع: نقدًا أو تحويل' });
        var sr = db.rows.filter(function (x) { return p.id && x.id === p.id; })[0];
        if (!sr) return Promise.resolve({ ok: false, error: 'لم يُعثر على التسجيل' });
        sr.notes = (sr.notes ? sr.notes + ' • ' : '') + 'عُدّل المبلغ المدفوع ' + (sr.paid == null ? '(لم يكن مسجّلًا)' : sr.paid) + ' ← ' + sa + ' ' + stamp(Date.now());
        sr.paid = sa; if (sm) sr.method = sm; save(db);
        return Promise.resolve({ ok: true, paid: sa, method: sr.method });
      }
      case 'report': case 'ledger': {
        if (WR.toLatinDigits(String(p.pin || '')).trim() !== DEMO_REPORT_PIN) return Promise.resolve({ ok: false, auth: false, error: 'الرمز غير صحيح' });
        var L = db.ledger || (db.ledger = []), done = '';
        if (action === 'ledger') {
          var op = p.op, lt = WR.ledgerType(p.type), li = String(p.item || '').replace(/[\u0000-\u001F\u007F<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80), la = WR.parseMoney(p.amount);
          if (op !== 'add' && op !== 'edit' && op !== 'delete') return Promise.resolve({ ok: false, error: 'إجراء غير معروف' });
          if (op !== 'delete') {
            if (!lt) return Promise.resolve({ ok: false, error: 'اختر: مصروف أو إيراد آخر' });
            if (!li) return Promise.resolve({ ok: false, error: 'اكتب البند (ما الذي اشتُري أو مصدر الإيراد)' });
            if (la === null) return Promise.resolve({ ok: false, error: 'اكتب المبلغ رقمًا أكبر من صفر (مثل ٢٥٠ أو ١٢٫٥٠)' });
          }
          if (op === 'add') { L.push({ id: token().slice(0, 12), type: lt, item: li, amount: la, time: Date.now(), state: '', log: ['أُضيف ' + stamp(Date.now())] }); done = 'added'; }
          else {
            var lx = L.filter(function (x) { return p.id && x.id === p.id; })[0];
            if (!lx) return Promise.resolve({ ok: false, error: 'لم يُعثر على البند. حدّث الصفحة.' });
            if (lx.state) return Promise.resolve({ ok: false, error: 'هذا البند محذوف من قبل' });
            if (op === 'delete') { lx.state = WR.LEDGER.DELETED; lx.log.push('حُذف ' + stamp(Date.now())); done = 'deleted'; }
            else if (lx.type === lt && lx.item === li && lx.amount === la) done = 'same';
            else { lx.log.push('عُدّل ' + stamp(Date.now()) + ': ' + lx.item + ' ' + lx.amount + ' ← ' + li + ' ' + la); lx.type = lt; lx.item = li; lx.amount = la; done = 'edited'; }
          }
          save(db);
        }
        var R = WR.financeReport(db.rows.map(function (x) {
          return { name: x.name, entry: x.entry, status: x.status === 'مقبول' ? 'ok' : x.status === 'ملغاة' ? 'cancelled' : 'pending',
            due: x.price, paid: x.paid == null ? null : x.paid, method: x.method, door: x.source === WR.SOURCE.DOOR, checkin: !!x.checkin,
            clean: x.clean, test: /تسجيل تجريبي/.test(x.notes || '') };
        }));
        var act = L.filter(function (x) { return !x.state; }).map(function (x) {
          return { id: x.id, type: x.type, item: x.item, amount: x.amount, time: stamp(x.time), log: x.log[x.log.length - 1] };
        });
        return Promise.resolve({ ok: true, at: stamp(Date.now()), done: done || undefined, report: WR.withLedger(R, act, { deleted: L.length - act.length }) });
      }
    }
    return Promise.resolve({ ok: false, error: 'إجراء غير معروف' });
  }

  return {
    DEMO: DEMO,
    DEMO_PINS: { door: DEMO_DOOR_PIN, admin: DEMO_ADMIN_PIN, report: DEMO_REPORT_PIN },
    call: function (action, payload) { return DEMO ? demo(action, payload || {}) : remote(action, payload); },
    clearDemo: function () { localStorage.removeItem(KEY); }
  };
})();
