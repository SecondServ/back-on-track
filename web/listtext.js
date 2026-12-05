// 正文的格式规则。手机（Android ui/ListText.kt）和网页按同一套规则读写，
// 所以哪边加的格式，另一边都能原样显示，改字也不会把格式弄丢。
//
// 存的是一串普通文字（Markdown 写法 + 一个自己约定的对齐记号），一行一段：
//
//   {居中} 这一行居中        对齐记号只能在行首；{居右} 是靠右，不写就是靠左
//   # 大标题                 字号四档：# 大标题、## 中标题、### 小标题、不写就是正文
//   ## 中标题
//   ### 小标题
//   - [ ] 买牛奶             没打勾的方框
//   - [x] 交房租             打了勾的方框
//   - 一个要点               圆点（「• 」开头也算），前面可以有空格缩进
//   这里有**加粗**的字        加粗：两个星号包起来
//
// 对齐记号可以跟标题、清单一起用：「{居中} # 标题」「{居右} - [ ] 事情」。
// 标题和清单不能叠在同一行。

export const ALIGN_MARK = { center: "{居中} ", right: "{居右} " };
const ALIGN_RE = /^\{(居中|居右)\} /;
const HEADING_RE = /^(#{1,3}) /;
const CHECK_RE = /^(\s*)- \[( |x|X)\] /;
const BULLET_RE = /^(\s*)[-•] /;
const BOLD_RE = /\*\*(.+?)\*\*/g;

/**
 * 拆一行：{ align, block, checked, indent, content }
 * block ∈ p（正文）| h1 | h2 | h3 | check | bullet；content 是去掉行首记号之后剩下的（还带着 ** 加粗）
 */
export function parseLine(line) {
  let align = "left";
  let rest = line;
  const a = ALIGN_RE.exec(rest);
  if (a) { align = a[1] === "居中" ? "center" : "right"; rest = rest.slice(a[0].length); }
  let m = HEADING_RE.exec(rest);
  if (m) return { align, block: `h${m[1].length}`, checked: false, indent: 0, content: rest.slice(m[0].length) };
  m = CHECK_RE.exec(rest);
  if (m) return { align, block: "check", checked: m[2] !== " ", indent: m[1].length, content: rest.slice(m[0].length) };
  m = BULLET_RE.exec(rest);
  if (m) return { align, block: "bullet", checked: false, indent: m[1].length, content: rest.slice(m[0].length) };
  return { align, block: "p", checked: false, indent: 0, content: rest };
}

/** parseLine 的反过程 */
export function formatLine({ align = "left", block = "p", checked = false, indent = 0, content = "" }) {
  const lead = ALIGN_MARK[align] ?? "";
  const pad = " ".repeat(indent);
  switch (block) {
    case "h1": return lead + "# " + content;
    case "h2": return lead + "## " + content;
    case "h3": return lead + "### " + content;
    case "check": return lead + pad + (checked ? "- [x] " : "- [ ] ") + content;
    case "bullet": return lead + pad + "- " + content;
    default: return lead + content;
  }
}

/** 一行里的加粗：拆成 [{ text, bold }]，没有加粗就是一段 */
export function parseInline(content) {
  const runs = [];
  let last = 0;
  for (const m of content.matchAll(BOLD_RE)) {
    if (m.index > last) runs.push({ text: content.slice(last, m.index), bold: false });
    runs.push({ text: m[1], bold: true });
    last = m.index + m[0].length;
  }
  if (last < content.length) runs.push({ text: content.slice(last), bold: false });
  return runs;
}

/** 列表页的预览：去掉所有记号，换成看得懂的样子，不露出方括号和星号 */
export function listPreview(text) {
  return text.split("\n").map((line) => {
    const l = parseLine(line);
    const body = l.content.replace(BOLD_RE, "$1");
    if (l.block === "bullet") return "· " + body;
    if (l.block === "check") return (l.checked ? "✓ " : "○ ") + body;
    return body;
  }).join("\n");
}
