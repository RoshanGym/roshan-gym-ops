import { supabaseAdmin } from '../../../lib/supabase';
import { requireSession } from '../../../lib/auth';
import { withApi, ok } from '../../../lib/api';

export const dynamic = 'force-dynamic';

const MANAGE_ROLES = ['Admin', 'Owner', 'Supervisor'];
function requireManage(session){
  if(!MANAGE_ROLES.includes(session.role)){
    const err = new Error('You do not have permission to manage suppliers.');
    err.status = 403; throw err;
  }
}
function slugKey(name){
  const base = String(name||'supplier').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,24) || 'supplier';
  return base + '-' + Math.random().toString(36).slice(2,7);
}

export const GET = withApi(async () => {
  requireSession();
  const db = supabaseAdmin();
  const { data, error } = await db.from('suppliers').select('*').order('name');
  if(error) throw error;
  return ok({ suppliers: data || [] });
});

export const POST = withApi(async (req) => {
  const session = requireSession();
  requireManage(session);
  const b = await req.json();
  const name = (b.name||'').trim();
  if(!name){ const err = new Error('Supplier name is required.'); err.status = 400; throw err; }
  const db = supabaseAdmin();
  const row = {
    key: slugKey(name), name,
    contact: (b.contact||'').trim(),
    phone: (b.phone||'').trim(),
    pay_to: (b.payTo||'').trim(),
    items: (b.items||'').trim(),
    active: true, created_by: session.name,
  };
  const { data, error } = await db.from('suppliers').insert(row).select('*').single();
  if(error) throw error;
  return ok({ supplier: data });
});

export const PUT = withApi(async (req) => {
  const session = requireSession();
  requireManage(session);
  const b = await req.json();
  const key = (b.key||'').trim();
  if(!key){ const err = new Error('Missing supplier key.'); err.status = 400; throw err; }
  const update = {};
  if(b.name != null) update.name = String(b.name).trim();
  if(b.contact != null) update.contact = String(b.contact).trim();
  if(b.phone != null) update.phone = String(b.phone).trim();
  if(b.payTo != null) update.pay_to = String(b.payTo).trim();
  if(b.items != null) update.items = String(b.items).trim();
  if(b.active != null) update.active = !!b.active;
  if(update.name === ''){ const err = new Error('Supplier name cannot be empty.'); err.status = 400; throw err; }
  const db = supabaseAdmin();
  const { data, error } = await db.from('suppliers').update(update).eq('key', key).select('*').single();
  if(error) throw error;
  return ok({ supplier: data });
});
