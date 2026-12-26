// Retention engine for the Gears "Sales Module Report" subscription/installment
// exports. See supabase/migration-retention.sql for the data model and the
// quirks of the source export (no branch column, member/service/duration
// embedded in the Membership/Class text, corrupted November dates, installments
// as multiple partial-payment rows).
//
// The browser reads the xlsx (XLSX global) and POSTs raw rows; all parsing,
// date-decoding, installment collapsing and the retention math live here so
// there is one testable source of truth.

export const SERVICES = ['GYM', 'HIIT', 'Taekwondo', 'Muay Thai', 'Boxing', 'Personal Training', 'Other'];
export const GRACE_DAYS = 31; // a renewal counts if it lands within ~1 month of expiry

// ---- field extraction -------------------------------------------------------

export function classifyService(plan) {
  const p = String(plan || '').toUpperCase();
  if (p.includes('PERSONAL TRAINING') || /\bPT\b/.test(p)) return 'Personal Training';
  if (p.includes('HIIT') || p.includes('CIRCUIT')) return 'HIIT';
  if (p.includes('TAEKWONDO')) return 'Taekwondo';
  if (p.includes('MUAY')) return 'Muay Thai';
  if (p.includes('BOXING')) return 'Boxing';
  if (p.includes('GYM')) return 'GYM';
  return 'Other';
}

export function parseDuration(plan) {
  const m = String(plan || '').match(/(\d+)\s*(month|year)/i);
  if (!m) return 1;
  return parseInt(m[1], 10) * (/year/i.test(m[2]) ? 12 : 1);
}

export function normalizeName(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
}

// "GYM ACCESS - 1 month -  Member: Waren Dela Cruz" -> parts.
// Some rows (martial-arts session plans) carry only "Member: Name" here and keep
// the plan in the Item column — those come back with plan = '' and are resolved
// against the Item field in parseRow().
export function parseMembershipClass(mc) {
  const s = String(mc || '');
  const idx = s.indexOf('Member:');
  let plan, member;
  if (idx >= 0) {
    member = s.slice(idx + 'Member:'.length).trim();
    plan = s.slice(0, idx).replace(/\s*-\s*$/, '').trim();
  } else {
    plan = s.trim();
    member = '';
  }
  return {
    plan,
    member,
    memberNorm: normalizeName(member),
    service: classifyService(plan),
    durationMonths: parseDuration(plan),
    isInstallment: /INSTALLMENT/i.test(plan),
  };
}

function iso(y, m, d) {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function addMonths(dateStr, months) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(Date.UTC(y, (m - 1) + (months || 0), d)).toISOString().slice(0, 10);
}

const MONTHS3 = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

// The client sends dates either as the POS text ("Oct 01 2026 05:33 PM") or,
// for datetime cells, a local stamp "YYYY-MM-DD HH:mm" (built with LOCAL getters
// so no timezone shift). Returns { date: 'YYYY-MM-DD'|null, flag }.
export function decodeDate(raw) {
  if (raw == null || raw === '') return { date: null, flag: 'missing' };
  const s = String(raw).trim();

  // POS text form: "Oct 01 2026 05:33 PM"
  let m = s.match(/^([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})/);
  if (m) {
    const mo = MONTHS3[m[1].toLowerCase()];
    if (mo) return { date: iso(Number(m[3]), mo, Number(m[2])), flag: 'ok' };
  }

  // Datetime-cell form: "YYYY-MM-DD..." (also catches ISO with T)
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    // Corrupted November: the day is stored as the year (2001 = Nov 1 ... 2030 = Nov 30),
    // always month 10 / day 1. Decode to the real November date.
    if (mo === 10 && d === 1 && y >= 2001 && y <= 2030) {
      return { date: iso(2026, 11, y - 2000), flag: 'nov-decoded' };
    }
    if (y >= 2024 && y <= 2027) return { date: iso(y, mo, d), flag: 'ok' };
    return { date: null, flag: 'undecodable' };
  }
  return { date: null, flag: 'undecodable' };
}

const hasDuration = (plan) => /\d+\s*(month|year)/i.test(String(plan || ''));

// Turn one raw POS row into an availment record, or { skip: reason } to drop it.
// raw = { date, membershipClass, item, payment }
export function parseRow(raw) {
  const mc = parseMembershipClass(raw.membershipClass);
  if (!mc.member) return { skip: 'no-member' };
  // Martial-arts session enrollments put only "Member: Name" in Membership/Class
  // and the real plan in the Item column — fall back to it.
  let plan = mc.plan;
  if (!plan || (classifyService(plan) === 'Other' && !hasDuration(plan))) {
    const itemPlan = String(raw.item || '').replace(/^(installment\s+)?enrollment:\s*/i, '').trim();
    if (itemPlan && (classifyService(itemPlan) !== 'Other' || hasDuration(itemPlan))) plan = itemPlan;
  }
  // Drop non-subscription lines (e.g. the paired "Membership Fee" ₱0 row).
  if (classifyService(plan) === 'Other' && !hasDuration(plan)) return { skip: 'not-a-subscription' };
  const { date, flag } = decodeDate(raw.date);
  return {
    member: mc.member,
    member_norm: mc.memberNorm,
    service: classifyService(plan),
    plan_raw: plan,
    duration_months: parseDuration(plan),
    is_installment: /INSTALLMENT/i.test(plan) || mc.isInstallment,
    amount: Number(raw.payment) || 0,
    txn_date: date,
    date_flag: flag,
  };
}

// Parse a whole uploaded file's rows for a branch. Returns records + a summary
// of how the dates resolved, plus a dedup_key per row (occurrence-aware so two
// genuinely identical rows in one file are both kept, but re-importing the same
// file is a no-op).
export function parseImport(rawRows, branch) {
  const records = [];
  const flags = { ok: 0, 'nov-decoded': 0, undecodable: 0, missing: 0, skipped: 0 };
  const seen = new Map();
  for (const raw of rawRows || []) {
    const rec = parseRow(raw);
    if (rec.skip) { flags.skipped++; flags[rec.skip] = (flags[rec.skip] || 0) + 1; continue; }
    flags[rec.date_flag] = (flags[rec.date_flag] || 0) + 1;
    const base = [branch, rec.member_norm, rec.plan_raw, rec.txn_date || 'na', rec.amount].join('|');
    const occ = (seen.get(base) || 0) + 1;
    seen.set(base, occ);
    rec.branch = branch;
    rec.dedup_key = base + '|' + occ;
    records.push(rec);
  }
  return { records, flags };
}

// ---- subscriptions + retention ---------------------------------------------

function mkSub(r) {
  return {
    branch: r.branch, member: r.member, member_norm: r.member_norm, service: r.service,
    duration_months: r.duration_months, amount: Number(r.amount) || 0, is_installment: !!r.is_installment,
    start: r.txn_date, expiry: addMonths(r.txn_date, r.duration_months),
  };
}

// Collapse availment records into subscriptions: installments for the same
// member+service+duration become ONE subscription (earliest date, summed amount).
export function buildSubscriptions(records) {
  const subs = [];
  const inst = new Map();
  for (const r of records) {
    if (!r.txn_date) continue; // undated rows can't be placed in time
    if (r.is_installment) {
      const key = [r.branch || 'all', r.member_norm, r.service, r.duration_months].join('|');
      if (!inst.has(key)) inst.set(key, { ...r, amount: 0 });
      const g = inst.get(key);
      g.amount += Number(r.amount) || 0;
      if (r.txn_date < g.txn_date) g.txn_date = r.txn_date;
    } else {
      subs.push(mkSub(r));
    }
  }
  for (const g of inst.values()) subs.push(mkSub(g));
  return subs;
}

function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }
function monthKey(d) { return String(d).slice(0, 7); }

// Tag each subscription as new / renewal / upgrade / winback, and whether (for
// a sub that has come due) it was renewed. Mutates the sub objects.
export function tagSubscriptions(subs) {
  const byMember = new Map();
  for (const s of subs) {
    s.is_renewal = false; s.is_upgrade = false; s.is_winback = false; s.renewed = false;
    const k = (s.branch || 'all') + '|' + s.member_norm;
    if (!byMember.has(k)) byMember.set(k, []);
    byMember.get(k).push(s);
  }
  for (const arr of byMember.values()) {
    arr.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    for (let i = 0; i < arr.length; i++) {
      const prev = arr[i];
      for (let j = i + 1; j < arr.length; j++) {
        const nxt = arr[j];
        const gap = daysBetween(prev.expiry, nxt.start);
        if (gap < -GRACE_DAYS) continue;        // started well before prev expired — skip
        if (gap <= GRACE_DAYS) {                 // renewal of prev
          nxt.is_renewal = true;
          prev.renewed = true;
          prev.renewedBy = nxt;
          if (nxt.amount > prev.amount) nxt.is_upgrade = true;
        } else {
          nxt.is_winback = true;                 // returned after a gap
        }
        break;                                   // only the immediate next sub matters
      }
    }
  }
  return subs;
}

function blankCell() { return { count: 0, amount: 0, newCount: 0, renewalCount: 0, upgradeCount: 0 }; }
function blankDue() { return { due: 0, renewed: 0, upgrades: 0, churn: 0 }; }

// Full summary for the dashboard. branchesWanted lets the UI ask for a subset.
export function computeRetention(records, opts = {}) {
  const subs = tagSubscriptions(buildSubscriptions(records));

  const branches = new Set(), services = new Set(), months = new Set(), dueMonths = new Set();
  const subscribed = {}; // month -> branch -> service -> cell
  const due = {};        // dueMonth -> branch -> service -> dueCell

  const add = (obj, mo, br, svc, maker) => {
    obj[mo] = obj[mo] || {};
    obj[mo][br] = obj[mo][br] || {};
    obj[mo][br][svc] = obj[mo][br][svc] || maker();
    return obj[mo][br][svc];
  };

  for (const s of subs) {
    const br = s.branch || 'All';
    branches.add(br); services.add(s.service);
    const sm = monthKey(s.start); months.add(sm);
    const c = add(subscribed, sm, br, s.service, blankCell);
    c.count++; c.amount += s.amount;
    if (s.is_renewal) c.renewalCount++; else c.newCount++;
    if (s.is_upgrade) c.upgradeCount++;

    const dm = monthKey(s.expiry); dueMonths.add(dm);
    const d = add(due, dm, br, s.service, blankDue);
    d.due++;
    if (s.renewed) { d.renewed++; } else { d.churn++; }
    if (s.renewed && s.renewedBy && s.renewedBy.is_upgrade) d.upgrades++;
  }
  const sortArr = (set) => Array.from(set).sort();
  return {
    grace_days: GRACE_DAYS,
    branches: sortArr(branches),
    services: SERVICES.filter((s) => services.has(s)),
    months: sortArr(months),
    dueMonths: sortArr(dueMonths),
    subscribed,
    due,
    totals: {
      subscriptions: subs.length,
      members: new Set(subs.map((s) => (s.branch || 'all') + '|' + s.member_norm)).size,
    },
  };
}

// Convenience: roll a month/branch/service tree into branch totals for a month.
export function monthBranchTotals(tree, month, maker) {
  const out = {};
  const mo = tree[month] || {};
  for (const br of Object.keys(mo)) {
    const t = maker();
    for (const svc of Object.keys(mo[br])) {
      for (const k of Object.keys(mo[br][svc])) t[k] = (t[k] || 0) + mo[br][svc][k];
    }
    out[br] = t;
  }
  return out;
}
