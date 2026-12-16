-- ============================================================================
-- حماية بيانات بوابة المندوبين وتتبع الطلب — متجر بحجابها
-- يُشغَّل مرة واحدة في Supabase: SQL Editor ← New query ← الصق الملف كله ← Run
-- آمن لإعادة التشغيل (لا يحذف أي بيانات).
--
-- ما يفعله:
--   1) بوابة المندوبين لا تقرأ جدول courier_invoices مباشرة بعد الآن (كان يكشف
--      أرقام المندوبين السرية وبيانات كل الزبائن). بدلاً منه دالة courier_login
--      تتحقق من الرقم السري وتعيد طلبيات هذا المندوب فقط، دون أي أرقام سرية.
--   2) تسجيل التسوية وعدم الاستلام يمر عبر دالة courier_submit التي تتحقق أن
--      الفاتورة تخص المندوب صاحب الرقم السري.
--   3) محاولات الرقم السري الخاطئة محدودة: 10 محاولات لكل عنوان IP كل 15 دقيقة.
--   4) تتبع الطلب يمر عبر دالة track_orders التي تعيد التاريخ والحالة والكميات
--      فقط، دون العنوان أو الملاحظات أو الرقم الثاني.
--   5) سحب صلاحيات الزائر المجهول (anon) من الجداول الحساسة. المنظومة لا تتأثر
--      لأنها تعمل بحساب المدير المسجَّل (authenticated).
-- ============================================================================

-- سجل المحاولات الخاطئة للرقم السري (لا يصل إليه الزائر مباشرة)
create table if not exists public.courier_login_failures (
  id bigserial primary key,
  ip text not null default 'unknown',
  at timestamptz not null default now()
);
create index if not exists courier_login_failures_ip_at on public.courier_login_failures (ip, at);
alter table public.courier_login_failures enable row level security;
revoke all on public.courier_login_failures from anon, authenticated;

-- دالة داخلية: تعيد اسم المندوب صاحب الرقم السري، أو null إن كان خاطئاً
create or replace function public._courier_rep_name(p_pin text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ip text;
  v_fails int;
  v_name text;
begin
  v_ip := coalesce(
    split_part(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', ',', 1),
    'unknown');
  v_ip := coalesce(nullif(trim(v_ip), ''), 'unknown');

  delete from courier_login_failures where at < now() - interval '1 day';
  select count(*) into v_fails from courier_login_failures
   where ip = v_ip and at > now() - interval '15 minutes';
  if v_fails >= 10 then
    raise exception 'محاولات كثيرة خاطئة. انتظر 15 دقيقة ثم حاول مجدداً.' using errcode = 'P0001';
  end if;

  if coalesce(trim(p_pin), '') <> '' then
    select r ->> 'name' into v_name
      from courier_invoices ci,
           jsonb_array_elements(coalesce(ci.data::jsonb -> 'reps', '[]'::jsonb)) r
     where ci.id = 'main' and r ->> 'pin' = trim(p_pin)
     limit 1;
  end if;

  if v_name is null then
    insert into courier_login_failures (ip) values (v_ip);
  end if;
  return v_name;
end;
$$;
revoke all on function public._courier_rep_name(text) from public, anon, authenticated;

-- دخول المندوب: يعيد {name, invoices} أو null إن كان الرقم السري خاطئاً
create or replace function public.courier_login(p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
  v_invoices jsonb;
begin
  v_name := _courier_rep_name(p_pin);
  if v_name is null then
    return null;
  end if;
  select coalesce(jsonb_agg(i), '[]'::jsonb) into v_invoices
    from courier_invoices ci,
         jsonb_array_elements(coalesce(ci.data::jsonb -> 'invoices', '[]'::jsonb)) i
   where ci.id = 'main'
     and i ->> 'courierType' = 'rep'
     and i ->> 'courierName' = v_name;
  return jsonb_build_object('name', v_name, 'invoices', coalesce(v_invoices, '[]'::jsonb));
end;
$$;
revoke all on function public.courier_login(text) from public;
grant execute on function public.courier_login(text) to anon, authenticated;

-- إرسال من المندوب: p_kind = 'return' (عدم استلام/تراجع) أو 'settlement' (تسوية/إلغاء تسوية)
-- يعيد 'ok' أو 'bad_pin' أو 'not_yours' (لا يرمي خطأ عند الرقم الخاطئ حتى تُحسب المحاولة)
drop function if exists public.courier_submit(text, text, text, text, jsonb);
create or replace function public.courier_submit(p_pin text, p_kind text, p_id text, p_invoice_id text, p_payload jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  v_name := _courier_rep_name(p_pin);
  if v_name is null then
    return 'bad_pin';
  end if;
  if not exists (
    select 1
      from courier_invoices ci,
           jsonb_array_elements(coalesce(ci.data::jsonb -> 'invoices', '[]'::jsonb)) i
     where ci.id = 'main'
       and i ->> 'id' = p_invoice_id
       and i ->> 'courierType' = 'rep'
       and i ->> 'courierName' = v_name
  ) then
    return 'not_yours';
  end if;

  if p_kind = 'return' then
    insert into courier_returns (id, invoice_id, returned, delivery_fee_note)
    values (p_id, p_invoice_id, coalesce((p_payload ->> 'returned')::boolean, false), coalesce(p_payload ->> 'note', ''));
  elsif p_kind = 'settlement' then
    insert into courier_settlements (id, invoice_id, settlement_data, status)
    values (p_id, p_invoice_id, p_payload, 'new');
  else
    raise exception 'نوع غير معروف' using errcode = 'P0001';
  end if;
  return 'ok';
end;
$$;
revoke all on function public.courier_submit(text, text, text, text, jsonb) from public;
grant execute on function public.courier_submit(text, text, text, text, jsonb) to anon, authenticated;

-- تتبع الطلب: التاريخ والحالة والكميات والأسعار فقط
create or replace function public.track_orders(p_phone text)
returns table (created_at timestamptz, status text, items jsonb)
language sql
security definer
set search_path = public
as $$
  select o.created_at::timestamptz,
         o.status::text,
         coalesce((select jsonb_agg(jsonb_build_object('qty', it -> 'qty', 'price', it -> 'price'))
                     from jsonb_array_elements(coalesce(o.order_data::jsonb -> 'items', '[]'::jsonb)) it),
                  '[]'::jsonb)
    from customer_orders o
   where coalesce(trim(p_phone), '') <> ''
     and o.order_data::jsonb ->> 'phone1' = trim(p_phone)
   order by o.created_at desc
   limit 20;
$$;
revoke all on function public.track_orders(text) from public;
grant execute on function public.track_orders(text) to anon, authenticated;

-- سحب صلاحيات الزائر المجهول من الجداول الحساسة
revoke all on public.courier_invoices from anon;
revoke all on public.courier_returns from anon;
revoke all on public.courier_settlements from anon;
revoke all on public.app_state from anon;
revoke all on public.state_backups from anon;
-- الزبون يرسل الطلب فقط، ولا يقرأ الطلبات أو يعدّلها
revoke select, update, delete, truncate on public.customer_orders from anon;
-- الزبون يقرأ الكتالوج فقط
revoke insert, update, delete, truncate on public.public_catalog from anon;

-- تحديث ذاكرة واجهة Supabase بالدوال الجديدة
notify pgrst, 'reload schema';
