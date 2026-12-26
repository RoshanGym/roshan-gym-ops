import { supabaseAdmin } from '../../../../lib/supabase';
import { requireSession, tierFor } from '../../../../lib/auth';
import { withApi, ok } from '../../../../lib/api';
import { parseImport } from '../../../../lib/retention';

export const dynamic = 'force-dynamic';

// Receives the rows the browser read out of a Gears "Sales Module Report"
// export, for ONE branch (the branch is chosen by which Import button was used —
// the export itself carries no branch). Parses, decodes November dates, tags
// installments, and stores into `availments`. Re-importing the same file is a
// no-op thanks to the per-row dedup_key.
export const POST = withApi(async (req) => {
  const session = requireSession();
  if (session.role !== 'Admin' && tierFor(session.role) !== 'SuperAdmin') {
    const err = new Error('Only Admin or Super Admin accounts can import availments.');
    err.status = 403;
    throw err;
  }

  const { branch, rows } = await req.json();
  if (branch !== 'Manila' && branch !== 'Malabon') {
    const err = new Error('Pick a branch (Manila or Malabon) for this import.');
    err.status = 400;
    throw err;
  }
  if (!Array.isArray(rows) || !rows.length) {
    const err = new Error('No rows to import.');
    err.status = 400;
    throw err;
  }

  const { records, flags } = parseImport(rows, branch);
  if (!records.length) {
    const err = new Error('No subscription rows found in that file. Is it the Gears "Sales Module Report" export?');
    err.status = 400;
    throw err;
  }

  const batch = `retention-${branch}-${Date.now()}`;
  const payload = records.map((r) => ({
    branch: r.branch,
    member: r.member,
    member_norm: r.member_norm,
    service: r.service,
    plan_raw: r.plan_raw,
    duration_months: r.duration_months,
    is_installment: r.is_installment,
    amount: r.amount,
    txn_date: r.txn_date,
    date_flag: r.date_flag,
    dedup_key: r.dedup_key,
    import_batch: batch,
    source: 'gears-availments',
    created_by: session.name,
  }));

  const db = supabaseAdmin();
  let inserted = 0;
  for (let i = 0; i < payload.length; i += 500) {
    const chunk = payload.slice(i, i + 500);
    const { data, error } = await db
      .from('availments')
      .upsert(chunk, { onConflict: 'dedup_key', ignoreDuplicates: true })
      .select('id');
    if (error) throw error;
    inserted += (data || []).length;
  }

  return ok({
    branch,
    batch,
    received: rows.length,
    parsed: records.length,
    inserted,
    duplicatesIgnored: records.length - inserted,
    flags,
  });
});
