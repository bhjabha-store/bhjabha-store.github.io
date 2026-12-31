-- ============================================================================
-- التقرير اليومي وتقرير الشهر صورة في تيليجرام — متجر بحجابها
-- يُشغَّل مرة واحدة في Supabase: SQL Editor ← New query ← الصق الملف كله ← Run
-- آمن لإعادة التشغيل. يحتاج أن يكون telegram-retry.sql و daily-report.sql مُشغَّلين،
-- وأن تكون دالة report-image منشورة (supabase/functions/report-image/index.ts).
-- لا يمس التوكن ولا أرقام المحادثات ولا بيانات المنظومة (يقرأ بس).
--
--   1) التقرير اليومي (23:59 بتوقيت طرابلس): يتحفظ في جدول، والدالة report-image ترسمه
--      صورة جدول وتبعته للقروب. لو الصورة ما وصلتش خلال 4 دقايق، يتبعت النص زي قبل.
--   2) تقرير الشهر: أول ما تثبّت شهر في المنظومة، تتبعت صورة فيها أرقام الشهر والرسومات
--      لنفس القروب. ولو الصورة فشلت، يتبعت ملخص نص.
-- ============================================================================

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- كل تقرير صورة يتسجّل هنا (يومي أو شهري)، والدالة تاخذه من هنا
create table if not exists private.report_image_runs (
  id bigserial primary key,
  kind text not null,                       -- daily | month
  label text,                               -- اليوم أو الشهر (YYYY-MM)
  data jsonb not null,
  fallback_text text,
  status text not null default 'pending',   -- pending | sending | sent | failed | fallback
  request_id bigint,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists report_image_runs_open on private.report_image_runs (status) where status in ('pending', 'sending', 'failed');
revoke all on private.report_image_runs from public, anon, authenticated;

-- نطلب من الدالة report-image ترسم التقرير وتبعته. الدالة تقبل بس تقرير معلّق وجديد (أقل من 3 دقايق)،
-- فما حد يقدر يستعملها يبعت حاجة من عنده. المفتاح هنا هو المفتاح العلني نفسه اللي في صفحة المتجر.
create or replace function private.report_image_request(p_id bigint)
returns void
language plpgsql
security definer
set search_path = public, private, extensions
as $$
declare
  v_req bigint;
begin
  v_req := net.http_post(
    url := 'https://wgodzednsugquxfnhqiw.supabase.co/functions/v1/report-image',
    body := jsonb_build_object('run_id', p_id),
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'apikey', 'sb_publishable_Ae_4_ZfZDnwtgGWuJ17B3g_a_CP34UZ'),
    timeout_milliseconds := 60000
  );
  update private.report_image_runs set request_id = v_req where id = p_id;
exception when others then
  update private.report_image_runs set error = sqlerrm where id = p_id;
end;
$$;

-- ---------------------------------------------------------------- التقرير اليومي
-- أرقام التقرير كلها (للصورة وللنص): من آخر حفظ في المنظومة، والمصروفات وطلبات المتجر تنحسب الساعة 23:59
create or replace function private.daily_report_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  v_today date := (now() at time zone 'Africa/Tripoli')::date;
  v_mkey text := to_char(v_today, 'YYYY-MM');
  v_prevkey text := to_char(v_today - interval '1 month', 'YYYY-MM');
  d jsonb;
  s jsonb;
  v_snap_month text;
  v_is_today boolean;
  v_exp numeric := 0;
  v_card numeric := 0;
  v_store_today int;
  v_store_open int;
  v_note text;
begin
  select data::jsonb into d from app_state where id = 'main';
  s := d -> 'reportSnapshot';
  if s is null then return null; end if;
  v_is_today := (s ->> 'date') = v_today::text;
  if not v_is_today then
    -- ما تسجّل شي اليوم: أرقام اليوم صفر، والأرصدة والحالات من آخر حفظ
    s := s || jsonb_build_object('sold', 0, 'soldQty', 0, 'soldOrders', 0, 'profit', 0, 'delivery', 0,
                                 'newToday', 0, 'returnsToday', 0, 'returnsValue', 0, 'cancelledToday', 0);
    v_note := 'ما تسجّلتش حركة في المنظومة اليوم. الأرصدة من آخر حفظ ('
              || to_char((s ->> 'at')::timestamptz at time zone 'Africa/Tripoli', 'YYYY-MM-DD HH24:MI') || ')';
  else
    v_note := 'الأعداد والأرصدة من آخر حفظ في المنظومة ('
              || to_char((s ->> 'at')::timestamptz at time zone 'Africa/Tripoli', 'HH24:MI') || ')';
  end if;
  -- آخر حفظ من شهر قبل: ربح الشهر لتوا صفر، وربحه يولّي ربح الشهر اللي فات
  v_snap_month := coalesce(s ->> 'month', left(s ->> 'date', 7));
  if v_snap_month is distinct from v_mkey then
    s := s || jsonb_build_object('monthProfit', 0,
           'lastMonthProfit', case when v_snap_month = v_prevkey then coalesce((s ->> 'monthProfit')::numeric, 0) else 0 end);
  end if;
  -- مصروفات اليوم (نفس قاعدة لوحة المؤشرات): كل مصروف تاريخه اليوم + عمولة البطاقة متاع اليوم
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
  s := s || jsonb_build_object('expenses', v_exp,
         'net', round(coalesce((s ->> 'profit')::numeric, 0) + coalesce((s ->> 'delivery')::numeric, 0) - v_exp, 2));

  select count(*) filter (where (created_at at time zone 'Africa/Tripoli')::date = v_today),
         count(*) filter (where status = 'new')
    into v_store_today, v_store_open
    from customer_orders;

  return s || jsonb_build_object(
    'date', v_today::text,
    'time', to_char(now() at time zone 'Africa/Tripoli', 'HH24:MI'),
    'monthDays', extract(day from v_today)::int,
    'storeToday', v_store_today, 'storeOpen', v_store_open,
    'note', v_note);
end;
$$;

-- النص (يتبعت لو الصورة فشلت، وتقدر تشوفه بـ select private.daily_report_text();)
create or replace function private.daily_report_text()
returns text
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  s jsonb := private.daily_report_data();
  v_today date := (now() at time zone 'Africa/Tripoli')::date;
  v_couriers text := '';
  c jsonb;
  v_avg numeric;
begin
  if s is null then
    return '📊 تقرير يوم ' || v_today || E'\n\n⚠ لا توجد بيانات للتقرير بعد — افتح المنظومة مرة واحدة بعد التحديث.';
  end if;
  for c in select * from jsonb_array_elements(coalesce(s -> 'couriers', '[]'::jsonb)) loop
    v_couriers := v_couriers || '   • ' || private.h(coalesce(c ->> 'name', '-')) || ': ' || num((c ->> 'amount')::numeric)
                  || ' د.ل (' || num((c ->> 'count')::numeric) || E')\n';
  end loop;
  v_avg := coalesce((s ->> 'monthProfit')::numeric, 0) / greatest(1, coalesce((s ->> 'monthDays')::int, 1));
  return '📊 <b>تقرير يوم ' || v_today || E'</b>\n\n'
    || '💰 مبيعات اليوم المسوّاة: ' || num((s ->> 'sold')::numeric) || ' د.ل (' || num((s ->> 'soldQty')::numeric) || E' قطعة)\n'
    || '🧾 الطلبيات المسوّاة اليوم: ' || num((s ->> 'soldOrders')::numeric) || E'\n'
    || '📈 أرباح المبيعات: ' || num((s ->> 'profit')::numeric) || E' د.ل\n'
    || '🛵 التوصيل: ' || num((s ->> 'delivery')::numeric) || E' د.ل\n'
    || '🧾 المصروفات: ' || num((s ->> 'expenses')::numeric) || E' د.ل\n'
    || '✅ <b>الصافي: ' || num((s ->> 'net')::numeric) || E' د.ل</b> (ربح + توصيل − مصروفات)\n\n'
    || '🆕 فواتير مبدئية جديدة اليوم: ' || num((s ->> 'newToday')::numeric) || E'\n'
    || '🛍 طلبات المتجر اليوم: ' || num((s ->> 'storeToday')::numeric) || ' (بانتظار التأكيد: ' || num((s ->> 'storeOpen')::numeric) || E')\n'
    || '⏳ مبدئية: ' || num((s ->> 'pending')::numeric) || E'\n'
    || '🚚 قيد التسليم: ' || num((s ->> 'inDelivery')::numeric) || E'\n'
    || '📦 مسلّمة بانتظار التسوية: ' || num((s ->> 'delivered')::numeric) || E'\n'
    || '↩ مرتجعات اليوم: ' || num((s ->> 'returnsToday')::numeric) || ' (قيمتها ' || num((s ->> 'returnsValue')::numeric) || E' د.ل)\n'
    || '❌ ملغاة اليوم: ' || num((s ->> 'cancelledToday')::numeric) || E'\n'
    || '⚠ نواقص (0 أو 1): ' || num((s ->> 'shortages')::numeric) || E'\n\n'
    || '📅 أرباح المبيعات للشهر لتوا: ' || num((s ->> 'monthProfit')::numeric) || ' د.ل (الشهر اللي فات: ' || num((s ->> 'lastMonthProfit')::numeric) || E')\n'
    || '📐 معدل الربح اليومي: ' || num(v_avg) || ' د.ل — ربح اليوم '
    || case when coalesce((s ->> 'profit')::numeric, 0) >= v_avg then 'فوق' else 'تحت' end || E' المعدل\n\n'
    || case when v_couriers <> '' then E'🛵 كاش عند المندوبين ما تسوّاش:\n' || v_couriers || E'\n' else '' end
    || '🏦 كاش: ' || num((s ->> 'cash')::numeric) || ' | بطاقة: ' || num((s ->> 'card')::numeric)
    || ' | حوالات: ' || num((s ->> 'transfers')::numeric) || E'\n'
    || case when s -> 'usd' is not null and jsonb_typeof(s -> 'usd') = 'object' then
         '💵 دولار: كاش ' || num((s -> 'usd' ->> 'cash')::numeric) || ' | بطاقة ' || num((s -> 'usd' ->> 'card')::numeric)
         || ' | ميتا ' || num((s -> 'usd' ->> 'meta')::numeric) || E'\n' else '' end
    || E'\nℹ ' || coalesce(s ->> 'note', '');
end;
$$;

-- 23:59: نسجّلوا التقرير ونطلبوا الصورة. لو ما فيش قروب معلّم للتقرير، ما يصير شي
create or replace function private.send_daily_report()
returns int
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_data jsonb;
  v_id bigint;
begin
  if not exists (select 1 from private.telegram_chats where daily_report) then return 0; end if;
  v_data := private.daily_report_data();
  if v_data is null then
    return private.notify_telegram_daily(private.daily_report_text());
  end if;
  insert into private.report_image_runs (kind, label, data, fallback_text)
  values ('daily', v_data ->> 'date', v_data, private.daily_report_text())
  returning id into v_id;
  perform private.report_image_request(v_id);
  return 1;
end;
$$;

-- ---------------------------------------------------------------- تقرير الشهر
create or replace function private.month_report_text(p_month text, r jsonb)
returns text
language plpgsql
immutable
set search_path = public, private
as $$
declare
  v_names text[] := array['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
  v_name text := v_names[split_part(p_month, '-', 2)::int] || ' ' || split_part(p_month, '-', 1);
begin
  return '📅 <b>تقرير شهر ' || v_name || E'</b> (متثبّت)\n\n'
    || '📈 أرباح المبيعات: ' || num((r ->> 'profit')::numeric) || E' د.ل\n'
    || '💰 المبيعات: ' || num((r ->> 'sales')::numeric) || ' د.ل (' || num((r ->> 'qty')::numeric) || E' قطعة)\n'
    || '🛵 التوصيل: ' || num((r ->> 'delivery')::numeric) || E' د.ل\n'
    || '🧾 المصروفات: ' || num((r ->> 'expenses')::numeric) || E' د.ل\n'
    || '✅ <b>الصافي: ' || num(coalesce((r ->> 'net')::numeric,
         coalesce((r ->> 'profit')::numeric, 0) + coalesce((r ->> 'delivery')::numeric, 0) - coalesce((r ->> 'expenses')::numeric, 0))) || ' د.ل</b>';
end;
$$;

-- أول ما يظهر شهر جديد في «الأشهر المثبّتة» (closedMonths)، نسجّلوا تقريره ونطلبوا الصورة.
-- أي خطأ هنا ما يوقفش حفظ المنظومة أبداً.
create or replace function private.on_month_closed()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_new jsonb;
  v_old jsonb;
  k text;
  r jsonb;
  v_id bigint;
begin
  v_new := coalesce(new.data::jsonb -> 'closedMonths', '{}'::jsonb);
  if v_new = '{}'::jsonb then return new; end if;
  v_old := coalesce(old.data::jsonb -> 'closedMonths', '{}'::jsonb);
  if v_new = v_old then return new; end if;
  if not exists (select 1 from private.telegram_chats where daily_report) then return new; end if;
  for k in select jsonb_object_keys(v_new) loop
    continue when v_old ? k;
    -- بس الشهر اللي تثبّت توا (مش شهر رجع من نسخة احتياطية مثلاً)
    continue when coalesce((v_new -> k ->> 'closedAt')::timestamptz, 'epoch'::timestamptz) < now() - interval '15 minutes';
    -- نفس الشهر تبعت قبل شوية (تثبيت وفك وتثبيت بسرعة): ما نعاودوش
    continue when exists (select 1 from private.report_image_runs
                           where kind = 'month' and label = k and created_at > now() - interval '10 minutes');
    r := v_new -> k -> 'report';
    if r is null then
      -- شهر تثبّت من نسخة قديمة من المنظومة (بدون أرقام الصورة): الأرقام الأساسية بس
      r := coalesce(v_new -> k -> 'data', '{}'::jsonb) - 'byCategory' || jsonb_build_object('month', k);
    end if;
    insert into private.report_image_runs (kind, label, data, fallback_text)
    values ('month', k, r, private.month_report_text(k, r))
    returning id into v_id;
    perform private.report_image_request(v_id);
  end loop;
  return new;
exception when others then
  raise warning 'month report failed: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists app_state_month_closed on public.app_state;
create trigger app_state_month_closed after update of data on public.app_state
  for each row when (new.id = 'main') execute function private.on_month_closed();

-- ---------------------------------------------------------------- الاحتياط
-- كل دقيقة: أي تقرير صورته ما وصلتش خلال 4 دقايق، يتبعت نصه للقروب (مرة وحدة بس)
create or replace function private.report_image_fallback()
returns int
language plpgsql
security definer
set search_path = public, private
as $$
declare
  r record;
  n int := 0;
begin
  for r in select * from private.report_image_runs
            where status in ('pending', 'sending', 'failed')
              and created_at < now() - interval '4 minutes'
              and created_at > now() - interval '6 hours'
            order by id
            for update skip locked loop
    update private.report_image_runs
       set status = 'fallback', finished_at = now(),
           error = coalesce(error, case when r.status = 'pending' then 'image function did not answer' else 'image not sent' end)
     where id = r.id;
    perform private.notify_telegram_daily(r.fallback_text);
    n := n + 1;
  end loop;
  -- تنظيف: حذف التقارير الأقدم من 60 يوم
  delete from private.report_image_runs where created_at < now() - interval '60 days';
  return n;
end;
$$;

revoke all on function private.report_image_request(bigint) from public, anon, authenticated;
revoke all on function private.daily_report_data() from public, anon, authenticated;
revoke all on function private.daily_report_text() from public, anon, authenticated;
revoke all on function private.send_daily_report() from public, anon, authenticated;
revoke all on function private.month_report_text(text, jsonb) from public, anon, authenticated;
revoke all on function private.on_month_closed() from public, anon, authenticated;
revoke all on function private.report_image_fallback() from public, anon, authenticated;

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'report-image-fallback';
  perform cron.schedule('report-image-fallback', '* * * * *', 'select private.report_image_fallback()');
end $$;

-- ============================================================================
-- تجربة بعد التشغيل (احذف -- من أول السطر):
--   ابعت تقرير اليوم توا للقروب (صورة):   select private.send_daily_report();
--   شوف حالة آخر التقارير:                select id, kind, label, status, error, created_at from private.report_image_runs order by id desc limit 5;
--   (status = sent يعني الصورة وصلت. fallback يعني الصورة فشلت وتبعت النص بدالها.)
-- ============================================================================
