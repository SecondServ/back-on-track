// 所见即所得的正文编辑器（像 Google Docs 那样直接在排好版的文字上改）。
//
// 原理：浏览器自带「可编辑区域」（contenteditable）。每一行是一个 <div class="rt-line">，
// 这一行是标题 / 清单 / 居中，记在它的 data-* 属性上；加粗是行里的 <b>。
// 存的时候把这些 div 翻译回 listtext.js 里约定的那串文字，读的时候反过来。
// 方框和圆点是用 CSS 画在行首的，不占正文里的字。

import { parseLine, formatLine, parseInline } from "./listtext.js?v=4";

const LINE = "rt-line";

// ── 文字 → 页面 ─────────────────────────────────────────────────────────

function lineElement(line) {
  const l = parseLine(line);
  const div = document.createElement("div");
  div.className = LINE;
  setAttrs(div, l);
  for (const run of parseInline(l.content)) {
    const node = document.createTextNode(run.text);
    if (run.bold) { const b = document.createElement("b"); b.append(node); div.append(b); }
    else div.append(node);
  }
  if (!div.textContent) div.append(document.createElement("br")); // 空行也要占一行高、能放光标
  return div;
}

function setAttrs(div, { align = "left", block = "p", checked = false, indent = 0 }) {
  div.dataset.block = block;
  div.dataset.align = align;
  if (block === "check") div.dataset.checked = String(!!checked); else delete div.dataset.checked;
  if ((block === "check" || block === "bullet") && indent > 0) {
    div.dataset.indent = String(indent);
    div.style.marginLeft = `${indent * 0.5}em`;
  } else {
    delete div.dataset.indent;
    div.style.marginLeft = "";
  }
}

function attrsOf(div) {
  return {
    align: div.dataset?.align || "left",
    block: div.dataset?.block || "p",
    checked: div.dataset?.checked === "true",
    indent: Number(div.dataset?.indent || 0),
  };
}

// ── 页面 → 文字 ─────────────────────────────────────────────────────────

const BLOCK_TAGS = new Set(["DIV", "P", "H1", "H2", "H3", "H4", "LI", "UL", "OL", "BLOCKQUOTE", "PRE"]);

function isBold(el) {
  if (el.tagName === "B" || el.tagName === "STRONG") return true;
  const w = el.style?.fontWeight;
  return w === "bold" || Number(w) >= 600;
}

/**
 * 把一个行 div 的内容拆成若干行（粘贴进来的东西里可能夹着 <br> 或者嵌套的 div）。
 * 每行是一串 [{text, bold}]。
 */
function collectLines(root) {
  const lines = [[]];
  const walk = (node, bold) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        lines[lines.length - 1].push({ text: child.data, bold });
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.tagName === "BR") {
          // 行末那个占位的 <br> 不算换行
          if (child.nextSibling || child.parentNode !== root) lines.push([]);
          continue;
        }
        const block = BLOCK_TAGS.has(child.tagName);
        if (block && lines[lines.length - 1].length) lines.push([]);
        walk(child, bold || isBold(child));
        if (block) lines.push([]);
      }
    }
  };
  walk(root, false);
  while (lines.length > 1 && !lines[lines.length - 1].length) lines.pop();
  return lines;
}

function runsToText(runs) {
  // 合并相邻的同类片段，再给加粗的包上 **；首尾空格挪到星号外面（「** 字**」不算加粗）
  const merged = [];
  for (const r of runs) {
    const text = r.text.replace(/ /g, " ").replace(/[​﻿]/g, "");
    if (!text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.bold === r.bold) prev.text += text;
    else merged.push({ text, bold: r.bold && text.trim() !== "" });
  }
  return merged.map(({ text, bold }) => {
    if (!bold) return text;
    const m = /^(\s*)(.*?)(\s*)$/s.exec(text);
    return `${m[1]}**${m[2]}**${m[3]}`;
  }).join("");
}

export function serialize(editorEl) {
  const out = [];
  for (const node of editorEl.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.data) out.push(runsToText([{ text: node.data, bold: false }]));
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    if (node.tagName === "BR") { out.push(""); continue; }
    const attrs = node.classList.contains(LINE) ? attrsOf(node) : { align: "left", block: "p" };
    collectLines(node).forEach((runs, i) => {
      // 一个 div 里拆出来好几行时，后面几行沿用格式，但新方框不打勾
      const a = i === 0 ? attrs : { ...attrs, checked: false };
      out.push(formatLine({ ...a, content: runsToText(runs) }));
    });
  }
  return out.join("\n");
}

// ── 光标 / 选区工具 ──────────────────────────────────────────────────────

function lineOf(node, editorEl) {
  while (node && node.parentNode !== editorEl) node = node.parentNode;
  return node && node.nodeType === Node.ELEMENT_NODE ? node : null;
}

function selectedLines(editorEl) {
  const sel = getSelection();
  if (!sel.rangeCount) return [];
  const r = sel.getRangeAt(0);
  if (!editorEl.contains(r.commonAncestorContainer)) return [];
  const first = lineOf(r.startContainer, editorEl) ?? editorEl.firstElementChild;
  const last = lineOf(r.endContainer, editorEl) ?? first;
  const out = [];
  for (let n = first; n; n = n.nextElementSibling) { out.push(n); if (n === last) break; }
  return out;
}

function caretAtLineStart(line) {
  const sel = getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return false;
  const r = document.createRange();
  r.selectNodeContents(line);
  r.setEnd(sel.anchorNode, sel.anchorOffset);
  return r.toString().length === 0;
}

function placeCaret(node, offset) {
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

/** 光标在第几行第几个字 —— 换成新内容后尽量把光标放回原处 */
function caretPosition(editorEl) {
  const sel = getSelection();
  if (!sel.rangeCount || !editorEl.contains(sel.anchorNode)) return null;
  const line = lineOf(sel.anchorNode, editorEl);
  if (!line) return null;
  const r = document.createRange();
  r.selectNodeContents(line);
  r.setEnd(sel.anchorNode, sel.anchorOffset);
  return { index: [...editorEl.children].indexOf(line), offset: r.toString().length };
}

function restoreCaret(editorEl, pos) {
  if (!pos) return;
  const line = editorEl.children[Math.min(pos.index, editorEl.children.length - 1)];
  if (!line) return;
  let left = pos.offset;
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    if (left <= t.data.length) return placeCaret(t, left);
    left -= t.data.length;
  }
  placeCaret(line, line.childNodes.length);
}

// ── 编辑器 ─────────────────────────────────────────────────────────────

/**
 * 建一个编辑器。onChange() 在内容被改动后调用（打字、点方框、改格式都算）。
 * 返回 { el, getText, setText, setBlock, setAlign, toggleList, bold, state }
 */
export function createEditor(text, onChange) {
  const el = document.createElement("div");
  el.className = "rt-editor";
  el.contentEditable = "true";
  el.spellcheck = false;
  el.setAttribute("role", "textbox");
  el.setAttribute("aria-multiline", "true");

  const changed = () => onChange?.();

  function setText(t, keepCaret = false) {
    const pos = keepCaret ? caretPosition(el) : null;
    el.replaceChildren(...t.split("\n").map(lineElement));
    if (keepCaret) restoreCaret(el, pos);
  }
  setText(text);

  /** 浏览器有时把字直接打在最外层（全删光之后再打字时），包回行 div 里 */
  function normalize() {
    const stray = [...el.childNodes].filter((n) =>
      n.nodeType === Node.TEXT_NODE || (n.nodeType === Node.ELEMENT_NODE && !n.classList.contains(LINE) && n.tagName !== "DIV"));
    if (!stray.length && el.children.length) {
      for (const d of el.children) if (!d.classList.contains(LINE)) { d.className = LINE; setAttrs(d, attrsOf(d)); }
      return;
    }
    const sel = getSelection();
    const anchor = sel.rangeCount ? [sel.anchorNode, sel.anchorOffset] : null;
    let current = null;
    for (const n of [...el.childNodes]) {
      if (n.nodeType === Node.ELEMENT_NODE && n.tagName === "DIV") {
        current = null;
        if (!n.classList.contains(LINE)) { n.className = LINE; setAttrs(n, attrsOf(n)); }
        continue;
      }
      if (!current) {
        current = document.createElement("div");
        current.className = LINE;
        setAttrs(current, {});
        el.insertBefore(current, n);
      }
      current.append(n);
    }
    if (!el.children.length) el.append(lineElement(""));
    if (anchor && el.contains(anchor[0])) placeCaret(anchor[0], anchor[1]);
  }

  el.addEventListener("input", () => { normalize(); changed(); });

  // 点行首的方框：打勾 / 取消。方框是画出来的（不是正文里的字），所以按点的位置判断
  el.addEventListener("mousedown", (e) => {
    const line = e.target.closest?.(`.${LINE}[data-block=check]`);
    if (!line || line.parentNode !== el) return;
    const box = line.getBoundingClientRect();
    const x = getComputedStyle(line).direction === "rtl" ? box.right - e.clientX : e.clientX - box.left;
    if (line.dataset.align === "left" ? x > 26 : !hitCenteredBox(line, e)) return;
    e.preventDefault();
    line.dataset.checked = String(line.dataset.checked !== "true");
    changed();
  });

  // 居中 / 居右的清单，方框跟着文字走，位置要现算
  function hitCenteredBox(line, e) {
    const r = document.createRange();
    r.selectNodeContents(line);
    const rects = r.getClientRects();
    if (!rects.length) return false;
    const first = rects[0];
    return e.clientX >= first.left - 28 && e.clientX <= first.left && e.clientY >= first.top - 4 && e.clientY <= first.bottom + 4;
  }

  el.addEventListener("keydown", (e) => {
    // isComposing = 正在用输入法打拼音，这时的回车 / 退格是给输入法的，不能拦
    if (e.isComposing || e.keyCode === 229) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.shiftKey && e.key.toLowerCase() === "b") { e.preventDefault(); bold(); return; }
    if (e.key === "Enter") { e.preventDefault(); splitLine(); return; }
    if (e.key === "Backspace") {
      const [line] = selectedLines(el);
      if (!line || !caretAtLineStart(line)) return;
      // 行首退格：先去掉这一行的格式（清单 → 正文、标题 → 正文、居中 → 靠左），
      // 已经是普通正文了才真的跟上一行合并
      const a = attrsOf(line);
      if (a.block !== "p") { e.preventDefault(); setAttrs(line, { ...a, block: "p", checked: false, indent: 0 }); changed(); }
      else if (a.align !== "left") { e.preventDefault(); setAttrs(line, { ...a, align: "left" }); changed(); }
    }
  });

  /**
   * 回车。自己处理而不交给浏览器：浏览器会把标题、打了勾的状态一起复制到新行。
   *   清单项里回车 → 新行接着是没打勾的方框 / 圆点
   *   空的清单项上回车 → 退出清单
   *   标题末尾回车 → 新行是正文
   *   对齐方式沿用
   */
  function splitLine() {
    const sel = getSelection();
    if (!sel.rangeCount) return;
    if (!sel.isCollapsed) sel.deleteFromDocument();
    let line = lineOf(sel.anchorNode, el);
    if (!line) { normalize(); line = lineOf(sel.anchorNode, el) ?? el.lastElementChild; }
    const a = attrsOf(line);
    if ((a.block === "check" || a.block === "bullet") && !line.textContent.trim()) {
      setAttrs(line, { ...a, block: "p", checked: false, indent: 0 });
      changed();
      return;
    }
    const tail = document.createRange();
    tail.setStart(sel.anchorNode, sel.anchorOffset);
    tail.setEnd(line, line.childNodes.length);
    const frag = tail.extractContents();
    const next = document.createElement("div");
    next.className = LINE;
    const list = a.block === "check" || a.block === "bullet";
    setAttrs(next, { align: a.align, block: list ? a.block : "p", checked: false, indent: list ? a.indent : 0 });
    next.append(frag);
    // 拆出来的部分可能只剩一个空的 <b>，或者两边都空了 —— 空行要有个 <br> 才能放光标
    for (const d of [line, next]) {
      if (!d.textContent) d.replaceChildren(document.createElement("br"));
    }
    line.after(next);
    const first = document.createTreeWalker(next, NodeFilter.SHOW_TEXT).nextNode();
    placeCaret(first ?? next, 0);
    next.scrollIntoView({ block: "nearest" });
    changed();
  }

  // 粘贴：只要文字，不要别的网页带过来的字体颜色。粘进来的 Markdown 照样认得出格式
  el.addEventListener("paste", (e) => {
    e.preventDefault();
    const text = (e.clipboardData?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n");
    if (!text) return;
    if (!text.includes("\n")) { document.execCommand("insertText", false, text); return; }
    const sel = getSelection();
    if (!sel.isCollapsed) sel.deleteFromDocument();
    const line = lineOf(sel.anchorNode, el);
    if (!line) return;
    const tail = document.createRange();
    tail.setStart(sel.anchorNode, sel.anchorOffset);
    tail.setEnd(line, line.childNodes.length);
    const rest = tail.extractContents();
    const parts = text.split("\n");
    // 第一行接在光标处，用原来这一行的格式
    for (const run of parseInline(parts[0])) {
      const t = document.createTextNode(run.text);
      if (run.bold) { const b = document.createElement("b"); b.append(t); line.append(b); } else line.append(t);
    }
    if (!line.textContent) line.replaceChildren(document.createElement("br"));
    let after = line;
    for (const p of parts.slice(1)) {
      const d = lineElement(p);
      after.after(d);
      after = d;
    }
    // 光标放在粘进来的最后一个字后面，原来光标后面的那截接在后头
    if (after.lastChild?.tagName === "BR" && rest.textContent) after.lastChild.remove();
    const endNode = after.lastChild ?? after;
    const endOffset = endNode.nodeType === Node.TEXT_NODE ? endNode.data.length : endNode.childNodes.length;
    after.append(rest);
    placeCaret(endNode, endOffset);
    changed();
  });

  // ── 工具栏动作 ──

  function bold() {
    el.focus();
    document.execCommand("styleWithCSS", false, false);
    document.execCommand("bold");
    changed();
  }

  /** 字号：p 正文 / h1 大标题 / h2 中标题 / h3 小标题 */
  function setBlock(block) {
    const lines = selectedLines(el);
    for (const l of lines) setAttrs(l, { ...attrsOf(l), block, checked: false, indent: 0 });
    if (lines.length) changed();
  }

  function setAlign(align) {
    const lines = selectedLines(el);
    for (const l of lines) setAttrs(l, { ...attrsOf(l), align });
    if (lines.length) changed();
  }

  /** 清单 / 圆点：选中的几行都已经是这种了就去掉，否则全变成这种 */
  function toggleList(kind) {
    const lines = selectedLines(el);
    if (!lines.length) return;
    const removing = lines.every((l) => attrsOf(l).block === kind);
    for (const l of lines) setAttrs(l, { ...attrsOf(l), block: removing ? "p" : kind, checked: false, indent: 0 });
    changed();
  }

  /** 光标所在行的格式，给工具栏显示「现在是什么」 */
  function state() {
    const [line] = selectedLines(el);
    const a = line ? attrsOf(line) : { block: "p", align: "left" };
    return { ...a, bold: document.queryCommandState?.("bold") ?? false };
  }

  return { el, getText: () => serialize(el), setText, setBlock, setAlign, toggleList, bold, state };
}

/** 只读的排版结果（冲突提示里「看看另一边的版本」用） */
export function renderStatic(text) {
  const div = document.createElement("div");
  div.className = "rt-editor rt-static";
  div.append(...text.split("\n").map(lineElement));
  return div;
}
