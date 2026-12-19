-- ============================================================================
-- إعادة إرسال رسائل تيليجرام اللي فشلت — متجر بحجابها
-- يُشغَّل مرة واحدة في Supabase: SQL Editor ← New query ← الصق الملف كله ← Run
-- آمن لإعادة التشغيل. لا يمس التوكن ولا أرقام المحادثات.
--
-- المشكلة: الاتصال من قاعدة البيانات لتيليجرام يتقطع أحياناً
-- (Timeout of 5000 ms reached / SSL connect error)، فتضيع الرسالة.
-- الحل:
--   1) مهلة الانتظار 15 ثانية بدل 5.
--   2) كل رسالة تتسجّل في صندوق (private.telegram_outbox).
--   3) كل دقيقة: الرسالة اللي فشلت تتعاود، حتى 3 مرات.
--      الرسالة اللي وصلت ما تتعاودش.
-- ============================================================================

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- صندوق رسائل تيليجرام: كل رسالة لكل محادثة تُسجَّل هنا، وتُعاد تلقائياً إذا فشلت
create table if not exists private.telegram_outbox (
  id bigserial primary key,
  chat_id text not null,
  text text not null,
  status text not null default 'pending',   -- pending | sent | failed
  attempts int not null default 0,
  request_id bigint,                         -- رقم الطلب في net._http_response
  last_error text,
  created_at timestamptz not null default now(),
  last_try_at timestamptz
);
create index if not exists telegram_outbox_pending on private.telegram_outbox (status) where status = 'pending';
revoke all on private.telegram_outbox from public, anon, authenticated;

-- إرسال رسالة واحدة من الصندوق (مهلة 15 ثانية بدل 5)
create or replace function private.telegram_send(p_id bigint)
returns void
language plpgsql
security definer
set search_path = public, private, extensions
as $$
declare
  v_token text;
  m private.telegram_outbox;
  v_req bigint;
begin
  select bot_token into v_token from private.telegram_bot where id = 1;
  select * into m from private.telegram_outbox where id = p_id;
  if coalesce(v_token, '') = '' or m.id is null then return; end if;
  v_req := net.http_post(
    url := 'https://api.telegram.org/bot' || v_token || '/sendMessage',
    body := jsonb_build_object('chat_id', m.chat_id, 'text', m.text,
                               'parse_mode', 'HTML', 'disable_web_page_preview', true),
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 15000
  );
  update private.telegram_outbox
     set attempts = attempts + 1, request_id = v_req, last_try_at = now()
   where id = p_id;
exception when others then
  update private.telegram_outbox
     set attempts = attempts + 1, last_error = sqlerrm, last_try_at = now(), request_id = null
   where id = p_id;
end;
$$;

create or replace function private.notify_telegram(p_text text)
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
  if not exists (select 1 from private.telegram_bot where id = 1 and coalesce(bot_token, '') <> '')
     or coalesce(p_text, '') = '' then
    return 0;
  end if;
  for r in select chat_id from private.telegram_chats loop
    insert into private.telegram_outbox (chat_id, text) values (r.chat_id, left(p_text, 4000)) returning id into v_id;
    perform private.telegram_send(v_id);
    n := n + 1;
  end loop;
  return n;
exception when others then
  raise warning 'telegram notify failed: %', sqlerrm; -- فشل تيليجرام لا يوقف الطلب أبداً
  return n;
end;
$$;

-- تُشغَّل كل دقيقة: تراجع نتيجة كل رسالة معلّقة، وتعيد الفاشلة حتى 3 مرات.
-- الرسالة اللي وصلت (200) ما تتعاودش أبداً. أخطاء مثل رقم محادثة غلط (400/403) ما تتعاودش.
create or replace function private.telegram_retry()
returns int
language plpgsql
security definer
set search_path = public, private, extensions
as $$
declare
  m record;
  v_code int;
  v_err text;
  v_found boolean;
  n int := 0;
begin
  for m in select * from private.telegram_outbox where status = 'pending' order by id for update skip locked loop
    v_found := false; v_code := null; v_err := null;
    if m.request_id is not null then
      select true, r.status_code, coalesce(r.error_msg, case when r.timed_out then 'timeout' end)
        into v_found, v_code, v_err
        from net._http_response r where r.id = m.request_id;
      v_found := coalesce(v_found, false);
    end if;

    if v_found and v_code between 200 and 299 then
      update private.telegram_outbox set status = 'sent', last_error = null where id = m.id;
      continue;
    end if;
    if v_found and v_code in (400, 401, 403, 404) then
      update private.telegram_outbox set status = 'failed', last_error = 'HTTP ' || v_code where id = m.id;
      continue;
    end if;
    -- لا رد بعد: ننتظر (الطلب ما زال في الطابور) إلا إذا مرّت دقيقتان
    if not v_found and m.request_id is not null and m.last_try_at > now() - interval '2 minutes' then
      continue;
    end if;

    -- فشل (انقطاع/مهلة/خطأ من تيليجرام) أو لا رد: إعادة حتى 3 محاولات
    if m.attempts >= 4 then  -- المحاولة الأولى + 3 إعادات
      update private.telegram_outbox
         set status = 'failed', last_error = coalesce(v_err, case when v_code is not null then 'HTTP ' || v_code end, m.last_error, 'no response')
       where id = m.id;
    else
      update private.telegram_outbox
         set last_error = coalesce(v_err, case when v_code is not null then 'HTTP ' || v_code end, m.last_error, 'no response')
       where id = m.id;
      perform private.telegram_send(m.id);
      n := n + 1;
    end if;
  end loop;
  -- تنظيف: حذف الرسائل الأقدم من 30 يوماً
  delete from private.telegram_outbox where created_at < now() - interval '30 days' and status <> 'pending';
  return n;
end;
$$;

revoke all on function private.telegram_send(bigint) from public, anon, authenticated;
revoke all on function private.notify_telegram(text) from public, anon, authenticated;
revoke all on function private.telegram_retry() from public, anon, authenticated;

-- جدولة الإعادة كل دقيقة (تُستبدل إذا كانت موجودة)
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'telegram-retry';
  perform cron.schedule('telegram-retry', '* * * * *', 'select private.telegram_retry()');
end $$;

-- ============================================================================
-- للمتابعة (اختياري):
--   آخر الرسائل وحالتها:   select id, chat_id, status, attempts, last_error, created_at from private.telegram_outbox order by id desc limit 20;
--   الرسائل اللي فشلت نهائياً: select * from private.telegram_outbox where status = 'failed' order by id desc;
--   تجربة:                 select private.notify_telegram('تجربة بعد التحديث ✅');
-- ============================================================================
