-- ============================================================================
-- تقرير السنة PDF في تيليجرام — متجر بحجابها
-- يُشغَّل مرة واحدة في Supabase: SQL Editor ← New query ← الصق الملف كله ← Run
-- آمن لإعادة التشغيل. يحتاج report-images.sql يكون مُشغَّل قبل، ودالة report-image منشورة بآخر نسخة.
-- لا يمس التوكن ولا أرقام المحادثات ولا بيانات المنظومة (يقرأ بس).
--
--   أول ما تثبّت شهر ديسمبر في المنظومة (أو تضغط «📄 ابعت تقرير سنة …» في الأرباح الشهرية)،
--   المنظومة تحفظ أرقام السنة في yearReportRequest، وهنا نسجّلوها ونطلبوا من report-image
--   ترسمها 4 صفحات وتبعتها PDF لقروب التقارير. لو الـ PDF فشل، يتبعت ملخص نص بعد 4 دقايق.
-- ============================================================================

create or replace function private.year_report_text(r jsonb)
returns text
language plpgsql
immutable
set search_path = public, private
as $$
declare
  t jsonb := coalesce(r -> 'totals', '{}'::jsonb);
  v_net numeric := coalesce((t ->> 'net')::numeric, 0);
begin
  return '🗓️ <b>تقرير سنة ' || coalesce(r ->> 'year', '') || E'</b>\n\n'
    || case when v_net >= 0 then '✅ السنة ربحانة' else '🔻 السنة خسرانة' end || E'\n'
    || '📈 أرباح المبيعات: ' || num((t ->> 'profit')::numeric) || E' د.ل\n'
    || '💰 المبيعات: ' || num((t ->> 'sales')::numeric) || ' د.ل (' || num((t ->> 'qty')::numeric) || E' قطعة)\n'
    || '🛵 التوصيل: ' || num((t ->> 'delivery')::numeric) || E' د.ل\n'
    || '🧾 المصروفات: ' || num((t ->> 'expenses')::numeric) || E' د.ل\n'
    || '<b>الصافي: ' || num(v_net) || E' د.ل</b>\n'
    || '💸 المسحوبات: ' || num((t ->> 'withdrawn')::numeric) || ' د.ل | المسدد: ' || num((t ->> 'repaid')::numeric) || E' د.ل\n\n'
    || '(ملف الـ PDF ما وصلش، هذا ملخص بس)';
end;
$$;

-- أول ما يتبدّل yearReportRequest (طلب جديد وقته أقل من 15 دقيقة)، نسجّلوا تقرير السنة ونطلبوا الـ PDF.
-- أي خطأ هنا ما يوقفش حفظ المنظومة أبداً.
create or replace function private.on_year_report_request()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_new jsonb := new.data::jsonb -> 'yearReportRequest';
  v_old jsonb := old.data::jsonb -> 'yearReportRequest';
  v_at timestamptz;
  v_year text;
  v_id bigint;
begin
  if v_new is null or jsonb_typeof(v_new) <> 'object' then return new; end if;
  if v_old is not null and (v_old ->> 'at') is not distinct from (v_new ->> 'at') then return new; end if;
  if not exists (select 1 from private.telegram_chats where daily_report) then return new; end if;
  v_at := (v_new ->> 'at')::timestamptz;
  -- طلب قديم (مثلاً رجع من نسخة احتياطية): ما نبعتوش
  if v_at is null or v_at < now() - interval '15 minutes' or v_at > now() + interval '15 minutes' then return new; end if;
  v_year := coalesce(v_new ->> 'year', v_new -> 'report' ->> 'year');
  if v_year is null or v_new -> 'report' is null then return new; end if;
  -- نفس السنة تطلبت قبل أقل من دقيقتين (ضغطتين ورا بعض): ما نعاودوش
  if exists (select 1 from private.report_image_runs
              where kind = 'year' and label = v_year and created_at > now() - interval '2 minutes') then return new; end if;
  insert into private.report_image_runs (kind, label, data, fallback_text)
  values ('year', v_year, v_new -> 'report', private.year_report_text(v_new -> 'report'))
  returning id into v_id;
  perform private.report_image_request(v_id);
  return new;
exception when others then
  raise warning 'year report failed: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists app_state_year_report on public.app_state;
create trigger app_state_year_report after update of data on public.app_state
  for each row when (new.id = 'main') execute function private.on_year_report_request();

revoke all on function private.year_report_text(jsonb) from public, anon, authenticated;
revoke all on function private.on_year_report_request() from public, anon, authenticated;

-- ============================================================================
-- بعد التشغيل: افتح المنظومة ← الأرباح الشهرية ← «📄 ابعت تقرير سنة 2026» (يطلع بعد تثبيت ديسمبر).
-- شوف حالة آخر التقارير (احذف -- من أول السطر):
--   select id, kind, label, status, error, created_at from private.report_image_runs order by id desc limit 5;
--   (status = sent يعني الـ PDF وصل. fallback يعني فشل وتبعت الملخص نص بداله.)
-- ============================================================================
