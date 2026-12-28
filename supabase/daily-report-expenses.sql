-- ============================================================================
-- التقرير اليومي: مصروفات اليوم تنحسب وقت التقرير — متجر بحجابها
-- يُشغَّل مرة واحدة في Supabase: SQL Editor ← New query ← الصق الملف كله ← Run
-- آمن لإعادة التشغيل. يحتاج أن يكون daily-report.sql مُشغَّل قبل.
--
-- قبل: «المصروفات» في التقرير كانت من نسخة الأرقام اللي تنحفظ مع كل حفظ، فلو المصروف
--      تسجّل بعد آخر نسخة، ولا النسخة ما كانتش متاع اليوم، يطلع صفر.
-- توا: التقرير يحسب مصروفات اليوم من البيانات نفسها الساعة 23:59 بنفس قاعدة لوحة المؤشرات:
--      كل مصروف تاريخه اليوم (كاش، بطاقة، حوالات) + عمولة البطاقة متاع اليوم. والصافي يتعاود حسابه.
-- ما يغيّرش أي بيانات، يقرا بس.
-- ============================================================================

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

revoke all on function private.daily_report_text() from public, anon, authenticated;
