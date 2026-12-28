-- ============================================================================
-- فواتير مبدئية من المتجر + إشعارات تيليجرام آمنة — متجر بحجابها
-- يُشغَّل مرة واحدة في Supabase: SQL Editor ← New query ← الصق الملف كله ← Run
-- آمن لإعادة التشغيل (لا يحذف أي بيانات ولا يمسح إعدادات تيليجرام).
-- شغّل قبله ملف security.sql إن لم يكن مُشغَّلاً من قبل.
--
-- ما يفعله:
--   1) طلب الزبونة يمر عبر دالة place_store_order: تتأكد أن الكمية متوفرة، تحجزها
--      فوراً (تنقص من المتجر في نفس اللحظة)، وتمنع بيع آخر قطعة لزبونتين.
--   2) المتجر يقرأ الكميات عبر get_store_catalog = الكميات المنشورة ناقص كل الطلبات
--      الجديدة. الطلب يبقى محجوزاً بلا مدة حتى يضغط بهاء «تأكيد» أو «رفض».
--      «رفض» يرجع الكمية للمتجر فوراً.
--   3) حد للطلبات: طلبين في الساعة لكل رقم هاتف، و5 لكل جهاز/شبكة (قابل للتعديل).
--   4) تيليجرام يُرسل من داخل قاعدة البيانات فقط، لأكثر من محادثة أو قروب.
--      الزائر لا يستطيع إرسال أي رسالة. المنظومة ترسل فقط والمدير مسجّل دخول.
--   5) إشعار تيليجرام تلقائي مع كل طلب من المتجر، وعند تسوية المندوب أو عدم الاستلام.
--
-- بعد التشغيل: ضع توكن البوت وأرقام المحادثات (آخر الملف)، ثم عطّل الدالة القديمة
-- telegram-notify من: Edge Functions ← telegram-notify ← Delete.
-- ============================================================================

create extension if not exists pg_net;

-- ---------------------------------------------------------------- مخزن خاص (لا يصله الزائر ولا الواجهة)
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.telegram_bot (
  id int primary key default 1 check (id = 1),
  bot_token text not null
);
create table if not exists private.telegram_chats (
  chat_id text primary key,
  label text not null default '',
  added_at timestamptz not null default now()
);
revoke all on all tables in schema private from public, anon, authenticated;

-- ---------------------------------------------------------------- إعدادات طلبات المتجر
create table if not exists public.store_settings (
  id int primary key default 1 check (id = 1),
  max_per_phone_hour int not null default 2,
  max_per_ip_hour int not null default 5
);
insert into public.store_settings (id) values (1) on conflict (id) do nothing;
alter table public.store_settings enable row level security;
drop policy if exists "admin read store settings" on public.store_settings;
drop policy if exists "admin update store settings" on public.store_settings;
create policy "admin read store settings" on public.store_settings for select using (auth.role() = 'authenticated');
create policy "admin update store settings" on public.store_settings for update using (auth.role() = 'authenticated') with check (auth.role() = 'authenticated');
revoke all on public.store_settings from anon;

alter table public.customer_orders add column if not exists ip text;
alter table public.customer_orders add column if not exists seen_at timestamptz;
create index if not exists customer_orders_status_created on public.customer_orders (status, created_at);

-- الزبونة لا تضيف طلباً مباشرة بعد الآن، فقط عبر place_store_order (التي تفحص وتحجز)
drop policy if exists "public insert orders" on public.customer_orders;
revoke insert on public.customer_orders from anon;

-- ---------------------------------------------------------------- تيليجرام
create or replace function private.h(p text)
returns text language sql immutable as $$
  select replace(replace(replace(coalesce(p, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
$$;

-- (نفس تعريف ملف telegram-retry.sql: صندوق رسائل + مهلة 15 ثانية؛ الإعادة كل دقيقة تُفعَّل من ذلك الملف)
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

-- المنظومة (المدير المسجّل فقط) ترسل رسائلها من هنا: قائمة الشراء، تقرير اليوم...
create or replace function public.admin_telegram(p_message text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare n int;
begin
  if auth.role() is distinct from 'authenticated' then
    raise exception 'غير مسموح' using errcode = '42501';
  end if;
  n := private.notify_telegram(p_message);
  return case when n > 0 then 'ok' else 'not_configured' end;
end;
$$;
revoke all on function public.admin_telegram(text) from public, anon;
grant execute on function public.admin_telegram(text) to authenticated;

-- ---------------------------------------------------------------- الحجز
-- كميات كل الطلبات الجديدة (محجوزة بلا مدة حتى التأكيد أو الرفض)، بصيغة {"catId|لون": كمية} و{"catId": مجموع}
create or replace function private.open_reservations()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with lines as (
    select it ->> 'catId' as cat_id, coalesce(it ->> 'color', '') as color,
           coalesce((it ->> 'qty')::numeric, 0) as qty
      from customer_orders o
      cross join lateral jsonb_array_elements(coalesce(o.order_data::jsonb -> 'items', '[]'::jsonb)) it
     where o.status = 'new'
  )
  select jsonb_build_object(
    'byColor', coalesce((select jsonb_object_agg(k, q) from (select cat_id || '|' || color k, sum(qty) q from lines group by 1) a), '{}'::jsonb),
    'byItem',  coalesce((select jsonb_object_agg(cat_id, q) from (select cat_id, sum(qty) q from lines group by 1) b), '{}'::jsonb)
  );
$$;
revoke all on function private.open_reservations() from public, anon, authenticated;

create or replace function private.catalog_with_reservations(p_data jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_res jsonb := private.open_reservations();
  v_out jsonb := '[]'::jsonb;
  v_item jsonb;
  v_id text;
  v_total numeric;
  v_colors jsonb;
  k text;
  v numeric;
begin
  if jsonb_typeof(p_data) <> 'array' then return '[]'::jsonb; end if;
  for v_item in select value from jsonb_array_elements(p_data) loop
    v_id := v_item ->> 'id';
    v_total := coalesce((v_res -> 'byItem' ->> v_id)::numeric, 0);
    if v_total > 0 then
      if jsonb_typeof(v_item -> 'colors') = 'object' then
        v_colors := '{}'::jsonb;
        for k, v in select key, value::numeric from jsonb_each_text(v_item -> 'colors') loop
          v := v - coalesce((v_res -> 'byColor' ->> (v_id || '|' || k))::numeric, 0);
          if v > 0 then v_colors := v_colors || jsonb_build_object(k, v); end if;
        end loop;
        v_item := jsonb_set(v_item, '{colors}', v_colors);
        if jsonb_typeof(v_item -> 'colorOrder') = 'array' then
          v_item := jsonb_set(v_item, '{colorOrder}',
            coalesce((select jsonb_agg(c) from jsonb_array_elements_text(v_item -> 'colorOrder') c where v_colors ? c), '[]'::jsonb));
        end if;
      elsif jsonb_typeof(v_item -> 'stock') = 'number' then
        v_item := jsonb_set(v_item, '{stock}', to_jsonb(greatest(0, (v_item ->> 'stock')::numeric - v_total)));
      end if;
      if jsonb_typeof(v_item -> 'maxQty') = 'number' then
        v_item := jsonb_set(v_item, '{maxQty}', to_jsonb(greatest(0, (v_item ->> 'maxQty')::numeric - v_total)));
      end if;
    end if;
    v_out := v_out || jsonb_build_array(v_item);
  end loop;
  return v_out;
end;
$$;
revoke all on function private.catalog_with_reservations(jsonb) from public, anon, authenticated;

-- المتجر يقرأ من هنا: الكميات المنشورة ناقص المحجوز لطلبات المتجر المفتوحة
create or replace function public.get_store_catalog()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select private.catalog_with_reservations((select data::jsonb from public_catalog where id = 'main'));
$$;
revoke all on function public.get_store_catalog() from public;
grant execute on function public.get_store_catalog() to anon, authenticated;

-- ---------------------------------------------------------------- إرسال الطلب من المتجر
create or replace function public.place_store_order(p_order jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_set store_settings;
  v_ip text;
  v_phone text;
  v_cat jsonb;
  v_item jsonb;
  it jsonb;
  v_qty int;
  v_color text;
  v_key text;
  v_need jsonb := '{}'::jsonb;
  v_need_item jsonb := '{}'::jsonb;
  v_avail numeric;
  v_cap numeric;
  v_price numeric;
  v_items jsonb := '[]'::jsonb;
  v_total numeric := 0;
  v_lines text := '';
  v_group text;
  v_id text;
begin
  select * into v_set from store_settings where id = 1;
  v_ip := coalesce(
    split_part(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', ',', 1),
    'unknown');
  v_ip := coalesce(nullif(trim(v_ip), ''), 'unknown');

  v_phone := regexp_replace(coalesce(p_order ->> 'phone1', ''), '\s', '', 'g');
  if length(v_phone) < 7 or length(v_phone) > 20 then
    raise exception 'رقم الهاتف غير صحيح' using errcode = 'P0001';
  end if;
  if coalesce(trim(p_order ->> 'city'), '') = '' then
    raise exception 'يرجى كتابة العنوان' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_order -> 'items') is distinct from 'array'
     or jsonb_array_length(p_order -> 'items') not between 1 and 30 then
    raise exception 'السلة فارغة أو غير صالحة' using errcode = 'P0001';
  end if;

  -- الحد ضد التخريب
  if (select count(*) from customer_orders
       where order_data ->> 'phone1' = v_phone and created_at > now() - interval '1 hour') >= v_set.max_per_phone_hour then
    raise exception 'وصلتِ للحد المسموح من الطلبات بهذا الرقم خلال ساعة. حاولي بعد قليل أو تواصلي معنا على واتساب.' using errcode = 'P0001';
  end if;
  if v_ip <> 'unknown' and (select count(*) from customer_orders
       where ip = v_ip and created_at > now() - interval '1 hour') >= v_set.max_per_ip_hour then
    raise exception 'طلبات كثيرة من نفس الجهاز خلال ساعة. حاولي بعد قليل أو تواصلي معنا على واتساب.' using errcode = 'P0001';
  end if;

  -- قفل الكتالوج: طلبان في نفس اللحظة يُعالَجان واحداً بعد الآخر، فلا تُباع آخر قطعة مرتين
  select data::jsonb into v_cat from public_catalog where id = 'main' for update;
  if v_cat is null then raise exception 'المتجر غير متاح حالياً' using errcode = 'P0001'; end if;
  v_cat := private.catalog_with_reservations(v_cat);

  for it in select value from jsonb_array_elements(p_order -> 'items') loop
    if coalesce(it ->> 'qty', '') !~ '^[0-9]{1,3}$' then
      raise exception 'كمية غير صالحة' using errcode = 'P0001';
    end if;
    v_qty := (it ->> 'qty')::int;
    if v_qty < 1 or v_qty > 50 then raise exception 'كمية غير صالحة' using errcode = 'P0001'; end if;
    v_color := left(coalesce(it ->> 'color', ''), 60);

    select x into v_item from jsonb_array_elements(v_cat) x where x ->> 'id' = it ->> 'catId' limit 1;
    if v_item is null then
      raise exception 'أحد الأصناف لم يعد معروضاً في المتجر، حدّثي الصفحة' using errcode = 'P0001';
    end if;

    v_key := (it ->> 'catId') || '|' || v_color;
    v_need := jsonb_set(v_need, array[v_key], to_jsonb(coalesce((v_need ->> v_key)::numeric, 0) + v_qty));
    v_need_item := jsonb_set(v_need_item, array[it ->> 'catId'], to_jsonb(coalesce((v_need_item ->> (it ->> 'catId'))::numeric, 0) + v_qty));

    if jsonb_typeof(v_item -> 'colors') = 'object' then
      v_avail := coalesce((v_item -> 'colors' ->> v_color)::numeric, 0);
      select coalesce(sum(value::numeric), 0) into v_cap from jsonb_each_text(v_item -> 'colors');
    else
      v_avail := coalesce((v_item ->> 'stock')::numeric, 0);
      v_cap := v_avail;
    end if;
    if jsonb_typeof(v_item -> 'maxQty') = 'number' then v_cap := least(v_cap, (v_item ->> 'maxQty')::numeric); end if;

    if (v_need ->> v_key)::numeric > v_avail or (v_need_item ->> (it ->> 'catId'))::numeric > v_cap then
      raise exception '«%»% لم يعد متوفراً بالكمية المطلوبة (المتوفر الآن %). حدّثي السلة.',
        v_item ->> 'name', case when v_color <> '' then ' — ' || v_color else '' end, least(v_avail, v_cap)
        using errcode = 'P0001';
    end if;

    v_price := coalesce((v_item ->> 'price')::numeric, 0); -- السعر من المتجر لا من المتصفح
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'catId', it ->> 'catId', 'catName', v_item ->> 'name', 'color', v_color, 'price', v_price, 'qty', v_qty));
    v_total := v_total + v_price * v_qty;
    v_lines := v_lines || '• ' || private.h(v_item ->> 'name')
               || case when v_color <> '' then ' — ' || private.h(v_color) else '' end
               || ' × ' || v_qty || E'\n';
  end loop;

  v_group := case when p_order ->> 'cityGroup' in ('tripoli', 'other') then p_order ->> 'cityGroup' else 'tripoli' end;
  v_id := 'ord_' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint || substr(md5(random()::text), 1, 6);
  insert into customer_orders (id, order_data, status, ip)
  values (v_id, jsonb_build_object(
      'phone1', v_phone,
      'phone2', left(trim(coalesce(p_order ->> 'phone2', '')), 20),
      'cityGroup', v_group,
      'otherCityName', left(trim(coalesce(p_order ->> 'otherCityName', '')), 80),
      'zone', left(trim(coalesce(p_order ->> 'zone', '')), 80),
      'otherZone', left(trim(coalesce(p_order ->> 'otherZone', '')), 80),
      'city', left(trim(coalesce(p_order ->> 'city', '')), 200),
      'notes', left(trim(coalesce(p_order ->> 'notes', '')), 500),
      'items', v_items,
      'total', v_total), 'new', v_ip);

  -- تنبيه المتاجر المفتوحة لتحديث الكميات
  update public_catalog set updated_at = now() where id = 'main';

  perform private.notify_telegram(
    E'🛍 <b>طلب جديد من المتجر</b>\n'
    || '📍 ' || case when v_group = 'tripoli' then 'طرابلس' else 'مدن أخرى' end
    || case when coalesce(p_order ->> 'zone', '') <> '' then ' — ' || private.h(left(p_order ->> 'zone', 80)) else '' end
    || case when coalesce(p_order ->> 'otherCityName', '') <> '' then ' — ' || private.h(left(p_order ->> 'otherCityName', 80)) else '' end
    || E'\n📞 ' || private.h(v_phone) || E'\n' || v_lines
    || '💰 الإجمالي: ' || trim(to_char(v_total, 'FM999999990.##')) || E' د.ل\n'
    || '🔒 الكمية محجوزة لين تأكد أو ترفض — افتح «فواتير مبدئية من المتجر»'
  );

  return jsonb_build_object('id', v_id, 'total', v_total);
end;
$$;
revoke all on function public.place_store_order(jsonb) from public;
grant execute on function public.place_store_order(jsonb) to anon, authenticated;

-- رفض الطلب أو تأكيده يغيّر الكميات: تنبيه المتاجر المفتوحة لتعيد القراءة
create or replace function private.touch_catalog_on_order_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    update public_catalog set updated_at = now() where id = 'main';
  end if;
  return new;
end;
$$;
drop trigger if exists customer_orders_status_touch on public.customer_orders;
create trigger customer_orders_status_touch after update of status on public.customer_orders
  for each row execute function private.touch_catalog_on_order_status();

-- ---------------------------------------------------------------- إشعارات المندوبين (كانت تُرسل من صفحة المندوبين)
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

revoke all on all functions in schema private from public, anon, authenticated;

-- ============================================================================
-- إعداد تيليجرام — شغّل هذه الأسطر بنفسك بعد تعديلها (احذف -- من أول السطر)
-- لا ترسل التوكن لأي أحد ولا تكتبه في أي محادثة.
-- ============================================================================
-- 1) توكن البوت (من BotFather):
-- insert into private.telegram_bot (id, bot_token) values (1, 'ضع_التوكن_هنا')
--   on conflict (id) do update set bot_token = excluded.bot_token;
--
-- 2) أضف كل محادثة توصلها الإشعارات (رقمك، رقم ثاني، أو قروب — القروب رقمه يبدأ بـ -):
-- insert into private.telegram_chats (chat_id, label) values ('123456789', 'بهاء') on conflict (chat_id) do nothing;
-- insert into private.telegram_chats (chat_id, label) values ('-1001234567890', 'قروب المتجر') on conflict (chat_id) do nothing;
--
-- 3) عرض المحادثات المسجّلة:           select * from private.telegram_chats;
--    حذف محادثة:                       delete from private.telegram_chats where chat_id = '123456789';
--    رسالة تجربة لكل المحادثات:         select private.notify_telegram('تجربة إشعارات بحجابها ✅');
--    نتيجة آخر رسائل (للتأكد من الوصول): select id, status_code, content from net._http_response order by id desc limit 5;
