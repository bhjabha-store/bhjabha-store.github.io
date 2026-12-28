-- ============================================================================
-- قناة الطلب واسم الزبونة في رسائل المندوبين على تيليجرام — متجر بحجابها
-- يُشغَّل مرة واحدة في Supabase: SQL Editor ← New query ← الصق الملف كله ← Run
-- آمن لإعادة التشغيل. يحتاج أن تكون ملفات store-orders.sql و telegram-retry.sql
-- و daily-report.sql مُشغَّلة.
--
-- رسائل «عدم استلام الزبون» و«التسوية» صار فيها سطر مثل:
--   💬 انستغرام: @sara.ly
-- فيعرف بهاء فوراً وين يكلم الزبونة. الاسم يُقرأ من بيانات المنظومة الخاصة،
-- ولا يظهر للمندوبين في بوابتهم.
-- ============================================================================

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
