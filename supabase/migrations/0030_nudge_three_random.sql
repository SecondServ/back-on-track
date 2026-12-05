-- 每日轻推改成：每天随机挑 3 条，越久没做的越容易被抽到（2026-12 他提的）。
--
-- 跟 0027 的区别：
--   - 上限从 2 条提到 3 条
--   - 不再严格「最久没推过的先来」轮流推，改成**按积压天数加权的随机**：
--     放了 60 天的被抽中的机会大约是放了 10 天的 6 倍，但新一点的也有机会露脸。
--     写法是 -ln(random()) / 权重 取最小的几个（加权随机抽样的标准做法）。
--   - 最近 3 天内推过的先不推，免得连着几天看到同一条
--
-- 仍然只挑：没完成、没删、不是循环待办、没设闹钟、记下来超过 7 天的。
create or replace function pick_nudge_tasks(p_count int, p_day_start timestamptz)
returns setof tasks
language plpgsql
security invoker
as $$
begin
  perform pg_advisory_xact_lock(hashtext('nudge:' || auth.uid()::text));

  if exists (
    select 1 from tasks
    where user_id = auth.uid() and last_nudged_at >= p_day_start
  ) then
    return;
  end if;

  return query
  update tasks t
     set last_nudged_at = now()
   where t.id in (
     select c.id from tasks c
      where c.user_id = auth.uid()
        and c.status = 'open'
        and c.deleted_at is null
        and c.recur_kind is null
        and not c.wants_reminder
        and c.created_at < now() - interval '7 days'
        and (c.last_nudged_at is null or c.last_nudged_at < now() - interval '3 days')
      order by -ln(greatest(random(), 1e-9))
               / greatest(extract(epoch from now() - c.created_at) / 86400.0, 1)
      limit greatest(1, least(coalesce(p_count, 1), 3))
   )
  returning t.*;
end;
$$;
