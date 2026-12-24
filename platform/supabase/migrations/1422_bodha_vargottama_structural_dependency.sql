-- Migration 1422: Order Vargottama and Dhana after the structural D9 facts
-- Created: 2026-12-24
-- _fetch_vargottama_facts reads chart_facts.vargottama_per_varga emitted by
-- ga_structural. ga_vargas alone cannot guarantee those fact IDs still exist.
-- Apply between builds. The registry change invalidates old receipts via the
-- existing trigger. Rebuild this producer and its consumers through Bodha.
-- migrate.ts owns the transaction.

SET LOCAL lock_timeout = '5s';

DO $bodha$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.asset_registry
    WHERE asset_id = 'ga_structural' AND is_active AND layer = 'ganita'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.asset_registry
    WHERE asset_id = 'bo_vargottama_dhana' AND is_active AND layer = 'bodha'
      AND depends_on @> ARRAY['ga_vargas', 'ga_positions']::text[]
  ) THEN
    RAISE EXCEPTION '1422: missing or unexpected Vargottama dependency contract';
  END IF;

  IF EXISTS (
    WITH RECURSIVE upstream(asset_id) AS (
      VALUES ('ga_structural'::text)
      UNION
      SELECT unnest(a.depends_on) FROM public.asset_registry a
        JOIN upstream u ON a.asset_id = u.asset_id
    )
    SELECT 1 FROM upstream WHERE asset_id = 'bo_vargottama_dhana'
  ) THEN
    RAISE EXCEPTION '1422: structural dependency would form a cycle';
  END IF;

  UPDATE public.asset_registry
     SET depends_on = array_append(depends_on, 'ga_structural'::text)
   WHERE asset_id = 'bo_vargottama_dhana'
     AND NOT (depends_on @> ARRAY['ga_structural']::text[]);
END
$bodha$;
