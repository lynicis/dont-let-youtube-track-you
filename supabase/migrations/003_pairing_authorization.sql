BEGIN;

DROP FUNCTION IF EXISTS public.create_sync_group(text, uuid, text);
DROP FUNCTION IF EXISTS public.join_sync_group(text, uuid, text, boolean);

CREATE OR REPLACE FUNCTION public.create_sync_group(
  p_code text,
  p_device_id uuid,
  p_device_name text,
  p_previous_code text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_group_id uuid;
BEGIN
  INSERT INTO public.sync_groups (pairing_code) VALUES (upper(trim(p_code)))
  ON CONFLICT (pairing_code) DO NOTHING
  RETURNING id INTO v_group_id;
  IF v_group_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'code_taken');
  END IF;

  INSERT INTO public.devices (id, group_id, device_name)
  VALUES (p_device_id, v_group_id, p_device_name)
  ON CONFLICT (id) DO UPDATE
    SET group_id = EXCLUDED.group_id,
        device_name = EXCLUDED.device_name,
        last_seen_at = now()
    WHERE devices.group_id = (
      SELECT id FROM public.sync_groups WHERE pairing_code = upper(trim(p_previous_code))
    );
  IF NOT FOUND THEN
    DELETE FROM public.sync_groups WHERE id = v_group_id;
    RETURN jsonb_build_object('ok', false, 'error', 'device_already_registered');
  END IF;

  RETURN jsonb_build_object('ok', true, 'group_id', v_group_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.join_sync_group_verified(
  p_code text,
  p_device_id uuid,
  p_device_name text,
  p_has_license boolean,
  p_previous_code text DEFAULT NULL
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

  PERFORM pg_advisory_xact_lock(hashtext(v_group_id::text)::bigint);
  SELECT group_id INTO v_current_group FROM public.devices WHERE id = p_device_id FOR UPDATE;

  -- Only new memberships count against the cap; allow existing devices to rejoin.
  IF NOT coalesce(p_has_license, false) AND v_current_group IS DISTINCT FROM v_group_id AND (
    SELECT count(*) FROM public.devices WHERE group_id = v_group_id
  ) >= 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'device_limit');
  END IF;

  INSERT INTO public.devices (id, group_id, device_name)
  VALUES (p_device_id, v_group_id, p_device_name)
  ON CONFLICT (id) DO UPDATE
    SET group_id = EXCLUDED.group_id,
        device_name = EXCLUDED.device_name,
        last_seen_at = now()
    WHERE devices.group_id = v_group_id OR devices.group_id = (
      SELECT id FROM public.sync_groups WHERE pairing_code = upper(trim(p_previous_code))
    );
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'device_already_registered');
  END IF;

  RETURN jsonb_build_object('ok', true, 'group_id', v_group_id);
END;
$$;

-- The old boolean remains accepted so installed clients can still join the free plan.
CREATE OR REPLACE FUNCTION public.join_sync_group(
  p_code text,
  p_device_id uuid,
  p_device_name text,
  p_has_license boolean DEFAULT false,
  p_previous_code text DEFAULT NULL
) RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.join_sync_group_verified(p_code, p_device_id, p_device_name, false, p_previous_code);
$$;

REVOKE EXECUTE ON FUNCTION public.create_sync_group(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.join_sync_group(text, uuid, text, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.join_sync_group_verified(text, uuid, text, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_sync_group(text, uuid, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_sync_group(text, uuid, text, boolean, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_sync_group_verified(text, uuid, text, boolean, text) TO service_role;

CREATE OR REPLACE FUNCTION public.clear_device_history(
    p_code text,
    p_device_id uuid
  ) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_group_id uuid;
    v_deleted bigint;
  BEGIN
    p_code := upper(trim(p_code));

    SELECT id INTO v_group_id FROM sync_groups WHERE pairing_code = p_code;
    IF v_group_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_found');
    END IF;

    DELETE FROM browsing_history
    WHERE group_id = v_group_id AND device_id = p_device_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;

    RETURN jsonb_build_object('ok', true, 'deleted', v_deleted);
  END;
  $$;

REVOKE EXECUTE ON FUNCTION public.clear_device_history(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_device_history(text, uuid) TO anon, authenticated;

COMMIT;
