-- Assemble one consistent, read-only snapshot for the server-side form loader.
create or replace function public.read_public_form_config_snapshot(p_token text)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $function$
  with selected_form as (
    select id, public_form_token, brand_id, status, allowed_domains,
           default_treatment_id, default_package_id, package_selection_mode,
           default_branch_id, conversion_mode, success_redirect_url
    from public.forms
    where public_form_token = p_token
  ), active_form as (
    select id, brand_id, default_package_id, package_selection_mode
    from selected_form
    where lower(status) = 'active'
  ), active_brand as (
    select b.id, b.name, b.slug, b.legal_page_url, b.legal_link_label,
           b.privacy_url, b.disclaimer_url, b.operator_name, b.meta_pixel_id,
           b.meta_pixel_pageview_on_embed
    from public.brands b
    join active_form f on f.brand_id = b.id
  ), active_treatments as (
    select t.id, t.name, t.slug, t.description, t.created_at
    from public.treatments t
    join active_form f on f.brand_id = t.brand_id
    where t.status = 'active'
  ), active_branches as (
    select b.id, b.name, b.opening_hours, b.created_at
    from public.branches b
    join active_form f on f.brand_id = b.brand_id
    where b.status = 'active'
  ), active_form_packages as (
    select m.package_id, m.is_default, m.is_active, m.display_order
    from public.form_packages m
    join active_form f on f.id = m.form_id
    where m.is_active
  ), active_form_branches as (
    select m.branch_id, m.is_default, m.is_active, m.display_order
    from public.form_branches m
    join active_form f on f.id = m.form_id
    where m.is_active
  ), selected_package_ids as (
    select m.package_id
    from active_form_packages m
    cross join active_form f
    where f.package_selection_mode = 'customer_choice'
    union all
    select f.default_package_id
    from active_form f
    where f.default_package_id is not null
      and (f.package_selection_mode is distinct from 'customer_choice'
           or not exists (select 1 from active_form_packages))
  ), active_packages as (
    select p.id, p.treatment_id, p.name, p.group_name, p.original_price,
           p.promo_price, p.currency, p.payment_required, p.display_order,
           p.created_at
    from public.packages p
    join active_treatments t on t.id = p.treatment_id
    where p.status = 'active'
      and p.id in (select package_id from selected_package_ids)
  )
  select jsonb_build_object(
    'form', (select to_jsonb(f) from selected_form f),
    'brand', (select to_jsonb(b) from active_brand b),
    'treatments', coalesce((
      select jsonb_agg(to_jsonb(t) - 'created_at' order by t.created_at, t.id)
      from active_treatments t
    ), '[]'::jsonb),
    'branches', coalesce((
      select jsonb_agg(to_jsonb(b) - 'created_at' order by b.created_at, b.id)
      from active_branches b
    ), '[]'::jsonb),
    'form_packages', coalesce((
      select jsonb_agg(to_jsonb(m) order by m.display_order, m.package_id)
      from active_form_packages m
    ), '[]'::jsonb),
    'form_branches', coalesce((
      select jsonb_agg(to_jsonb(m) order by m.display_order, m.branch_id)
      from active_form_branches m
    ), '[]'::jsonb),
    'packages', coalesce((
      select jsonb_agg(to_jsonb(p) - 'created_at' order by p.created_at, p.id)
      from active_packages p
    ), '[]'::jsonb)
  );
$function$;

revoke execute on function public.read_public_form_config_snapshot(text)
  from public, anon, authenticated;
grant execute on function public.read_public_form_config_snapshot(text)
  to service_role;
