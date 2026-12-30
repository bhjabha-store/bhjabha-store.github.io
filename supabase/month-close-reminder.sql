-- ============================================================================
-- تذكير تثبيت الأرباح الشهرية في تيليجرام — متجر بحجابها
-- يُشغَّل مرة واحدة في Supabase: SQL Editor ← New query ← الصق الملف كله ← Run
-- آمن لإعادة التشغيل. يحتاج أن يكون telegram-retry.sql و daily-report.sql مُشغَّلين.
-- لا يمس التوكن ولا أرقام المحادثات ولا بيانات المنظومة (يقرأ بس).
--
-- التذكير يمشي لنفس قروب التقرير اليومي («اشعارات متجر بحجابها»):
--   1) آخر يوم في الشهر الساعة 10 بالليل بتوقيت طرابلس
--   2) آخر يوم في الشهر الساعة 11 بالليل
--   3) يوم 1 في الشهر الجديد الساعة 12 الظهر — على الشهر اللي فات
-- كل تذكير يتبعت بس لو الشهر مازال ما تثبّتش، وفيه فواتير.
-- لو ثبّتت الشهر قبلها، ما يجيكش شي.
-- ============================================================================

create extension if not exists pg_cron;

-- p_kind: 'last10' أو 'last11' (آخر يوم في الشهر) أو 'first' (يوم 1 الظهر)
create or replace function private.month_close_reminder(p_kind text)
returns int
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_today date := (now() at time zone 'Africa/Tripoli')::date;
  v_month date;
  v_key text;
  v_name text;
  d jsonb;
  v_has boolean;
  v_text text;
  v_names text[] := array['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
begin
  if p_kind in ('last10', 'last11') then
    -- الجدول يشتغل كل يوم: نكملوا بس لو بكرة يوم 1 (يعني اليوم آخر يوم في الشهر)
    if extract(day from v_today + 1) <> 1 then return 0; end if;
    v_month := date_trunc('month', v_today)::date;
  elsif p_kind = 'first' then
    v_month := (date_trunc('month', v_today) - interval '1 month')::date;
  else
    return 0;
  end if;

  v_key := to_char(v_month, 'YYYY-MM');
  v_name := v_names[extract(month from v_month)::int] || ' ' || extract(year from v_month)::int;

  select data::jsonb into d from app_state where id = 'main';
  if d is null then return 0; end if;
  -- الشهر متثبّت: ما نبعتوش شي
  if (d -> 'closedMonths') ? v_key then return 0; end if;
  -- شهر بدون فواتير ما ينفعش يتثبّت أصلاً: ما نبعتوش شي
  select exists (
      select 1 from jsonb_array_elements(coalesce(d -> 'salesInvoices', '[]'::jsonb)) i
       where left(i ->> 'date', 7) = v_key)
    or exists (
      select 1 from jsonb_array_elements(coalesce(d -> 'pendingInvoices', '[]'::jsonb)) i
       where coalesce(i ->> 'status', '') not in ('pending', 'shortage')
         and left(coalesce(nullif(i ->> 'resolvedDate', ''), i ->> 'date'), 7) = v_key)
    into v_has;
  if not v_has then return 0; end if;

  v_text := case p_kind
    when 'last10' then '🔒 <b>تذكير: اليوم آخر يوم في شهر ' || v_name || E'</b>\n'
                    || 'ثبّت أرباح الشهر من المنظومة: الأرباح الشهرية ← 🔒 تثبيت الشهر.'
    when 'last11' then '🔒 <b>تذكير ثاني: شهر ' || v_name || E' مازال ما تثبّتش</b>\n'
                    || 'ثبّت أرباح الشهر قبل نص الليل: الأرباح الشهرية ← 🔒 تثبيت الشهر.'
    else '⚠ <b>شهر ' || v_name || E' خلص وأرباحه مازالت ما تثبّتتش</b>\n'
         || 'ثبّته من المنظومة: الأرباح الشهرية ← 🔒 تثبيت الشهر.'
  end;
  return private.notify_telegram_daily(v_text);
end;
$$;

revoke all on function private.month_close_reminder(text) from public, anon, authenticated;

-- مجدول Supabase يعمل بتوقيت UTC، وليبيا UTC+2 طول السنة:
--   10 بالليل طرابلس = 20:00 UTC، و11 بالليل = 21:00 UTC، و12 الظهر = 10:00 UTC
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('month-close-last10', 'month-close-last11', 'month-close-first');
  perform cron.schedule('month-close-last10', '0 20 * * *',  $c$select private.month_close_reminder('last10')$c$);
  perform cron.schedule('month-close-last11', '0 21 * * *',  $c$select private.month_close_reminder('last11')$c$);
  perform cron.schedule('month-close-first',  '0 10 1 * *', $c$select private.month_close_reminder('first')$c$);
end $$;

-- ============================================================================
-- بعد التشغيل (اختياري، احذف -- من أول السطر):
--
-- 1) تأكد إن الجداول الثلاثة موجودة:
-- select jobname, schedule from cron.job where jobname like 'month-close%';
--
-- 2) تجربة الآن: يبعت رسالة يوم 1 على الشهر اللي فات (لو مازال ما تثبّتش).
--    يرجع 1 لو تبعتت، و0 لو الشهر متثبّت أو ما فيهوش فواتير:
-- select private.month_close_reminder('first');
--
-- 3) لإيقاف التذكير نهائياً:
-- select cron.unschedule(jobid) from cron.job where jobname like 'month-close%';
-- ============================================================================
