-- 每日轻推：每天挑 1~2 条「放了很久还没做」的待办推一下。
--
-- 原来是每隔几天把所有没做完的待办列成一长串推出来，条数一多就一条都不会点开；
-- 而且计时存在手机本地，两台手机会各推一遍。
--
-- 现在由数据库来挑、来记：
--   last_nudged_at —— 这条上次被推是什么时候。挑的时候最久没推过的优先，
--                     所以积压的会轮着来，不会有的一直抽不到。
--   「今天推过了」也看它：任何一条在今天推过，今天就不再挑 ——
--                     哪台手机先到点哪台推，别的手机拿到空的就不弹。
--
-- （0014 加过同名列、0015 又删了，那时是「每条待办各自的催促频率」，
--   跟这次的用法不一样，当时也没有数据。）

alter table tasks add column if not exists last_nudged_at timestamptz;

-- 挑今天要推的待办，并当场记上 last_nudged_at。
--
-- p_count     推几条，限制在 1~2
-- p_day_start 推送方「今天」零点（带时区），用来判断今天推过没有
--
-- 只挑：没完成、没删、不是循环待办、没设闹钟、记下来超过 7 天的。
-- 循环待办和设了闹钟的到点自己会响，再推是打扰；太新的不用催。
--
-- security invoker：按调用者的身份跑，RLS 照常生效，只碰得到自己的待办。
-- advisory lock：两台手机同一刻到点时排队，后来的那个看到「今天推过了」直接返回空。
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
      order by c.last_nudged_at asc nulls first, random()
      limit greatest(1, least(coalesce(p_count, 1), 2))
   )
  returning t.*;
end;
$$;
