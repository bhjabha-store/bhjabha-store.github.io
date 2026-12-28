-- ============================================================================
-- التقرير اليومي التلقائي + المدينة والمنطقة في رسائل المندوبين — متجر بحجابها
-- يُشغَّل مرة واحدة في Supabase: SQL Editor ← New query ← الصق الملف كله ← Run
-- آمن لإعادة التشغيل. يحتاج أن يكون store-orders.sql و telegram-retry.sql مُشغَّلين.
--
--   1) كل يوم الساعة 23:59 بتوقيت طرابلس يُرسل «تقرير اليوم» للمحادثات المعلَّمة
--      للتقرير (قروب «اشعارات متجر بحجابها» — شوف آخر الملف كيف تعلّمه).
--      الأرقام تحسبها المنظومة نفسها وتحفظها مع كل حفظ، فتُرسل حتى والمنظومة مقفولة.
--   2) رسائل المندوبين (عدم الاستلام / التسوية) فيها المدينة والمنطقة والعنوان.
-- ============================================================================

create extension if not exists pg_cron;

alter table private.telegram_chats add column if not exists daily_report boolean not null default false;

-- رسالة لمحادثات التقرير فقط (تمر بنفس صندوق الرسائل، فتُعاد تلقائياً لو فشلت)
create or replace function private.notify_telegram_daily(p_text text)
returns int
language plpgsql
security definer
set search_path = public, private, extensions
as $$
declare
  r record;
  v_id bigint;
  n int := 0;
begin
  if coalesce(p_text, '') = '' then return 0; end if;
  for r in select chat_id from private.telegram_chats where daily_report loop
    insert into private.telegram_outbox (chat_id, text) values (r.chat_id, left(p_text, 4000)) returning id into v_id;
    perform private.telegram_send(v_id);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- 1234.5 → 1,234.5 و 12 → 12
create or replace function private.num(p numeric)
returns text language sql immutable as $$
  select rtrim(to_char(round(coalesce(p, 0), 2), 'FM999,999,999,990.99'), '.');
$$;

create or replace function private.daily_report_text()
returns text
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  v_today date := (now() at time zone 'Africa/Tripoli')::date;
  s jsonb;
  v_is_today boolean;
  v_store_today int;
  v_store_open int;
  z numeric := 0;
  v_note text := '';
  d jsonb;
  v_exp numeric := 0;
  v_card numeric := 0;
begin
  select data::jsonb into d from app_state where id = 'main';
  s := d -> 'reportSnapshot';
  if s is null then
    return '📊 تقرير يوم ' || v_today || E'\n\n⚠ لا توجد بيانات للتقرير بعد — افتح المنظومة مرة واحدة بعد التحديث.';
  end if;
  v_is_today := (s ->> 'date') = v_today::text;
  if not v_is_today then
    -- لم تُفتح المنظومة ولم يُسجَّل شيء اليوم: أرقام اليوم صفر، والأرصدة والحالات من آخر حفظ
    s := s || jsonb_build_object('sold', 0, 'soldQty', 0, 'profit', 0, 'delivery', 0, 'expenses', 0, 'net', 0, 'newToday', 0);
    v_note := E'\nℹ لم تُسجَّل حركة في المنظومة اليوم — الأرصدة من آخر حفظ ('
              || to_char((s ->> 'at')::timestamptz at time zone 'Africa/Tripoli', 'YYYY-MM-DD HH24:MI') || ')';
  end if;
  -- مصروفات اليوم تنحسب من البيانات نفسها وقت التقرير (نفس قاعدة لوحة المؤشرات):
  -- كل مصروف في قسم «المصروفات» تاريخه اليوم، مهما كان الحساب (كاش، بطاقة، حوالات)، زائد عمولة البطاقة متاع اليوم
  select coalesce(sum(case when (e ->> 'amount') ~ '^-?[0-9.]+$' then (e ->> 'amount')::numeric else 0 end), 0)
    into v_exp
    from jsonb_array_elements(coalesce(d -> 'accounts' -> 'expenses' -> 'entries', '[]'::jsonb)) e
   where e ->> 'date' = v_today::text;
  select coalesce(sum(f), 0) into v_card from (
    select case when (i ->> 'cardFeeAmount') ~ '^-?[0-9.]+$' then (i ->> 'cardFeeAmount')::numeric else 0 end f
      from jsonb_array_elements(coalesce(d -> 'salesInvoices', '[]'::jsonb)) i
     where (i ->> 'cardFeeApplied')::boolean is true and i ->> 'date' = v_today::text
    union all
    select case when (i ->> 'cardFeeAmount') ~ '^-?[0-9.]+$' then (i ->> 'cardFeeAmount')::numeric else 0 end
      from jsonb_array_elements(coalesce(d -> 'pendingInvoices', '[]'::jsonb)) i
     where (i ->> 'cardFeeApplied')::boolean is true
       and coalesce(i ->> 'status', '') not in ('pending', 'shortage')
       and coalesce(nullif(i ->> 'resolvedDate', ''), i ->> 'date') = v_today::text
    union all
    select case when (p ->> 'fee') ~ '^-?[0-9.]+$' then (p ->> 'fee')::numeric else 0 end
      from jsonb_array_elements(coalesce(d -> 'pendingInvoices', '[]'::jsonb)) i,
           jsonb_array_elements(coalesce(i -> 'prepayments', '[]'::jsonb)) p
     where p ->> 'date' = v_today::text
  ) x where f > 0.0001;
  v_exp := round(v_exp + v_card, 2);
  if v_is_today then
    -- الأعداد والأرصدة من آخر حفظ في المنظومة: نكتبوا وقته باش يكون واضح
    v_note := E'\nℹ الأعداد والأرصدة من آخر حفظ في المنظومة ('
              || to_char((s ->> 'at')::timestamptz at time zone 'Africa/Tripoli', 'HH24:MI') || ')';
  end if;
  s := s || jsonb_build_object('expenses', v_exp,
         'net', round(coalesce((s ->> 'profit')::numeric, 0) + coalesce((s ->> 'delivery')::numeric, 0) - v_exp, 2));

  select count(*) filter (where (created_at at time zone 'Africa/Tripoli')::date = v_today),
         count(*) filter (where status = 'new')
    into v_store_today, v_store_open
    from customer_orders;

  return '📊 <b>تقرير يوم ' || v_today || E'</b>\n\n'
    || '💰 مبيعات اليوم المسوّاة: ' || num((s ->> 'sold')::numeric) || ' د.ل (' || num((s ->> 'soldQty')::numeric) || E' قطعة)\n'
    || '📈 أرباح المبيعات: ' || num((s ->> 'profit')::numeric) || E' د.ل\n'
    || '🛵 التوصيل: ' || num((s ->> 'delivery')::numeric) || E' د.ل\n'
    || '🧾 المصروفات: ' || num((s ->> 'expenses')::numeric) || E' د.ل\n'
    || '✅ <b>الصافي: ' || num((s ->> 'net')::numeric) || E' د.ل</b> (ربح + توصيل − مصروفات)\n\n'
    || '🆕 فواتير مبدئية جديدة اليوم: ' || num((s ->> 'newToday')::numeric) || E'\n'
    || '🛍 طلبات المتجر اليوم: ' || v_store_today || ' (بانتظار التأكيد: ' || v_store_open || E')\n'
    || '⏳ مبدئية: ' || num((s ->> 'pending')::numeric) || E'\n'
    || '🚚 قيد التسليم: ' || num((s ->> 'inDelivery')::numeric) || E'\n'
    || '📦 مسلّمة بانتظار التسوية: ' || num((s ->> 'delivered')::numeric) || E'\n\n'
    || '🏦 كاش: ' || num((s ->> 'cash')::numeric) || ' | بطاقة: ' || num((s ->> 'card')::numeric)
    || ' | حوالات: ' || num((s ->> 'transfers')::numeric) || E'\n'
    || '⚠ نواقص (0 أو 1): ' || num((s ->> 'shortages')::numeric)
    || v_note;
end;
$$;

create or replace function private.send_daily_report()
returns int
language sql
security definer
set search_path = public, private
as $$
  select private.notify_telegram_daily(private.daily_report_text());
$$;

revoke all on function private.notify_telegram_daily(text) from public, anon, authenticated;
revoke all on function private.num(numeric) from public, anon, authenticated;
revoke all on function private.daily_report_text() from public, anon, authenticated;
revoke all on function private.send_daily_report() from public, anon, authenticated;

-- 23:59 بتوقيت طرابلس = 21:59 بتوقيت UTC (ليبيا UTC+2 طول السنة؛ مجدول Supabase يعمل بـ UTC)
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'daily-report';
  perform cron.schedule('daily-report', '59 21 * * *', 'select private.send_daily_report()');
end $$;

-- ---------------------------------------------------------------- رسائل المندوبين
create or replace function private.courier_invoice(p_id text)
returns jsonb language sql stable security definer set search_path = public as $$
  select i from courier_invoices ci, jsonb_array_elements(coalesce(ci.data::jsonb -> 'invoices', '[]'::jsonb)) i
   where ci.id = 'main' and i ->> 'id' = p_id limit 1;
$$;

-- قناة الطلب واسم الزبونة (من بيانات المنظومة الخاصة، لا تُرسل لبوابة المندوبين)
create or replace function private.invoice_chat_line(p_id text)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((
    select '💬 ' || case i ->> 'channel'
                      when 'whatsapp' then 'واتساب' when 'messenger' then 'ماسنجر'
                      when 'instagram' then 'انستغرام' when 'tiktok' then 'تيك توك'
                      when 'store' then 'المتجر' when 'direct' then 'مباشر' else 'المحادثة' end
           || case when coalesce(trim(i ->> 'chatName'), '') <> '' then ': ' || private.h(trim(i ->> 'chatName')) else '' end
           || E'\n'
      from app_state a, jsonb_array_elements(coalesce(a.data::jsonb -> 'pendingInvoices', '[]'::jsonb)) i
     where a.id = 'main' and i ->> 'id' = p_id
       and (coalesce(i ->> 'channel', '') <> '' or coalesce(trim(i ->> 'chatName'), '') <> '')
     limit 1), '');
$$;

-- المدينة والمنطقة والعنوان لكل طلبية في رسائل المندوبين
create or replace function private.courier_place(p_inv jsonb)
returns text language sql immutable set search_path = public as $$
  select '🏙 المدينة: ' || private.h(case when p_inv ->> 'cityGroup' = 'tripoli' then 'طرابلس'
                                         else coalesce(nullif(trim(p_inv ->> 'otherCityName'), ''), '-') end) || E'\n'
      || '🏠 العنوان: ' || private.h(coalesce(nullif(trim(
           case when coalesce(trim(case when p_inv ->> 'cityGroup' = 'tripoli' then p_inv ->> 'zone' else p_inv ->> 'otherZone' end), '') = '' then p_inv ->> 'city'
                else trim(case when p_inv ->> 'cityGroup' = 'tripoli' then p_inv ->> 'zone' else p_inv ->> 'otherZone' end) || coalesce(' - ' || nullif(trim(p_inv ->> 'city'), ''), '') end), ''), '-')) || E'\n';
$$;

create or replace function private.notify_courier_return()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_inv jsonb;
begin
  if new.returned then
    v_inv := private.courier_invoice(new.invoice_id);
    perform private.notify_telegram(
      '🔴 <b>الفاتورة #' || coalesce(v_inv ->> 'number', '-') || E' — عدم استلام الزبون</b>\n'
      || '👤 المندوب: ' || private.h(coalesce(v_inv ->> 'courierName', '-')) || E'\n'
      || private.courier_place(v_inv)
      || private.invoice_chat_line(new.invoice_id)
      || '📝 السبب: ' || private.h(coalesce(new.delivery_fee_note, '')));
  end if;
  return new;
end;
$$;
drop trigger if exists courier_returns_notify on public.courier_returns;
create trigger courier_returns_notify after insert on public.courier_returns
  for each row execute function private.notify_courier_return();

create or replace function private.notify_courier_settlement()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_inv jsonb;
  v_orig numeric;
  v_sold numeric;
  v_paid numeric;
  v_label text;
begin
  if coalesce((new.settlement_data::jsonb ->> 'cancelled')::boolean, false) then return new; end if;
  v_inv := private.courier_invoice(new.invoice_id);
  select coalesce(sum((x ->> 'qty')::numeric), 0) into v_orig from jsonb_array_elements(coalesce(v_inv -> 'items', '[]'::jsonb)) x;
  select coalesce(sum((x ->> 'soldQty')::numeric), 0) into v_sold from jsonb_array_elements(coalesce(new.settlement_data::jsonb -> 'items', '[]'::jsonb)) x;
  select coalesce(sum((x ->> 'amount')::numeric), 0) into v_paid from jsonb_array_elements(coalesce(new.settlement_data::jsonb -> 'payments', '[]'::jsonb)) x;
  v_label := case when v_orig > 0 and v_sold = 0 then '🟠 <b>الفاتورة #%s — مرتجع بالكامل</b>'
                  when v_sold < v_orig then '🟡 <b>الفاتورة #%s — مرتجع جزئي</b>'
                  else '🟢 <b>الفاتورة #%s — تم التسليم بالكامل</b>' end;
  perform private.notify_telegram(
    format(v_label, coalesce(v_inv ->> 'number', '-')) || E'\n'
    || '👤 المندوب: ' || private.h(coalesce(v_inv ->> 'courierName', '-')) || E'\n'
    || private.courier_place(v_inv)
    || private.invoice_chat_line(new.invoice_id)
    || '💰 المبلغ المحصّل: ' || trim(to_char(v_paid, 'FM999999990.##')));
  return new;
end;
$$;
drop trigger if exists courier_settlements_notify on public.courier_settlements;
create trigger courier_settlements_notify after insert on public.courier_settlements
  for each row execute function private.notify_courier_settlement();

revoke all on function private.courier_invoice(text) from public, anon, authenticated;
revoke all on function private.courier_place(jsonb) from public, anon, authenticated;
revoke all on function private.invoice_chat_line(text) from public, anon, authenticated;
revoke all on function private.notify_courier_return() from public, anon, authenticated;
revoke all on function private.notify_courier_settlement() from public, anon, authenticated;

-- ============================================================================
-- بعد التشغيل (احذف -- من أول السطر):
--
-- 1) شوف المحادثات المسجّلة وأرقامها:
-- select chat_id, label, daily_report from private.telegram_chats;
--
-- 2) علّم قروب «اشعارات متجر بحجابها» للتقرير اليومي (حط رقم القروب اللي يبدا بـ -100):
-- update private.telegram_chats set daily_report = true where chat_id = '-1001234567890';
--
-- 3) تجربة: شوف نص التقرير بدون إرسال، ثم أرسله الآن للقروب:
-- select private.daily_report_text();
-- select private.send_daily_report();
-- ============================================================================
