-- 新的笔记类型：创作（写文章用）。
--
-- 跟「选题」（content）的区别：选题是一个想法、一个角度；创作是正在写的那篇文章本身。
-- 只由他手动指定（在「创作」页按住说话、或在详情页改分类），AI 归类时不会自己选它。
--
-- 单独放一个文件：ALTER TYPE ... ADD VALUE 在同一个事务里新增并使用这个值会报错。
alter type capture_kind add value if not exists 'writing';
