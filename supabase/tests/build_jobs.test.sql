-- Behaviour tests for 20261202_01_build_jobs_scene_versions.sql.
-- Run by scripts/test-migrations.sh after the stub and the migration.
\set ON_ERROR_STOP on

insert into public.profiles (id, email, role) values
  ('00000000-0000-0000-0000-00000000000a', 'staff@example.com', 'founder'),
  ('00000000-0000-0000-0000-00000000000c', 'client@example.com', 'client');
insert into public.projects (id, owner_id, name, status) values
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000c', 'P1', 'REVIEWING'),
  ('10000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000c', 'P2', 'REVIEWING');
insert into public.project_files (project_id, storage_path, size_bytes) values
  ('10000000-0000-0000-0000-000000000001', 'c/p1/plan.pdf', 100),
  ('10000000-0000-0000-0000-000000000002', 'c/p2/plan.pdf', 200);

-- Act as staff.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);

-- 1. Clients cannot touch the queue.
do $$ begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
  begin
    perform public.enqueue_build_job('10000000-0000-0000-0000-000000000001');
    raise exception 'TEST FAILED: client enqueued a job';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
end $$;

-- 2. Enqueue is idempotent per approval stamp.
do $$ declare a public.build_jobs; b public.build_jobs; begin
  a := public.enqueue_build_job('10000000-0000-0000-0000-000000000001', 'threejs', 'approval-1');
  b := public.enqueue_build_job('10000000-0000-0000-0000-000000000001', 'threejs', 'approval-1');
  if a.id <> b.id then raise exception 'TEST FAILED: duplicate enqueue made two jobs'; end if;
  if a.drawing_version <> 1 then raise exception 'TEST FAILED: drawing_version %', a.drawing_version; end if;
  if a.org_id <> '00000000-0000-0000-0000-00000000000c' then raise exception 'TEST FAILED: org_id fallback'; end if;
end $$;
select public.enqueue_build_job('10000000-0000-0000-0000-000000000002', 'threejs', 'approval-1');

-- 3. A second live job for the same project/renderer is refused.
do $$ begin
  begin
    perform public.enqueue_build_job('10000000-0000-0000-0000-000000000001', 'threejs', 'approval-2');
    raise exception 'TEST FAILED: second live job accepted';
  exception when unique_violation then null;
  end;
end $$;

-- 4. Claim, advance in order, refuse going backwards and foreign workers.
do $$ declare j public.build_jobs; begin
  select * into j from public.claim_next_build_job('worker-a');
  if j.project_id <> '10000000-0000-0000-0000-000000000001' or j.status <> 'claimed' or j.attempts <> 1 then
    raise exception 'TEST FAILED: claim returned %', row_to_json(j);
  end if;
  j := public.advance_build_job(j.id, 'worker-a', 'parsing', 10, 'parsing');
  j := public.advance_build_job(j.id, 'worker-a', 'reconstructing', 30);
  begin
    perform public.advance_build_job(j.id, 'worker-a', 'parsing');
    raise exception 'TEST FAILED: moved backwards';
  exception when raise_exception then
    if sqlerrm like 'TEST FAILED%' then raise; end if;
  end;
  begin
    perform public.advance_build_job(j.id, 'worker-b', 'furnishing');
    raise exception 'TEST FAILED: foreign worker advanced';
  exception when raise_exception then
    if sqlerrm like 'TEST FAILED%' then raise; end if;
  end;
end $$;

-- 5. Retryable failure re-queues; non-retryable is terminal.
do $$ declare j public.build_jobs; begin
  select * into j from public.claim_next_build_job('worker-a');  -- P2
  j := public.fail_build_job(j.id, 'worker-a', 'UPLOAD_FAILED', '{"message":"503"}');
  if j.status <> 'queued' or j.error_code <> 'UPLOAD_FAILED' then raise exception 'TEST FAILED: retryable %', row_to_json(j); end if;
  select * into j from public.claim_next_build_job('worker-b');
  if j.attempts <> 2 then raise exception 'TEST FAILED: attempts %', j.attempts; end if;
  j := public.fail_build_job(j.id, 'worker-b', 'PARSE_FAILED', '{}');
  if j.status <> 'failed' then raise exception 'TEST FAILED: terminal %', j.status; end if;
end $$;

-- 6. Complete creates an immutable candidate; publish needs an override when the gate failed.
do $$ declare j public.build_jobs; s public.scene_versions; begin
  select * into j from public.build_jobs where project_id = '10000000-0000-0000-0000-000000000001';
  begin
    perform public.complete_build_job(j.id, 'worker-a', null, 'scenes/x/scene.glb', null, null, '{"passed": false}');
    raise exception 'TEST FAILED: failing validation completed';
  exception when raise_exception then
    if sqlerrm like 'TEST FAILED%' then raise; end if;
  end;
  s := public.complete_build_job(j.id, 'worker-a', 'aaaaaaaa-0000-0000-0000-000000000001',
        'scenes/o/p/aaaaaaaa/scene.glb', 'scenes/o/p/aaaaaaaa/thumbnail.webp', 'scenes/o/p/aaaaaaaa/validation.json',
        '{"passed": true}', null, '1.0.0', '{"passed": false, "failed_checks": ["bake_present"]}');
  if s.version <> 1 or s.status <> 'candidate' then raise exception 'TEST FAILED: candidate %', row_to_json(s); end if;
  -- idempotent completion
  s := public.complete_build_job(j.id, 'worker-a', null, 'other.glb', null, null, '{"passed": true}');
  if s.id <> 'aaaaaaaa-0000-0000-0000-000000000001' then raise exception 'TEST FAILED: completion not idempotent'; end if;
  begin
    update public.scene_versions set glb_path = 'tampered.glb' where id = s.id;
    raise exception 'TEST FAILED: content edited';
  exception when raise_exception then
    if sqlerrm like 'TEST FAILED%' then raise; end if;
  end;
  begin
    perform public.publish_scene_version(s.id, null);
    raise exception 'TEST FAILED: published failed gate without override';
  exception when raise_exception then
    if sqlerrm like 'TEST FAILED%' then raise; end if;
  end;
  s := public.publish_scene_version(s.id, 'Bake banding accepted for the pilot client walkthrough.');
  if s.status <> 'ready' or s.quality_override ->> 'reason' is null then raise exception 'TEST FAILED: publish %', row_to_json(s); end if;
  begin
    delete from public.scene_versions where id = s.id;
    raise exception 'TEST FAILED: deleted';
  exception when raise_exception then
    if sqlerrm like 'TEST FAILED%' then raise; end if;
  end;
  begin
    update public.scene_versions set status = 'candidate' where id = s.id;
    raise exception 'TEST FAILED: un-published';
  exception when raise_exception then
    if sqlerrm like 'TEST FAILED%' then raise; end if;
  end;
end $$;

-- UE5 premium path: its own queue, its own ready version alongside threejs.
do $$ declare u public.build_jobs; t public.build_jobs; s public.scene_versions; n integer; begin
  u := public.enqueue_build_job('10000000-0000-0000-0000-000000000001', 'ue5', 'premium-1');
  if u.renderer <> 'ue5' then raise exception 'TEST FAILED: renderer %', u.renderer; end if;
  -- A standard (threejs) worker never picks up a premium job.
  for t in select * from public.claim_next_build_job('worker-std', 900, 'threejs') loop
    if t.id = u.id then raise exception 'TEST FAILED: threejs claim took the ue5 job'; end if;
  end loop;
  select * into t from public.claim_next_build_job('worker-ue', 900, 'ue5');
  if t.id is distinct from u.id then raise exception 'TEST FAILED: ue5 claim returned %', row_to_json(t); end if;
  begin
    perform public.complete_build_job(u.id, 'worker-ue', null, null, null, null, '{"passed": true}');
    raise exception 'TEST FAILED: ue5 version without an artifact';
  exception when check_violation then null;
  end;
  s := public.complete_build_job(u.id, 'worker-ue', 'bbbbbbbb-0000-0000-0000-000000000001', null,
        'o/p/bbbbbbbb/thumbnail.webp', 'o/p/bbbbbbbb/validation.json', '{"passed": true, "renderer": "ue5"}',
        'o/p/bbbbbbbb/scene_spec.json', '1.0.0', '{"passed": true}', 'o/p/bbbbbbbb/ue5_build.zip', 'packaged');
  if s.renderer <> 'ue5' or s.glb_path is not null or s.ue5_delivery <> 'packaged' then
    raise exception 'TEST FAILED: ue5 candidate %', row_to_json(s);
  end if;
  s := public.publish_scene_version(s.id);
  select count(*) into n from public.scene_versions
   where project_id = '10000000-0000-0000-0000-000000000001' and status = 'ready';
  if n <> 2 then raise exception 'TEST FAILED: expected a ready threejs and a ready ue5 version, got %', n; end if;
end $$;

select 'build_jobs tests passed' as result;
