/* Shared rules for the Winter Retreat 2027 registration.
 * The SAME code runs in three places: the browser (index/checkin/admin),
 * the Node tests (tests/run-tests.mjs), and Google Apps Script (copied into
 * apps-script/Code.gs by build.py between the SHARED markers).
 * Plain ES5-style functions on purpose (Apps Script V8 is fine with ES2015+, but keep it simple). */
var WR = (function () {
  var IBAN = 'SA5305000068201303322000';
  var ACCOUNT_NO = '68201303322000';          // Alinma account number = last 14 digits of the IBAN
  var IBAN_PREFIX_MIN = 'SA53050000682013';    // first 16 chars: enough when the end is masked
  var IBAN_TAIL = '3322000';                   // last 7 digits: enough together with "SA53" when the middle is masked
  var BARQ = '549998390';                      // Barq / stc bank mobile without 0 / 966
  // Words that appear on the registration page itself but never on a bank receipt.
  var PAGE_MARKERS = ['مسؤول التسجيل', 'نتعافى', 'مدة الامتناع', 'تاريخ الامتناع', 'نسخ الآيبان', 'WR27'];

  var EVENT = {
    nameAr: 'الملتقى الشتوي ٢٠٢٧ — المنطقة الوسطى',
    themeAr: 'نحن بالفعل نتعافى',
    datesAr: 'الخميس والجمعة ٢٨ و٢٩ يناير ٢٠٢٧',
    earlyPrice: 300, latePrice: 350,
    earlyUntil: '2027-01-10',   // inclusive, Riyadh date
    openFrom: '2026-12-04',     // first day of registration (Friday), inclusive, Riyadh date
    openNow: true,              // his order 2026-11-30: open from now for his own trials; set false to restore the 4 Dec start (openFrom stays)
    lastDay: '2027-01-29',
    cleanAsOf: '2027-01-28',    // abstinence duration is counted up to this day (first day of the retreat). Change here only.
    cleanEarliest: '1950-01-01',
    prefix: 'WR27-'
  };

  // Arabic-Indic (U+0660..) and Eastern Arabic/Persian (U+06F0..) digits -> 0-9
  function toLatinDigits(s) {
    return String(s == null ? '' : s).replace(/[٠-٩]/g, function (c) {
      return String(c.charCodeAt(0) - 0x0660);
    }).replace(/[۰-۹]/g, function (c) {
      return String(c.charCodeAt(0) - 0x06F0);
    });
  }

  // Remove everything that OCR / banks put between digit groups.
  function compact(s) {
    return toLatinDigits(s).toUpperCase()
      .replace(/[​-‏‪-‮⁦-⁩﻿]/g, '')   // bidi marks, zero-width
      .replace(/[\s \-_.,:\/\\|()\[\]{}'"`+]/g, '');                    // spaces and separators
  }

  // Digit runs as they appear (to catch RTL OCR that reverses the order of groups).
  function digitGroups(s) {
    return (toLatinDigits(s).toUpperCase().match(/SA\d*|\d+/g) || []);
  }

  function windowsJoin(groups, maxLen) {
    var out = [];
    for (var i = 0; i < groups.length; i++) {
      var fwd = '', rev = '';
      for (var j = i; j < groups.length && j < i + maxLen; j++) {
        fwd = fwd + groups[j];
        rev = groups[j] + rev;
        out.push(fwd); out.push(rev);
      }
    }
    return out;
  }

  // "SA53050000682013 03** ****": the visible digits must equal the IBAN and then a mask char must follow.
  function maskedEnd(c) {
    var from = 0, i;
    while ((i = c.indexOf(IBAN_PREFIX_MIN, from)) >= 0) {
      var p = IBAN_PREFIX_MIN.length;
      while (p < IBAN.length && c.charAt(i + p) === IBAN.charAt(p)) p++;
      if (p < IBAN.length && /[*X•#…●]/.test(c.charAt(i + p))) return true;
      from = i + 1;
    }
    return false;
  }

  // Arabic letter variants that OCR mixes up; spaces and tatweel removed.
  function normArabic(s) {
    return String(s || '').replace(/[\u064B-\u065F\u0670\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, '').toUpperCase();
  }

  // Account holder: عبدالعزيز عبدالرحمن الرويس (Arabic or Latin, spacing and masking tolerated).
  function holderSeen(text) {
    var a = normArabic(toLatinDigits(text));
    if (a.indexOf('عبدالعزيز') >= 0 && a.indexOf('الرويس') >= 0) return true;
    if (a.indexOf('عبدالعزيزعبدالرحمن') >= 0) return true;
    var l = a.replace(/[^A-Z]/g, '');
    if (/ABD(UL|AL|EL)?AZIZ/.test(l) && /(RUWAI|ROWAI|RUWAY|ROWAY|RWAIS|RUWIS|ROWIS)/.test(l)) return true;
    return false;
  }

  // Money amounts written on the receipt: 300 / 300.00 / ٣٠٠٫٠٠ / 1,300.00 -> [300, 1300]
  function amountsIn(text) {
    var t = toLatinDigits(text).replace(/\u066B/g, '.').replace(/\u066C/g, ',');
    var re = /(^|[^0-9.,])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?![0-9]|[.,]\d)/g, m, out = [];
    while ((m = re.exec(t))) {
      if (m[3] && Number(m[3]) !== 0) continue;           // 300.50 is not 300
      var n = Number(m[2].replace(/,/g, ''));
      if (n > 0 && n < 100000) out.push(n);
    }
    return out;
  }

  /** Decide whether the OCR text of a receipt proves a transfer of the required amount to the
   *  committee account. Evidence of the account (any one): holder name, Barq/stc number, IBAN /
   *  account number. AND the amount must be the price that applies (requiredPrice).
   *  returns {ok, by, accountOk, amountOk, amountSeen} */
  function matchReceipt(text, requiredPrice) {
    var c = compact(text);
    var digitsOnly = c.replace(/[^0-9]/g, '');
    var res = { ok: false, by: '', accountOk: false, amountOk: false, amountSeen: '' };
    var amounts = amountsIn(text);
    var want = requiredPrice || priceFor();
    for (var q = 0; q < amounts.length; q++) {
      if (amounts[q] === want) res.amountOk = true;
    }
    for (var q2 = 0; q2 < amounts.length; q2++) {
      if (amounts[q2] === 300 || amounts[q2] === 350) { res.amountSeen = String(amounts[q2]); if (amounts[q2] === want) break; }
    }

    // A screenshot of OUR page also shows the IBAN and the name: never accept it automatically.
    var t = String(text || '');
    for (var g = 0; g < PAGE_MARKERS.length; g++) {
      if (t.indexOf(PAGE_MARKERS[g]) >= 0) { res.by = 'يشبه لقطة من صفحة التسجيل'; res.suspect = true; return res; }
    }

    var by = '';
    if (holderSeen(text)) by = 'اسم صاحب الحساب';
    else if (c.indexOf(BARQ) >= 0) by = 'رقم برق / stc bank';
    else if (c.indexOf(IBAN) >= 0) by = 'IBAN كامل';
    else if (maskedEnd(c)) by = 'IBAN (آخره مخفي)';
    else if (c.indexOf('SA53') >= 0 && c.indexOf(IBAN_TAIL) >= 0) by = 'IBAN (وسطه مخفي)';
    else if (digitsOnly.indexOf(ACCOUNT_NO) >= 0) by = 'رقم الحساب';
    else {
      // RTL OCR sometimes prints "8390 999 054" or "2000 0332 2013 0068 0500 SA53"
      var w = windowsJoin(digitGroups(text), 7);
      for (var k = 0; k < w.length && !by; k++) {
        if (w[k].indexOf(BARQ) >= 0) by = 'رقم برق / stc bank (ترتيب معكوس)';
        else if (w[k].indexOf(IBAN) >= 0) by = 'IBAN (ترتيب معكوس)';
        else if (w[k].indexOf(ACCOUNT_NO) >= 0) by = 'رقم الحساب (ترتيب معكوس)';
      }
    }
    res.accountOk = !!by;
    res.by = by;
    res.ok = res.accountOk && res.amountOk;
    return res;
  }

  /** Saudi mobile -> 9665XXXXXXXX, or '' if not valid. */
  function normalizePhone(input) {
    var d = toLatinDigits(input).replace(/[^0-9]/g, '');
    if (d.indexOf('00966') === 0) d = d.slice(5);
    else if (d.indexOf('966') === 0) d = d.slice(3);
    if (d.indexOf('0') === 0) d = d.slice(1);
    if (/^5\d{8}$/.test(d)) return '966' + d;
    return '';
  }

  /** Date string YYYY-MM-DD in Riyadh (UTC+3, no DST). */
  function riyadhDate(now) {
    var t = (now ? new Date(now) : new Date()).getTime() + 3 * 3600 * 1000;
    return new Date(t).toISOString().slice(0, 10);
  }

  function priceFor(now) {
    return riyadhDate(now) <= EVENT.earlyUntil ? EVENT.earlyPrice : EVENT.latePrice;
  }

  function registrationNotYet(now) {
    if (EVENT.openNow) return false;
    return riyadhDate(now) < EVENT.openFrom;
  }

  function registrationOpen(now) {
    var d = riyadhDate(now);
    return (EVENT.openNow || d >= EVENT.openFrom) && d <= EVENT.lastDay;
  }

  // ---------------------------------------------------------------- abstinence date -> duration
  /** "2020-05-01" (or Arabic digits, or y-m-d parts) -> "2020-05-01" if a real past date, else ''. Not after today (Riyadh). */
  function parseCleanDate(s, now) {
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(toLatinDigits(s).trim());
    if (!m) return '';
    var y = +m[1], mo = +m[2], d = +m[3];
    var dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';   // 31 Feb etc.
    var iso = dt.toISOString().slice(0, 10);
    if (iso < EVENT.cleanEarliest || iso > riyadhDate(now)) return '';
    return iso;
  }
  /** Whole years, months, days from the clean date to EVENT.cleanAsOf (or asOf). */
  function cleanParts(iso, asOf) {
    var a = iso.split('-').map(Number), b = (asOf || EVENT.cleanAsOf).split('-').map(Number);
    var y = b[0] - a[0], m = b[1] - a[1], d = b[2] - a[2];
    if (d < 0) { m--; d += new Date(Date.UTC(b[0], b[1] - 1, 0)).getUTCDate(); }   // days of the month before asOf's month
    if (m < 0) { y--; m += 12; }
    if (y < 0) return { y: 0, m: 0, d: 0 };
    return { y: y, m: m, d: d };
  }
  function arNum(n) { return String(n).replace(/\d/g, function (c) { return '٠١٢٣٤٥٦٧٨٩'[c]; }); }
  function unit(n, one, two, few, many) {
    if (n === 1) return one; if (n === 2) return two;
    return arNum(n) + ' ' + (n <= 10 ? few : many);
  }
  /** {y,m,d} -> "٣ سنوات و٤ أشهر و١٢ يومًا" */
  function partsAr(p) {
    var out = [];
    if (p.y) out.push(unit(p.y, 'سنة', 'سنتان', 'سنوات', 'سنة'));
    if (p.m) out.push(unit(p.m, 'شهر', 'شهران', 'أشهر', 'شهرًا'));
    if (p.d) out.push(unit(p.d, 'يوم', 'يومان', 'أيام', 'يومًا'));
    return out.length ? out.join(' و') : 'أقل من يوم';
  }
  function cleanDurationAr(iso, asOf) { return partsAr(cleanParts(iso, asOf)); }
  /** What to show for a stored value: a date -> its duration; old free text (before 3 Dec 2026) -> as it was. */
  function cleanText(v) {
    var iso = /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim()) ? String(v).trim() : '';
    return iso ? cleanDurationAr(iso) : String(v == null ? '' : v);
  }

  function formatEntry(n) {
    var s = String(n);
    while (s.length < 4) s = '0' + s;
    return EVENT.prefix + s;
  }

  /** Whatever the door person typed (even with an Arabic keyboard layout: "ثق27-0001", "٠٠٠١")
   *  -> "WR27-0001", or '' if it cannot be a ticket number. */
  function parseEntryCode(input) {
    var d = toLatinDigits(input).replace(/[^0-9]/g, '');
    if (!d) return '';
    if (d.length === 6 && d.indexOf('27') === 0) d = d.slice(2);   // "27" + 4 digits from WR27-XXXX
    else if (d.length > 6) return '';
    var n = parseInt(d, 10);
    if (!n || n > 9999) return '';
    return formatEntry(n);
  }

  function waLink(phone9665, text) {
    return 'https://wa.me/' + phone9665 + (text ? '?text=' + encodeURIComponent(text) : '');
  }

  // ---------------------------------------------------------------- money (phase 2, 2026-12-07)
  var METHOD = { TRANSFER: 'تحويل', CASH: 'نقدًا' };
  var SOURCE = { WEB: 'الموقع', DOOR: 'عند الباب' };

  /** Amount typed by the officer: whole riyals 0..100000 (Arabic digits ok, "300.00" ok). Else null. Zero is allowed. */
  function parseAmount(s) {
    var t = toLatinDigits(s).replace(/٫/g, '.').replace(/[\s,٬]/g, '').replace(/(ريال|ر\.?س|SAR)$/i, '');
    var m = /^(\d{1,6})(?:\.0{1,2})?$/.exec(t);
    if (!m) return null;
    var n = Number(m[1]);
    return n <= 100000 ? n : null;
  }
  function normMethod(s) {
    s = String(s || '').trim();
    if (/نقد|كاش|cash/i.test(s)) return METHOD.CASH;
    if (/تحويل|transfer|برق|stc/i.test(s)) return METHOD.TRANSFER;
    return '';
  }

  /** Finance report (same code in the browser demo and in Apps Script).
   *  rows: [{name, entry, status:'ok'|'pending'|'cancelled', due, paid (number, or null = not recorded),
   *          method, door (bool), checkin (bool), clean (stored value), test (bool)}]
   *  Rules (his order 2026-12-03):
   *  - revenue = paid amounts of CONFIRMED rows only. Pending online receipts are NOT revenue (shown apart).
   *    Cancelled rows are not revenue (shown apart).
   *  - paid not recorded (older rows) -> counted as the amount due, and the number of such rows is reported.
   *  - categories by comparing paid with the amount due of THAT person (300 if registered by 10 Jan, else 350).
   *  - total abstinence of ATTENDEES only, as of EVENT.cleanAsOf; rows without a date are listed by name. */
  function financeReport(rows, asOf) {
    asOf = asOf || EVENT.cleanAsOf;
    var R = {
      asOf: asOf, registered: 0, attended: 0, door: 0, revenue: 0, assumedPaid: 0,
      byMethod: {}, full: { count: 0, sum: 0 }, early: { count: 0, sum: 0 }, exactOther: { count: 0, sum: 0 },
      less: { count: 0, sum: 0, byAmount: [] }, more: { count: 0, sum: 0, byAmount: [] },
      pending: { count: 0, sum: 0 }, cancelled: { count: 0, sum: 0 }, tests: 0,
      clean: { y: 0, m: 0, d: 0, text: '', counted: 0, days: 0, missing: [] }
    };
    var lessMap = {}, moreMap = {};
    function bump(map, a) { map[a] = (map[a] || 0) + 1; }
    function list(map) {
      return Object.keys(map).map(Number).sort(function (a, b) { return a - b; })
        .map(function (a) { return { amount: a, count: map[a], sum: a * map[a] }; });
    }
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r.test) { R.tests++; continue; }
      var due = Number(r.due) || EVENT.latePrice;
      var hasPaid = r.paid !== null && r.paid !== undefined && r.paid !== '' && !isNaN(Number(r.paid));
      var paid = hasPaid ? Number(r.paid) : due;
      if (r.status === 'pending') { R.pending.count++; R.pending.sum += due; continue; }
      if (r.status === 'cancelled') { R.cancelled.count++; R.cancelled.sum += hasPaid ? paid : 0; continue; }
      if (r.status !== 'ok') continue;
      R.registered++;
      if (r.door) R.door++;
      if (!hasPaid) R.assumedPaid++;
      R.revenue += paid;
      var mth = normMethod(r.method) || (r.door ? 'غير محدد' : METHOD.TRANSFER);
      var bm = R.byMethod[mth] || (R.byMethod[mth] = { count: 0, sum: 0 });
      bm.count++; bm.sum += paid;
      if (paid === due) {
        var b = due === EVENT.latePrice ? R.full : due === EVENT.earlyPrice ? R.early : R.exactOther;
        b.count++; b.sum += paid;
      } else if (paid < due) { R.less.count++; R.less.sum += paid; bump(lessMap, paid); }
      else { R.more.count++; R.more.sum += paid; bump(moreMap, paid); }
      if (r.checkin) {
        R.attended++;
        var v = String(r.clean == null ? '' : r.clean).trim();
        var iso = /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '';
        if (iso) {
          var p = cleanParts(iso, asOf);
          R.clean.y += p.y; R.clean.m += p.m; R.clean.d += p.d; R.clean.counted++;
          var dd = Math.round((Date.UTC(+asOf.slice(0, 4), +asOf.slice(5, 7) - 1, +asOf.slice(8, 10)) -
                               Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))) / 864e5);
          if (dd > 0) R.clean.days += dd;
        } else {
          R.clean.missing.push({ entry: r.entry || '', name: r.name || '', text: v });
        }
      }
    }
    // carry: 30 days -> 1 month, 12 months -> 1 year (stated on the report)
    R.clean.m += Math.floor(R.clean.d / 30); R.clean.d = R.clean.d % 30;
    R.clean.y += Math.floor(R.clean.m / 12); R.clean.m = R.clean.m % 12;
    R.clean.text = R.clean.counted ? partsAr(R.clean) : '';
    R.less.byAmount = list(lessMap); R.more.byAmount = list(moreMap);
    return R;
  }

  // ---------------------------------------------------------------- expenses / other income (report code only)
  var LEDGER = { EXPENSE: 'مصروف', INCOME: 'إيراد آخر', DELETED: 'محذوف', ACTIVE: 'فعّال' };
  /** Ledger amount: positive, up to 2 decimals, max 1,000,000 (Arabic digits, "ريال", thousands commas ok). Else null. */
  function parseMoney(s) {
    if (typeof s === 'number') return isFinite(s) && s > 0 && s <= 1000000 && Math.round(s * 100) === s * 100 ? s : null;
    var t = toLatinDigits(s).replace(/٫/g, '.').replace(/[\s,٬]/g, '').replace(/(ريال|ر\.?س|SAR)$/i, '');
    var m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(t);
    if (!m) return null;
    var n = Number(m[1] + (m[2] ? '.' + m[2] : ''));
    return n > 0 && n <= 1000000 ? n : null;
  }
  function ledgerType(s) {
    s = String(s || '').trim();
    if (s === 'expense' || s === LEDGER.EXPENSE) return 'expense';
    if (s === 'income' || s === LEDGER.INCOME) return 'income';
    return '';
  }
  /** R = financeReport(...); items = [{id,type:'expense'|'income',item,amount(number|null),time,log}] (active only).
   *  Adds R.ledger and R.totals. Sums in halalas so 0.1 + 0.2 stays exact. */
  function withLedger(R, items, extra) {
    var ex = 0, inc = 0, exN = 0, incN = 0, bad = 0;
    (items || []).forEach(function (x) {
      if (x.amount == null) { bad++; return; }
      var h = Math.round(x.amount * 100);
      if (x.type === 'expense') { ex += h; exN++; } else if (x.type === 'income') { inc += h; incN++; }
    });
    R.ledger = { items: items || [], expenses: { count: exN, sum: ex / 100 }, income: { count: incN, sum: inc / 100 },
                 bad: bad, deleted: (extra && extra.deleted) || 0 };
    var inv = Math.round(R.revenue * 100);
    R.totals = { invites: inv / 100, other: inc / 100, income: (inv + inc) / 100, expenses: ex / 100, net: (inv + inc - ex) / 100 };
    return R;
  }

  return {
    LEDGER: LEDGER, parseMoney: parseMoney, ledgerType: ledgerType, withLedger: withLedger,
    IBAN: IBAN, BARQ_DISPLAY: '+966 54 999 8390', OFFICER: '966550900243', EVENT: EVENT,
    toLatinDigits: toLatinDigits, compact: compact, matchReceipt: matchReceipt, amountsIn: amountsIn, holderSeen: holderSeen,
    normalizePhone: normalizePhone, riyadhDate: riyadhDate, priceFor: priceFor,
    registrationOpen: registrationOpen, registrationNotYet: registrationNotYet, formatEntry: formatEntry, parseEntryCode: parseEntryCode,
    waLink: waLink, riyadhDate: riyadhDate, parseCleanDate: parseCleanDate, cleanParts: cleanParts, cleanDurationAr: cleanDurationAr, cleanText: cleanText,
    partsAr: partsAr, arNum: arNum, METHOD: METHOD, SOURCE: SOURCE, parseAmount: parseAmount, normMethod: normMethod, financeReport: financeReport
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = WR;
