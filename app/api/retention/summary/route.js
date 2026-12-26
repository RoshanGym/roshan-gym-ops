import { supabaseAdmin } from '../../../../lib/supabase';
import { requireSession } from '../../../../lib/auth';
import { withApi, ok } from '../../../../lib/api';
import { computeRetention } from '../../../../lib/retention';

export const dynamic = 'force-dynamic';

// Returns the full retention summary (subscribed / due / renewed / upgrades,
// per month / branch / service) computed from the stored availments.
export const GET = withApi(async () => {
  requireSession();
  const db = supabaseAdmin();

  // Page through all rows (Supabase caps a single select at 1000).
  const records = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('availments')
      .select('branch, member, member_norm, service, plan_raw, duration_months, is_installment, amount, txn_date, date_flag')
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    records.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }

  const summary = computeRetention(records);
  // A few counts the dashboard shows up top.
  const dataFlags = records.reduce((acc, r) => {
    acc[r.date_flag] = (acc[r.date_flag] || 0) + 1;
    return acc;
  }, {});

  return ok({ ...summary, rowCount: records.length, dataFlags });
});
