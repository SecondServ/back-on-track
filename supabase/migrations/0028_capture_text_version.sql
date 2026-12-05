-- 正文的「第几版」：手机和网页都能改同一条笔记，靠它防止互相覆盖。
--
-- 以前谁后存谁赢：手机上改了一句、网页上还开着旧的那版接着改，
-- 网页一保存就把手机那句盖掉了，而且谁都不会发现。
--
-- 现在每次正文变了，text_version 自动 +1（由下面的触发器做，客户端不用管）。
-- 客户端保存时带上「我是在第几版的基础上改的」：
--   PATCH captures?id=eq.X&text_version=eq.N
-- 如果这期间另一边已经存过（版本变了），这次更新一行都匹配不上、什么也不改，
-- 客户端就知道「有冲突」，把两版都拿给人看、让人选，而不是悄悄覆盖。
-- 两边开着的页面也会隔几秒看一眼版本号，变了就自动刷新成最新的。
--
-- 服务端函数（重新处理、追加语音）改正文时同样会 +1，所以开着的页面也能看到。
-- 老版本的 App 不带版本号保存也照样能存（只是没有冲突保护），触发器照样 +1。

alter table captures add column if not exists text_version int not null default 0;

create or replace function bump_capture_text_version()
returns trigger
language plpgsql
as $$
begin
  if new.corrected_text is distinct from old.corrected_text
     or new.final_text is distinct from old.final_text then
    new.text_version := old.text_version + 1;
  else
    -- 只改了心情、分类之类：版本号不动（客户端也不该自己改它）
    new.text_version := old.text_version;
  end if;
  return new;
end;
$$;

drop trigger if exists captures_bump_text_version on captures;
create trigger captures_bump_text_version
  before update on captures
  for each row execute function bump_capture_text_version();
