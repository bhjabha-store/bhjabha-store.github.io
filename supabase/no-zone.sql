-- خانة «المنطقة» انلغت: رسائل المندوبين في تيليجرام تطلع فيها المدينة والعنوان بس (العنوان يشمل المنطقة)
-- شغّلها مرة وحدة: Supabase ← SQL Editor ← New query ← الصق ← Run

create or replace function private.courier_place(p_inv jsonb)
returns text language sql immutable set search_path = public as $$
  select '🏙 المدينة: ' || private.h(case when p_inv ->> 'cityGroup' = 'tripoli' then 'طرابلس'
                                         else coalesce(nullif(trim(p_inv ->> 'otherCityName'), ''), '-') end) || E'\n'
      || '🏠 العنوان: ' || private.h(coalesce(nullif(trim(
           case when coalesce(trim(case when p_inv ->> 'cityGroup' = 'tripoli' then p_inv ->> 'zone' else p_inv ->> 'otherZone' end), '') = '' then p_inv ->> 'city'
                else trim(case when p_inv ->> 'cityGroup' = 'tripoli' then p_inv ->> 'zone' else p_inv ->> 'otherZone' end) || coalesce(' - ' || nullif(trim(p_inv ->> 'city'), ''), '') end), ''), '-')) || E'\n';
$$;

revoke all on function private.courier_place(jsonb) from public, anon, authenticated;
