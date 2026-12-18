-- Run on a local Supabase database after applying the migrations (psql -v ON_ERROR_STOP=1 -f this-file.sql).
BEGIN;

DO $$
DECLARE
  first_device uuid := gen_random_uuid();
  first_proof uuid := gen_random_uuid();
  third_proof uuid := gen_random_uuid();
  second_device uuid := gen_random_uuid();
  third_device uuid := gen_random_uuid();
  new_device uuid := gen_random_uuid();
  destination_device uuid := gen_random_uuid();
  first_code text := 'TESTQ7';
  second_code text := 'TESTR7';
  first_group uuid;
  result jsonb;
BEGIN
  ASSERT NOT has_function_privilege('anon', 'public.join_sync_group_verified(text,uuid,text,boolean,text,uuid)', 'EXECUTE');
  ASSERT NOT has_function_privilege('authenticated', 'public.join_sync_group_verified(text,uuid,text,boolean,text,uuid)', 'EXECUTE');
  ASSERT has_function_privilege('service_role', 'public.join_sync_group_verified(text,uuid,text,boolean,text,uuid)', 'EXECUTE');
  ASSERT NOT has_table_privilege('anon', 'public.device_registration_proofs', 'SELECT');
  ASSERT NOT has_table_privilege('authenticated', 'public.device_registration_proofs', 'SELECT');

  result := public.create_sync_group(first_code, first_device, 'First device', p_device_secret => first_proof);
  ASSERT result->>'ok' = 'true';
  first_group := (result->>'group_id')::uuid;
  result := public.create_sync_group(first_code, first_device, 'First device', p_device_secret => first_proof);
  ASSERT (result->>'group_id')::uuid = first_group;

  -- Old signatures can still register new free devices.
  result := public.create_sync_group(second_code, destination_device, 'Destination device');
  ASSERT result->>'ok' = 'true';
  result := public.join_sync_group(first_code, second_device, 'Second device', false);
  ASSERT result->>'ok' = 'true';
  result := public.join_sync_group(first_code, third_device, 'Third device', p_device_secret => third_proof);
  ASSERT result->>'ok' = 'true';
  result := public.join_sync_group(first_code, third_device, 'Third device', p_device_secret => third_proof);
  ASSERT result->>'ok' = 'true';
  ASSERT (SELECT count(*) FROM public.devices WHERE group_id = first_group) = 3;

  result := public.join_sync_group(first_code, new_device, 'Fourth device', true);
  ASSERT result->>'error' = 'device_limit';
  result := public.join_sync_group_verified(first_code, new_device, 'Verified device', true);
  ASSERT result->>'ok' = 'true';
  result := public.join_sync_group(first_code, first_device, 'First device', p_device_secret => first_proof);
  ASSERT result->>'ok' = 'true';

  result := public.join_sync_group(second_code, first_device, 'Existing device', false);
  ASSERT result->>'error' = 'device_already_registered';
  result := public.create_sync_group('TESTS7', first_device, 'Existing device');
  ASSERT result->>'error' = 'device_already_registered';
  ASSERT NOT EXISTS (SELECT 1 FROM public.sync_groups WHERE pairing_code = 'TESTS7');
  ASSERT (SELECT group_id FROM public.devices WHERE id = first_device) = first_group;

  result := public.join_sync_group(first_code, first_device, 'Unverified update', false, first_code);
  ASSERT result->>'error' = 'device_already_registered';
  ASSERT (SELECT device_name FROM public.devices WHERE id = first_device) = 'First device';

  result := public.join_sync_group(second_code, first_device, 'Verified update', p_device_secret => first_proof);
  ASSERT result->>'ok' = 'true';
  ASSERT (SELECT group_id FROM public.devices WHERE id = first_device) = (result->>'group_id')::uuid;

  result := public.create_sync_group('TESTS7', first_device, 'Verified owner', p_device_secret => first_proof);
  ASSERT result->>'ok' = 'true';
  ASSERT (SELECT group_id FROM public.devices WHERE id = first_device) = (result->>'group_id')::uuid;
END $$;

ROLLBACK;
