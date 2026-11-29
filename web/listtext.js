// 正文里的清单：方框（可以打勾）和圆点。规则跟 Android 端 ui/ListText.kt 完全一致。
//
// 存的是 Markdown 写法，一行一项：
//   「- [ ] 买牛奶」 没打勾的方框
//   「- [x] 交房租」 打了勾的
//   「- 一个要点」   圆点（「• 」开头也算）
// 前面可以有空格缩进。

const CHECK_RE = /^(\s*)- \[( |x|X)\] /;
const BULLET_RE = /^(\s*)[-•] /;

/** 一行的清单标记；不是清单行返回 null。prefixLen 是「- [ ] 」或「- 」连同缩进占几个字 */
export function markerOf(line) {
  let m = CHECK_RE.exec(line);
  if (m) return { kind: "check", checked: m[2] !== " ", indent: m[1].length, prefixLen: m[0].length };
  m = BULLET_RE.exec(line);
  if (m) return { kind: "bullet", checked: false, indent: m[1].length, prefixLen: m[0].length };
  return null;
}

/** 列表页的预览：把标记换成看得懂的样子，不露出方括号（同 listPreview） */
export function listPreview(text) {
  return text.split("\n").map((line) => {
    const m = markerOf(line);
    if (!m) return line;
    const body = line.slice(m.prefixLen);
    if (m.kind === "bullet") return "· " + body;
    return (m.checked ? "✓ " : "○ ") + body;
  }).join("\n");
}

/** 把第 lineIndex 行的「- [ ]」和「- [x]」互换，返回新全文 */
export function toggleCheckAt(text, lineIndex) {
  const lines = text.split("\n");
  const line = lines[lineIndex];
  const m = line != null && markerOf(line);
  if (!m || m.kind !== "check") return text;
  const i = m.indent + 3; // 「- [」之后那个字
  lines[lineIndex] = line.slice(0, i) + (line[i] === " " ? "x" : " ") + line.slice(i + 1);
  return lines.join("\n");
}

/**
 * 只读视图：每行一个 <div>，清单行前面放一个真的复选框，点了就回调 onToggle(行号)。
 * 用 textContent 填字，正文里就算有尖括号也不会被当成网页代码执行。
 */
export function renderListText(container, text, onToggle) {
  container.replaceChildren();
  text.split("\n").forEach((line, idx) => {
    const row = document.createElement("div");
    row.className = "lt-line";
    const m = markerOf(line);
    if (!m) {
      row.textContent = line || " "; // 空行也占一行高
    } else {
      row.style.paddingLeft = `${m.indent * 0.5}em`;
      if (m.kind === "bullet") {
        row.classList.add("lt-bullet");
        const dot = document.createElement("span");
        dot.className = "lt-dot";
        dot.setAttribute("aria-hidden", "true");
        row.append(dot, document.createTextNode(line.slice(m.prefixLen)));
      } else {
        row.classList.add("lt-check");
        if (m.checked) row.classList.add("lt-done");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = m.checked;
        box.addEventListener("click", (e) => { e.stopPropagation(); onToggle(idx); });
        const label = document.createElement("span");
        label.textContent = line.slice(m.prefixLen) || " ";
        row.append(box, label);
      }
    }
    container.append(row);
  });
}

/** 光标 / 选区所在的那几行：[起点, 终点) 的字符下标范围，按行切好 */
function touchedLines(text, selStart, selEnd) {
  const out = [];
  let start = 0;
  for (const line of text.split("\n")) {
    if (start <= selEnd && start + line.length >= selStart) out.push({ start, line });
    start += line.length + 1;
  }
  return out;
}

/**
 * 工具栏按钮：把选中的几行（没选就是光标那行）变成方框 / 圆点；
 * 已经全是这种了就去掉。返回 { text, selStart, selEnd }（同 toggleListKind）。
 */
export function toggleListKind(text, selStart, selEnd, kind) {
  const touched = touchedLines(text, selStart, selEnd);
  if (!touched.length) return { text, selStart, selEnd };
  const removing = touched.every(({ line }) => markerOf(line)?.kind === kind);
  let out = "", prev = 0, startShift = 0, endShift = 0;
  for (const { start, line } of touched) {
    out += text.slice(prev, start);
    const m = markerOf(line);
    const indent = line.match(/^[ \t]*/)[0];
    const body = m ? line.slice(m.prefixLen) : line.slice(indent.length);
    const prefix = removing ? "" : kind === "check" ? "- [ ] " : "- ";
    const delta = indent.length + prefix.length - (m ? m.prefixLen : indent.length);
    out += indent + prefix + body;
    if (start <= selStart) startShift += delta;
    if (start <= selEnd) endShift += delta;
    prev = start + line.length;
  }
  out += text.slice(prev);
  const clamp = (n) => Math.max(0, Math.min(out.length, n));
  return { text: out, selStart: clamp(selStart + startShift), selEnd: clamp(selEnd + endShift) };
}

/**
 * 在清单行里按回车时该插入什么（同 continueList）：
 *   清单项末尾回车 → 下一行自动带上方框 / 圆点（新方框总是没打勾的）
 *   空的清单项上回车 → 退出清单：去掉这一行的标记
 * 返回 null 表示不是清单行，让浏览器照常换行。
 */
export function enterInList(text, caret) {
  const lineStart = text.lastIndexOf("\n", caret - 1) + 1;
  let lineEnd = text.indexOf("\n", caret);
  if (lineEnd < 0) lineEnd = text.length;
  const before = text.slice(lineStart, caret);
  const m = markerOf(text.slice(lineStart, lineEnd));
  if (!m || before.length < m.prefixLen) return null;
  if (lineEnd - lineStart === m.prefixLen) {
    return { removeFrom: lineStart, removeTo: lineEnd, insert: "" };
  }
  const prefix = " ".repeat(m.indent) + (m.kind === "check" ? "- [ ] " : "- ");
  return { removeFrom: caret, removeTo: caret, insert: "\n" + prefix };
}
