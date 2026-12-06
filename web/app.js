// 网页版的界面逻辑。没有框架：页面结构在 index.html，这里只负责填数据、响应点击。
//
// 地址栏 # 后面那段决定显示什么（这样刷新、前进后退都不会丢位置）：
//   #/records/<分类>          记录列表
//   #/records/<分类>/<记录id> 列表 + 打开那一条
//   #/tasks                   待办

import * as api from "./api.js?v=4";
import { listPreview } from "./listtext.js?v=4";
import { createEditor, renderStatic } from "./editor.js?v=4";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const FILTER_TABS = [
  ["all", "全部"], ["memo", "备忘"], ["writing", "创作"], ["idea", "灵感"], ["content", "选题"],
  ["diary", "日记"], ["meal", "饮食"], ["ask", "提问"],
];

export function kindLabel(kind) {
  return ({ task: "待办", meal: "饮食", content: "选题", writing: "创作", memo: "备忘", note: "备忘",
    idea: "灵感", diary: "日记", ask: "问题", inbox: "待分类" })[kind] ?? (kind ? "待分类" : "处理中");
}

// ── 时间显示（按这台电脑的时区） ────────────────────────────────────────

const WEEK = ["日", "一", "二", "三", "四", "五", "六"];
function fmtDate(iso, withTime = true) {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  let s = (d.getFullYear() !== now.getFullYear() ? `${d.getFullYear()}年` : "") +
    `${d.getMonth() + 1}月${d.getDate()}日 周${WEEK[d.getDay()]}`;
  if (withTime) s += ` ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return s;
}
/** logged_on 跟录音是同一天就不用特意说「记的是哪天」 */
function loggedOnDiffers(c) {
  if (!c.logged_on) return false;
  const d = new Date(c.created_at);
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return ymd !== c.logged_on;
}
/** logged_on 是「这条说的是哪天」，形如 2026-11-27，按当天理解，不做时区换算 */
function fmtDay(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  return fmtDate(new Date(y, m - 1, d).toISOString(), false);
}

let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

const errText = (e) => (e?.message ?? String(e)).slice(0, 120);

// ── 状态 ───────────────────────────────────────────────────────────────

const state = {
  filter: "all",
  q: "",
  rows: [],
  total: 0,
  loadSeq: 0,          // 防止慢的旧请求回来覆盖新结果
  openId: null,
  diaryUnlocked: false, // 只存在内存里：刷新 / 关标签页就重新上锁
};

// 正在看 / 编辑的那条
const doc = {
  capture: null,
  saved: "",      // 库里第 version 版的正文
  version: 0,     // text_version：库里每次正文变了自动 +1
  ed: null,       // 编辑器（editor.js）
  timer: null,    // 自动保存的倒计时
  saving: null,   // 正在存的那次请求
  poll: null,     // 定时看版本号
  conflict: null, // 两边都改了时：{ text, version, fresh } 是另一边那版
};

// ── 路由 ───────────────────────────────────────────────────────────────

function parseHash() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (parts[0] === "tasks") return { view: "tasks" };
  const filter = FILTER_TABS.some(([k]) => k === parts[1]) ? parts[1] : "all";
  return { view: "records", filter, id: parts[2] ?? null };
}

function go(hash) {
  if (location.hash !== hash) location.hash = hash;
  else route();
}

async function route() {
  if (!api.isLoggedIn()) return showLogin();
  showApp();
  const r = parseHash();
  document.querySelectorAll(".tabs a").forEach((a) =>
    a.classList.toggle("active", a.dataset.tab === r.view));
  $("records").hidden = r.view !== "records";
  $("tasks").hidden = r.view !== "tasks";

  if (r.view === "tasks") {
    await flushSave();
    return loadTasks();
  }

  // 日记分类：先过密码这一关，过不了就退回「全部」
  if (r.filter === "diary" && !state.diaryUnlocked) {
    if (!(await askUnlock())) return go("#/records/all");
  }

  if (r.filter !== state.filter || !state.rows.length) {
    state.filter = r.filter;
    renderFilters();
    loadList(true);
  }
  $("lock-diary").hidden = !state.diaryUnlocked;

  $("records").classList.toggle("has-detail", !!r.id);
  if (r.id !== state.openId) await openDetail(r.id);
}

// ── 登录 / 退出 ─────────────────────────────────────────────────────────

function showLogin() {
  $("app").hidden = true;
  $("login").hidden = false;
}
function showApp() {
  $("login").hidden = true;
  $("app").hidden = false;
  $("who").textContent = api.currentUser()?.email ?? "";
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const btn = f.querySelector("button");
  $("login-error").textContent = "";
  btn.disabled = true;
  try {
    await api.signIn(f.email.value.trim(), f.password.value);
    f.password.value = "";
    route();
  } catch (err) {
    $("login-error").textContent = err.status === 400
      ? "邮箱或密码不对" : `登录失败：${errText(err)}`;
  } finally { btn.disabled = false; }
});

$("logout").addEventListener("click", async () => {
  await flushSave();
  state.diaryUnlocked = false;
  state.rows = [];
  state.openId = null;
  await api.signOut();
});

// 换票失败（凭据真的作废了）或在别的标签页退出了：回登录页
api.onSessionChange((s) => {
  if (!s) {
    state.diaryUnlocked = false;
    state.rows = [];
    state.openId = null;
    clearDetail();
    showLogin();
  }
});

// ── 日记解锁 ───────────────────────────────────────────────────────────

function askUnlock() {
  const dlg = $("unlock");
  const form = $("unlock-form");
  $("unlock-error").textContent = "";
  form.password.value = "";
  return new Promise((resolve) => {
    const done = (ok) => {
      form.removeEventListener("submit", onSubmit);
      $("unlock-cancel").removeEventListener("click", onCancel);
      dlg.removeEventListener("cancel", onCancel);
      dlg.close();
      resolve(ok);
    };
    const onCancel = (e) => { e?.preventDefault(); done(false); };
    const onSubmit = async (e) => {
      e.preventDefault();
      const btn = form.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        if (await api.verifyPassword(form.password.value)) {
          state.diaryUnlocked = true;
          form.password.value = "";
          done(true);
        } else {
          $("unlock-error").textContent = "密码不对";
          form.password.select();
        }
      } catch (err) {
        $("unlock-error").textContent = `没验证成：${errText(err)}`;
      } finally { btn.disabled = false; }
    };
    form.addEventListener("submit", onSubmit);
    $("unlock-cancel").addEventListener("click", onCancel);
    dlg.addEventListener("cancel", onCancel);
    dlg.showModal();
    form.password.focus();
  });
}

$("lock-diary").addEventListener("click", async () => {
  await flushSave();
  state.diaryUnlocked = false;
  state.rows = [];
  // 屏幕上残留的日记内容一并清掉
  if (doc.capture?.kind === "diary") { state.openId = null; clearDetail(); }
  go("#/records/all");
});

// ── 记录列表 ───────────────────────────────────────────────────────────

function renderFilters() {
  const box = $("filters");
  box.replaceChildren(...FILTER_TABS.map(([key, label]) => {
    const a = el("a", "chip" + (key === state.filter ? " active" : ""), label);
    a.href = `#/records/${key}`;
    a.setAttribute("role", "tab");
    if (key === "diary" && !state.diaryUnlocked) a.title = "需要再输一次密码";
    return a;
  }));
}

async function loadList(reset) {
  const seq = ++state.loadSeq;
  const offset = reset ? 0 : state.rows.length;
  $("list-status").textContent = "加载中…";
  if (reset) $("more").hidden = true;
  try {
    const { rows, total } = await api.listCaptures({ filter: state.filter, q: state.q, offset });
    if (seq !== state.loadSeq) return;
    state.rows = reset ? rows : state.rows.concat(rows);
    state.total = total;
    renderList();
  } catch (e) {
    if (seq !== state.loadSeq) return;
    $("list-status").textContent = `没加载出来：${errText(e)}`;
  }
}

function renderList() {
  const ul = $("list");
  ul.replaceChildren(...state.rows.map((c) => {
    const li = el("li", "item" + (c.id === state.openId ? " active" : ""));
    const a = el("a");
    a.href = `#/records/${state.filter}/${c.id}`;
    const text = c.corrected_text ?? c.final_text ?? "";
    const title = c.summary?.trim() || text.split("\n")[0].slice(0, 40) || "（还没有文字）";
    a.append(el("div", "item-title", title));
    const preview = listPreview(text).trim();
    if (preview && preview !== title) a.append(el("div", "item-preview", preview));
    const meta = el("div", "item-meta");
    if (state.filter === "all" || state.filter === "memo") meta.append(el("span", `kind k-${c.kind ?? "none"}`, kindLabel(c.kind)));
    meta.append(el("span", null, loggedOnDiffers(c) ? `记的是 ${fmtDay(c.logged_on)}` : fmtDate(c.created_at)));
    if (c.asr_error) meta.append(el("span", "bad", "处理失败"));
    else if (c.asr_status && c.asr_status !== "done") meta.append(el("span", "warn", "转写中"));
    a.append(meta);
    li.append(a);
    return li;
  }));
  const shown = state.rows.length;
  $("list-status").textContent = state.total === 0
    ? (state.q ? "没搜到" : "这个分类还没有记录")
    : `共 ${state.total} 条${shown < state.total ? `，已显示 ${shown}` : ""}`;
  $("more").hidden = shown >= state.total;
}

$("more").addEventListener("click", () => loadList(false));

let searchTimer;
$("search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.q = e.target.value; loadList(true); }, 300);
});

// ── 详情 + 编辑 ────────────────────────────────────────────────────────
//
// 同步规则（跟手机 App 一样）：
//   · 停手 1 秒自动存。存的时候带上「我是在第几版上改的」，库里已经不是这一版就不写。
//   · 开着的笔记每 3 秒看一眼版本号。另一边存过了：
//       我这边没有没存的改动 → 直接换成最新的（光标尽量留在原处）
//       我这边也改了        → 停下自动保存，弹出提示，两版都给你看、你来选
//     这样两边永远不会悄悄互相覆盖。

const POLL_MS = 3000;

function clearDetail() {
  stopPoll();
  doc.capture = null;
  doc.ed = null;
  doc.conflict = null;
  $("detail").replaceChildren(el("p", "muted empty-hint", "在左边选一条记录"));
}

const textOf = (c) => c.corrected_text ?? c.final_text ?? "";
const isDirty = () => !!doc.ed && doc.ed.getText() !== doc.saved;

async function openDetail(id) {
  await flushSave();
  stopPoll();
  state.openId = id;
  document.querySelectorAll("#list .item").forEach((li) =>
    li.classList.toggle("active", li.querySelector("a")?.getAttribute("href")?.endsWith("/" + id)));
  if (!id) return clearDetail();

  const pane = $("detail");
  doc.capture = null;
  doc.ed = null;
  doc.conflict = null;
  pane.replaceChildren(el("p", "muted", "加载中…"));
  let c;
  try { c = await api.getCapture(id); }
  catch (e) { pane.replaceChildren(el("p", "error", `没打开：${errText(e)}`)); return; }
  if (state.openId !== id) return;
  if (!c) { pane.replaceChildren(el("p", "muted", "这条记录不存在，可能已经删掉了")); return; }

  // 从待办点「来源」、或者直接粘贴链接打开的日记，同样要先解锁
  if (c.kind === "diary" && !state.diaryUnlocked) {
    pane.replaceChildren(el("p", "muted", "这是一篇日记，需要先解锁"));
    if (!(await askUnlock())) { clearDetail(); state.openId = null; return; }
    $("lock-diary").hidden = false;
  }

  doc.capture = c;
  doc.sent = [];
  doc.saved = textOf(c);
  doc.version = c.text_version ?? 0;
  renderDetail();
  startPoll();
}

function toolButton(label, title, onClick, cls = "") {
  const b = el("button", `tool ${cls}`.trim(), label);
  b.type = "button";
  b.title = title;
  // 按下时别让编辑区失去焦点 —— 否则选中的字就没了，按钮不知道该作用到哪
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", () => { onClick(); updateToolbar(); });
  return b;
}

function renderDetail() {
  const c = doc.capture;
  const pane = $("detail");
  pane.replaceChildren();

  const back = el("a", "back ghost small", "← 返回列表");
  back.href = `#/records/${state.filter}`;
  pane.append(back);

  const head = el("div", "detail-head");
  head.append(el("span", `kind k-${c.kind ?? "none"}`, kindLabel(c.kind)));
  head.append(el("span", "muted small", loggedOnDiffers(c)
    ? `记的是 ${fmtDay(c.logged_on)} · 录于 ${fmtDate(c.created_at)}` : fmtDate(c.created_at)));
  pane.append(head);
  if (c.summary) pane.append(el("h2", "detail-title", c.summary));
  if (c.asr_error) pane.append(el("p", "error small", `处理失败：${c.asr_error}`));

  const conflictBox = el("div", "conflict");
  conflictBox.id = "conflict";
  conflictBox.hidden = true;

  if (c.kind === "ask") {
    // 提问笔记是一段对话，正文就是那个问题，不在这里改
    pane.append(el("p", "body-plain", doc.saved));
  } else {
    const ed = createEditor(doc.saved, () => { scheduleSave(); });
    doc.ed = ed;

    const bar = el("div", "editbar");
    const size = el("select", "tool-select");
    size.title = "字号";
    for (const [v, label] of [["p", "正文"], ["h3", "小标题"], ["h2", "中标题"], ["h1", "大标题"]]) {
      const o = el("option", null, label); o.value = v; size.append(o);
    }
    size.addEventListener("change", () => { ed.setBlock(size.value); ed.el.focus(); updateToolbar(); });
    size.id = "tool-size";
    const bBold = toolButton("B", "加粗（⌘B）", () => ed.bold(), "tool-bold");
    bBold.id = "tool-bold";
    const aligns = [["left", "靠左"], ["center", "居中"], ["right", "靠右"]].map(([v, t]) => {
      const b = toolButton("", t, () => ed.setAlign(v), `tool-align align-${v}`);
      b.dataset.align = v;
      b.setAttribute("aria-label", t);
      for (let i = 0; i < 3; i++) b.append(el("span", "bar-line"));
      return b;
    });
    const bCheck = toolButton("清单", "把选中的行变成可以打勾的方框（再点一次取消）", () => ed.toggleList("check"), "tool-check");
    const bBullet = toolButton("圆点", "把选中的行变成圆点列表（再点一次取消）", () => ed.toggleList("bullet"), "tool-bullet");
    const hint = el("span", "muted small save-hint");
    hint.id = "save-hint";
    bar.append(size, el("span", "sep"), bBold, el("span", "sep"), ...aligns, el("span", "sep"), bCheck, bBullet,
      el("span", "spacer"), hint);
    pane.append(bar, conflictBox, ed.el);
    updateToolbar();
  }

  // 原始转写：AI 纠错前的样子，跟正文不一样时才给看
  if (c.final_text && c.final_text !== doc.saved && c.kind !== "ask") {
    const d = el("details", "raw");
    d.append(el("summary", "muted small", "原始转写"));
    d.append(el("p", "raw-text", c.final_text));
    pane.append(d);
  }

  if (c.audio_path) {
    const b = el("button", "ghost small", "播放录音");
    b.addEventListener("click", async () => {
      b.disabled = true;
      b.textContent = "下载录音中…";
      try {
        const audio = el("audio");
        audio.controls = true;
        audio.src = await api.audioUrl(c.audio_path);
        b.replaceWith(audio);
        audio.play().catch(() => {});
      } catch (e) {
        b.disabled = false;
        b.textContent = "播放录音";
        toast(`录音没下载下来：${errText(e)}`);
      }
    });
    const row = el("div", "audio-row");
    row.append(b);
    pane.append(row);
  }

  if (c.kind === "ask") renderQa(pane, c.id);
}

/** 工具栏上亮起「光标这里现在是什么格式」 */
function updateToolbar() {
  if (!doc.ed) return;
  const s = doc.ed.state();
  const size = $("tool-size");
  if (size) size.value = ["h1", "h2", "h3"].includes(s.block) ? s.block : "p";
  $("tool-bold")?.classList.toggle("on", !!s.bold);
  document.querySelectorAll(".tool-align").forEach((b) => b.classList.toggle("on", b.dataset.align === s.align));
  document.querySelector(".tool-check")?.classList.toggle("on", s.block === "check");
  document.querySelector(".tool-bullet")?.classList.toggle("on", s.block === "bullet");
}

document.addEventListener("selectionchange", () => {
  const sel = getSelection();
  if (doc.ed && sel.rangeCount && doc.ed.el.contains(sel.anchorNode)) updateToolbar();
});

async function renderQa(pane, id) {
  const box = el("div", "qa");
  pane.append(box);
  try {
    const turns = await api.listQaTurns(id);
    if (!turns.length) return;
    box.append(el("h3", null, "对话"));
    for (const t of turns) {
      const b = el("div", "qa-turn " + (t.role === "user" ? "me" : "ai"));
      b.append(el("div", "muted small", t.role === "user" ? "我问" : "AI 答"));
      b.append(el("div", "qa-text", t.text));
      box.append(b);
    }
  } catch (e) { box.append(el("p", "muted small", `对话没加载出来：${errText(e)}`)); }
}

function setHint(s) {
  const h = $("save-hint");
  if (h) h.textContent = s;
}

/** 停手 1 秒自动存，不用点保存（跟 App 一样） */
function scheduleSave() {
  if (doc.conflict) return;
  setHint("有改动，还没存");
  clearTimeout(doc.timer);
  doc.timer = setTimeout(() => flushSave(), 1000);
}

/** 存好了：列表里那一条的预览也跟着变 */
function syncListRow(id, text) {
  const row = state.rows.find((r) => r.id === id);
  if (row) { row.corrected_text = text; renderList(); }
}

/** 有没存的改动就马上存。切换记录、切页面、退出前都会先调一次 */
async function flushSave() {
  clearTimeout(doc.timer);
  if (doc.saving) await doc.saving;
  const c = doc.capture;
  if (!c || !doc.ed || doc.conflict) return;
  const text = doc.ed.getText();
  if (text === doc.saved) return;
  setHint("保存中…");
  // 记下发出去的正文：慢网下回执没到、轮询先看到了这一版，得认出是自己存的
  doc.sent = [...(doc.sent ?? []).filter((t) => t !== text), text].slice(-8);
  doc.saving = (async () => {
    try {
      const v = await api.updateCaptureText(c.id, text, doc.version);
      if (doc.capture !== c) return;
      if (v == null) {
        // 库里已经不是我改的那一版了：另一边存过。不覆盖，交给冲突处理
        await checkRemote(true);
        return;
      }
      doc.saved = text;
      doc.version = v;
      c.corrected_text = text;
      c.text_version = v;
      syncListRow(c.id, text);
      setHint(doc.ed?.getText() === text ? "已保存" : "有改动，还没存");
    } catch (e) {
      setHint("");
      toast(`没存上：${errText(e)}。改动还在，过一会儿会再试`);
      clearTimeout(doc.timer);
      doc.timer = setTimeout(() => flushSave(), 5000);
    } finally { doc.saving = null; }
  })();
  await doc.saving;
}

// ── 跟另一边同步 ──

function startPoll() {
  stopPoll();
  doc.poll = setInterval(() => { if (!document.hidden) checkRemote(false); }, POLL_MS);
}
function stopPoll() { clearInterval(doc.poll); doc.poll = null; }

let checking = false;
/**
 * 看看另一边是不是改过这条。force = 刚才保存被拒了，不用先比版本号。
 */
async function checkRemote(force) {
  const c = doc.capture;
  if (!c || checking || (doc.saving && !force)) return;
  checking = true;
  try {
    if (!force) {
      const v = await api.getTextVersion(c.id);
      if (v == null || v === doc.version || (doc.conflict && v === doc.conflict.version)) return;
    }
    const fresh = await api.getCapture(c.id);
    if (!fresh || doc.capture !== c) return;
    const theirs = textOf(fresh);
    const mine = doc.ed ? doc.ed.getText() : doc.saved;

    if (theirs === mine) {
      // 两边内容其实一样（比如只是另一边也做了同样的改动）：认下新版本号就好
      Object.assign(c, fresh);
      doc.saved = theirs;
      doc.version = fresh.text_version;
      doc.conflict = null;
      showConflict();
      return;
    }
    if (!isDirty() && !doc.conflict) {
      // 我这边没有没存的改动：直接换成最新的
      Object.assign(c, fresh);
      doc.saved = theirs;
      doc.version = fresh.text_version;
      if (doc.ed) doc.ed.setText(theirs, document.activeElement === doc.ed.el);
      else renderDetail();
      syncListRow(c.id, theirs);
      setHint("已同步另一边的修改");
      return;
    }
    if ((doc.sent ?? []).includes(theirs)) {
      // 库里那版是我自己刚发出去的（回执慢了一步），不是另一边改的：认下版本号，接着存
      Object.assign(c, fresh);
      doc.saved = theirs;
      doc.version = fresh.text_version;
      scheduleSave();
      return;
    }
    // 两边都改了：停下自动保存，让人来选
    clearTimeout(doc.timer);
    doc.conflict = { text: theirs, version: fresh.text_version, fresh };
    showConflict();
  } catch {
    // 没网之类，下一轮再看
  } finally { checking = false; }
}

function showConflict() {
  const box = $("conflict");
  if (!box) return;
  const cf = doc.conflict;
  box.hidden = !cf;
  if (!cf) { box.replaceChildren(); return; }
  setHint("自动保存已暂停");
  const msg = el("p", null,
    "这条笔记刚在另一边（手机或别的窗口）被改过，而你这边也有还没存的改动。" +
    "为了不互相覆盖，先暂停了自动保存，请选一版：");
  const useTheirs = el("button", "primary small", "用另一边的版本");
  useTheirs.title = "你这边刚才没存的改动会丢掉";
  const keepMine = el("button", "small", "保留我这边的");
  keepMine.title = "用你现在屏幕上的内容覆盖另一边刚才的修改";
  useTheirs.addEventListener("click", () => {
    const c = doc.capture;
    Object.assign(c, cf.fresh);
    doc.saved = cf.text;
    doc.version = cf.version;
    doc.conflict = null;
    doc.ed?.setText(cf.text);
    syncListRow(c.id, cf.text);
    showConflict();
    setHint("已换成另一边的版本");
  });
  keepMine.addEventListener("click", async () => {
    doc.version = cf.version;   // 我看过另一边那版了，现在在它的基础上存
    doc.conflict = null;
    showConflict();
    await flushSave();
  });
  const peek = el("details", "conflict-peek");
  peek.append(el("summary", "small", "看看另一边的版本"), renderStatic(cf.text));
  const row = el("div", "row-start");
  row.append(useTheirs, keepMine);
  box.replaceChildren(msg, row, peek);
}

// 有没存上的改动时，关标签页 / 刷新先拦一下
window.addEventListener("beforeunload", (e) => {
  if (isDirty() || doc.conflict) { e.preventDefault(); e.returnValue = ""; }
});

// 切回这个标签页：马上对一次版本，再刷新列表
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !api.isLoggedIn()) return;
  const r = parseHash();
  if (r.view === "tasks") return loadTasks();
  if (doc.capture) checkRemote(false);
  if (!isDirty()) loadList(true);
});

// ── 待办 ───────────────────────────────────────────────────────────────

const WEEKDAY_CN = ["一", "二", "三", "四", "五", "六", "日"]; // 数据库里 1=周一 … 7=周日

/** 「每天」「每周三」「每两周」「每月」（同 TaskListScreen.recurLabel） */
function recurLabel(t) {
  const n = t.recur_interval ?? 1;
  const every = n === 1 ? "每" : n === 2 ? "每两" : `每 ${n} `;
  if (t.recur_kind === "daily") return n === 1 ? "每天" : `${every}天`;
  if (t.recur_kind === "weekly") {
    const days = t.recur_weekdays?.length
      ? [...t.recur_weekdays].sort((a, b) => a - b).map((d) => WEEKDAY_CN[d - 1]).join("、") : "";
    return n === 1 ? `每周${days}` : `${every}周${days ? "的周" + days : ""}`;
  }
  if (t.recur_kind === "monthly") return n === 1 ? "每月" : `${every}个月`;
  return "循环";
}

function taskRow(t, kind, outcomes) {
  const li = el("li", "task" + (t.status === "done" ? " done" : ""));
  if (kind === "recur") {
    li.append(el("span", "recur-mark", "↻"));
  } else {
    const box = el("input");
    box.type = "checkbox";
    box.checked = t.status === "done";
    box.title = t.status === "done" ? "改回没完成" : "勾掉";
    box.addEventListener("change", () => toggleTask(t, box));
    li.append(box);
  }
  const main = el("div", "task-main");
  main.append(el("div", "task-title", t.title || "（无标题）"));
  const meta = el("div", "item-meta");
  if (kind === "recur") meta.append(el("span", null, recurLabel(t)));
  if (t.status === "done" && t.completed_at) {
    meta.append(el("span", null, `完成于 ${fmtDate(t.completed_at)}`));
  } else if (t.due_at) {
    const overdue = new Date(t.due_at) < new Date() && kind !== "recur";
    meta.append(el("span", overdue ? "bad" : null,
      (kind === "recur" ? "下次 " : overdue ? "已过期 " : "截止 ") + fmtDate(t.due_at, !t.due_is_fuzzy)));
  }
  if (t.priority === "high") meta.append(el("span", "bad", "重要"));
  if (t.wants_reminder) meta.append(el("span", null, "到点提醒"));
  if (t.snooze_count > 1) meta.append(el("span", "warn", `推迟过 ${t.snooze_count} 次`));
  if (outcomes?.length) {
    const dots = el("span", "dots");
    dots.title = "最近几次（右边是最近的）：实心 = 做了，空心 = 跳过";
    [...outcomes].reverse().forEach((o) => dots.append(el("span", "dot " + o)));
    meta.append(dots);
  }
  if (t.capture_id) {
    const src = el("a", "src", "来源");
    src.href = `#/records/all/${t.capture_id}`;
    meta.append(src);
  }
  main.append(meta);
  li.append(main);
  return li;
}

let tasksSeq = 0;
async function loadTasks() {
  const seq = ++tasksSeq;
  $("tasks-status").textContent = "加载中…";
  try {
    const [open, done] = await Promise.all([api.listOpenTasks(), api.listDoneTasks(30)]);
    const once = open.filter((t) => !t.recur_kind);
    const recur = open.filter((t) => t.recur_kind);
    const outcomes = await api.recentOutcomes(recur.map((t) => t.id)).catch(() => ({}));
    if (seq !== tasksSeq) return;
    $("tasks-open").replaceChildren(...once.map((t) => taskRow(t, "once")));
    $("tasks-recur").replaceChildren(...recur.map((t) => taskRow(t, "recur", outcomes[t.id])));
    $("tasks-done").replaceChildren(...done.map((t) => taskRow(t, "done")));
    $("n-open").textContent = once.length;
    $("n-recur").textContent = recur.length;
    $("n-done").textContent = done.length;
    $("tasks-status").textContent = "";
  } catch (e) {
    if (seq === tasksSeq) $("tasks-status").textContent = `没加载出来：${errText(e)}`;
  }
}

async function toggleTask(t, box) {
  const to = t.status === "done" ? "open" : "done";
  box.disabled = true;
  try {
    await api.setTaskStatus(t.id, to);
    toast(to === "done" ? `已勾掉「${t.title}」` : `「${t.title}」改回没完成`);
  } catch (e) {
    box.checked = !box.checked;
    toast(`没改成：${errText(e)}`);
  }
  loadTasks();
}

// ── 启动 ───────────────────────────────────────────────────────────────

window.addEventListener("hashchange", route);
if (!location.hash) history.replaceState(null, "", "#/records/all");
renderFilters();
route();
