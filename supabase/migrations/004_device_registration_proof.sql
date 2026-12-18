BEGIN;

CREATE TABLE IF NOT EXISTS public.device_registration_proofs (
  device_id uuid PRIMARY KEY REFERENCES public.devices(id) ON DELETE CASCADE,
  secret uuid NOT NULL
);
ALTER TABLE public.device_registration_proofs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.device_registration_proofs FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.create_sync_group(text, uuid, text);
DROP FUNCTION IF EXISTS public.join_sync_group(text, uuid, text, boolean);
DROP FUNCTION IF EXISTS public.join_sync_group_verified(text, uuid, text, boolean);
DROP FUNCTION IF EXISTS public.create_sync_group(text, uuid, text, text);
DROP FUNCTION IF EXISTS public.join_sync_group(text, uuid, text, boolean, text);
DROP FUNCTION IF EXISTS public.join_sync_group_verified(text, uuid, text, boolean, text);

CREATE OR REPLACE FUNCTION public.create_sync_group(
  p_code text,
  p_device_id uuid,
  p_device_name text,
  p_previous_code text DEFAULT NULL,
  p_device_secret uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_group_id uuid;
  v_current_group uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_device_id::text, 1));
  SELECT group_id INTO v_current_group FROM public.devices WHERE id = p_device_id;
  IF v_current_group IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.device_registration_proofs WHERE device_id = p_device_id AND secret = p_device_secret
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'device_already_registered');
  END IF;

  INSERT INTO public.sync_groups (pairing_code) VALUES (upper(trim(p_code)))
  ON CONFLICT (pairing_code) DO NOTHING
  RETURNING id INTO v_group_id;
  IF v_group_id IS NULL THEN
    SELECT id INTO v_group_id FROM public.sync_groups WHERE pairing_code = upper(trim(p_code));
    IF v_group_id IS NOT NULL AND v_group_id = v_current_group THEN
      RETURN jsonb_build_object('ok', true, 'group_id', v_group_id);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'code_taken');
  END IF;

  INSERT INTO public.devices (id, group_id, device_name) VALUES (p_device_id, v_group_id, p_device_name)
  ON CONFLICT (id) DO UPDATE SET group_id = EXCLUDED.group_id, device_name = EXCLUDED.device_name, last_seen_at = now();
  IF v_current_group IS NULL AND p_device_secret IS NOT NULL THEN
    INSERT INTO public.device_registration_proofs (device_id, secret) VALUES (p_device_id, p_device_secret);
  END IF;
  RETURN jsonb_build_object('ok', true, 'group_id', v_group_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.join_sync_group_verified(
  p_code text,
  p_device_id uuid,
  p_device_name text,
  p_has_license boolean,
  p_previous_code text DEFAULT NULL,
  p_device_secret uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_group_id uuid;
  v_current_group uuid;
BEGIN
  SELECT id INTO v_group_id FROM public.sync_groups WHERE pairing_code = upper(trim(p_code));
  IF v_group_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_device_id::text, 1));
  PERFORM pg_advisory_xact_lock(hashtext(v_group_id::text)::bigint);
  SELECT group_id INTO v_current_group FROM public.devices WHERE id = p_device_id;
  IF v_current_group IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.device_registration_proofs WHERE device_id = p_device_id AND secret = p_device_secret
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'device_already_registered');
  END IF;

  -- An authenticated replay is not a new membership, even at the cap.
  IF NOT coalesce(p_has_license, false) AND v_current_group IS DISTINCT FROM v_group_id AND (
    SELECT count(*) FROM public.devices WHERE group_id = v_group_id
  ) >= 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'device_limit');
  END IF;

  INSERT INTO public.devices (id, group_id, device_name) VALUES (p_device_id, v_group_id, p_device_name)
  ON CONFLICT (id) DO UPDATE SET group_id = EXCLUDED.group_id, device_name = EXCLUDED.device_name, last_seen_at = now();
  IF v_current_group IS NULL AND p_device_secret IS NOT NULL THEN
    INSERT INTO public.device_registration_proofs (device_id, secret) VALUES (p_device_id, p_device_secret);
  END IF;
  RETURN jsonb_build_object('ok', true, 'group_id', v_group_id);
END;
$$;

-- Keep the old optional arguments for installed clients, but neither grants authority.
CREATE OR REPLACE FUNCTION public.join_sync_group(
  p_code text,
  p_device_id uuid,
  p_device_name text,
  p_has_license boolean DEFAULT false,
  p_previous_code text DEFAULT NULL,
  p_device_secret uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.join_sync_group_verified(p_code, p_device_id, p_device_name, false, p_previous_code, p_device_secret);
$$;

REVOKE EXECUTE ON FUNCTION public.create_sync_group(text, uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.join_sync_group(text, uuid, text, boolean, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.join_sync_group_verified(text, uuid, text, boolean, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_sync_group(text, uuid, text, text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_sync_group(text, uuid, text, boolean, text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_sync_group_verified(text, uuid, text, boolean, text, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
