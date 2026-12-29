-- ============================================================================
-- حد إضافي لمحاولات الرقم السري الخاطئة في بوابة المندوبين — متجر بحجابها
-- يُشغَّل مرة واحدة في Supabase: SQL Editor ← New query ← الصق الملف كله ← Run
-- آمن لإعادة التشغيل، ولا يحذف ولا يبدّل أي بيانات (يبدّل دالة واحدة بس).
--
-- الحد القديم (10 محاولات غلط لكل جهاز كل 15 دقيقة) يعتمد على عنوان الجهاز اللي
-- يبعته المتصفح، وممكن يتزوّر. هذا الملف يزيد حد عام على البوابة كلها:
--   - 20 محاولة غلط من كل الأجهزة خلال 15 دقيقة ← البوابة توقف 15 دقيقة
--   - 200 محاولة غلط من كل الأجهزة خلال يوم ← البوابة توقف لين يخف العدد
-- المندوب اللي يكتب رقمه صح ما يتأثرش إلا لو فيه هجوم شغّال في نفس الوقت.
-- يحتاج ملف security.sql يكون اتشغّل قبل.
-- ============================================================================

create or replace function public._courier_rep_name(p_pin text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ip text;
  v_fails int;
  v_fails_all_15m int;
  v_fails_all_day int;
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

  -- الحد العام على البوابة كلها (ما يعتمدش على عنوان الجهاز)
  select count(*) filter (where at > now() - interval '15 minutes'), count(*)
    into v_fails_all_15m, v_fails_all_day
    from courier_login_failures;
  if v_fails_all_15m >= 20 or v_fails_all_day >= 200 then
    raise exception 'البوابة موقوفة مؤقتاً بسبب محاولات خاطئة كثيرة. حاول بعد شوية أو كلّم المتجر.' using errcode = 'P0001';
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

notify pgrst, 'reload schema';
