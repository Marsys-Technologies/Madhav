-- Migration 1423: Provision the private Panchang subscription registry
-- Created: 2026-12-27

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Earlier installations may already have the same fields plus a serial id.
-- Keep all of those registrations and revocations intact.
CREATE TABLE IF NOT EXISTS public.panchang_feed_tokens (
  jti text PRIMARY KEY CHECK (jti <> ''),
  user_id text NOT NULL CHECK (user_id <> ''),
  location text NOT NULL,
  issued_at bigint NOT NULL,
  expires_at bigint NOT NULL CHECK (expires_at > issued_at),
  revoked_at bigint
);

CREATE INDEX IF NOT EXISTS idx_pft_user_id ON public.panchang_feed_tokens (user_id);
REVOKE ALL ON TABLE public.panchang_feed_tokens FROM PUBLIC;

-- Remove inherited default grants on this private relation only.
DO $acl$
DECLARE
  granted_role name;
  legacy_sequence regclass;
BEGIN
  FOR granted_role IN
    SELECT DISTINCT r.rolname
      FROM pg_catalog.pg_class c
      CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
     WHERE c.oid = 'public.panchang_feed_tokens'::regclass
       AND a.grantee <> c.relowner
    UNION
    SELECT r.rolname
      FROM pg_catalog.pg_attribute col
      JOIN pg_catalog.pg_class c ON c.oid = col.attrelid
      CROSS JOIN LATERAL pg_catalog.aclexplode(col.attacl) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
     WHERE c.oid = 'public.panchang_feed_tokens'::regclass AND NOT col.attisdropped
       AND a.grantee <> c.relowner
  LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE public.panchang_feed_tokens FROM %I', granted_role);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'amjis_app') THEN
    GRANT SELECT, INSERT (jti, user_id, location, issued_at, expires_at), UPDATE (revoked_at)
      ON public.panchang_feed_tokens TO amjis_app;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
                WHERE attrelid = 'public.panchang_feed_tokens'::regclass
                  AND attname = 'id' AND NOT attisdropped) THEN
      legacy_sequence := pg_catalog.pg_get_serial_sequence('public.panchang_feed_tokens', 'id')::regclass;
      IF legacy_sequence IS NOT NULL THEN
        EXECUTE pg_catalog.format('GRANT USAGE ON SEQUENCE %s TO amjis_app', legacy_sequence);
      END IF;
    END IF;
  END IF;
END;
$acl$;

COMMIT;
