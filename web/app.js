// 网页版的界面逻辑。没有框架：页面结构在 index.html，这里只负责填数据、响应点击。
//
// 地址栏 # 后面那段决定显示什么（这样刷新、前进后退都不会丢位置）：
//   #/records/<分类>          记录列表
//   #/records/<分类>/<记录id> 列表 + 打开那一条
//   #/tasks                   待办

import * as api from "./api.js?v=1";
import { listPreview, renderListText, toggleCheckAt, toggleListKind, enterInList } from "./listtext.js?v=1";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const FILTER_TABS = [
  ["all", "全部"], ["memo", "备忘"], ["idea", "灵感"], ["content", "选题"],
  ["diary", "日记"], ["meal", "饮食"], ["ask", "提问"],
];

export function kindLabel(kind) {
  return ({ task: "待办", meal: "饮食", content: "选题", memo: "备忘", note: "备忘",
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

// 正在编辑的那条
const editor = {
  capture: null,
  saved: "",          // 服务端上最后一版
  text: "",           // 当前内容
  editing: false,
  timer: null,
  saving: null,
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
  if (editor.capture?.kind === "diary") { state.openId = null; clearDetail(); }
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

function clearDetail() {
  editor.capture = null;
  editor.editing = false;
  $("detail").replaceChildren(el("p", "muted empty-hint", "在左边选一条记录"));
}

async function openDetail(id) {
  await flushSave();
  state.openId = id;
  document.querySelectorAll("#list .item").forEach((li) =>
    li.classList.toggle("active", li.querySelector("a")?.getAttribute("href")?.endsWith("/" + id)));
  if (!id) return clearDetail();

  const pane = $("detail");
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

  editor.capture = c;
  editor.saved = editor.text = c.corrected_text ?? c.final_text ?? "";
  editor.editing = false;
  renderDetail();
}

function renderDetail() {
  const c = editor.capture;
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

  // 工具栏
  const bar = el("div", "editbar");
  const hint = el("span", "muted small save-hint");
  hint.id = "save-hint";
  if (editor.editing) {
    const bCheck = el("button", "ghost small", "☐ 清单");
    const bBullet = el("button", "ghost small", "• 圆点");
    const bDone = el("button", "primary small", "完成");
    bCheck.title = "把光标所在的行变成可打勾的方框（再点一次取消）";
    bBullet.title = "把光标所在的行变成圆点（再点一次取消）";
    bCheck.addEventListener("mousedown", (e) => e.preventDefault()); // 别让输入框失焦
    bBullet.addEventListener("mousedown", (e) => e.preventDefault());
    bCheck.addEventListener("click", () => applyListKind("check"));
    bBullet.addEventListener("click", () => applyListKind("bullet"));
    bDone.addEventListener("click", async () => { editor.editing = false; await flushSave(); renderDetail(); });
    bar.append(bCheck, bBullet, hint, el("span", "spacer"), bDone);
  } else {
    const bEdit = el("button", "ghost small", "编辑正文");
    bEdit.addEventListener("click", () => startEditing());
    bar.append(hint, el("span", "spacer"), bEdit);
  }
  pane.append(bar);

  if (editor.editing) {
    const ta = el("textarea", "body-edit");
    ta.id = "body-edit";
    ta.value = editor.text;
    ta.spellcheck = false;
    ta.addEventListener("input", () => { editor.text = ta.value; autoGrow(ta); scheduleSave(); });
    ta.addEventListener("keydown", onEditorKey);
    ta.addEventListener("blur", () => flushSave());
    pane.append(ta);
    requestAnimationFrame(() => { autoGrow(ta); ta.focus(); });
  } else {
    const view = el("div", "body-view");
    if (!editor.text.trim()) {
      view.append(el("p", "muted", "（没有正文，点「编辑正文」开始写）"));
    } else {
      renderListText(view, editor.text, (line) => {
        editor.text = toggleCheckAt(editor.text, line);
        renderDetail();
        flushSave();
      });
    }
    // 双击正文直接进编辑（点方框不算）
    view.addEventListener("dblclick", (e) => { if (e.target.type !== "checkbox") startEditing(); });
    pane.append(view);
  }
  setHint(editor.text === editor.saved ? "" : "有改动，还没存");

  // 原始转写：AI 纠错前的样子，跟正文不一样时才给看
  if (c.final_text && c.final_text !== editor.text && c.kind !== "ask") {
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

function startEditing() {
  editor.editing = true;
  renderDetail();
}

function autoGrow(ta) {
  ta.style.height = "auto";
  ta.style.height = Math.max(ta.scrollHeight + 4, 240) + "px";
}

/** 用浏览器自己的「插入文字」，这样 Ctrl/⌘+Z 撤回还能用 */
function replaceRange(ta, from, to, text) {
  ta.focus();
  ta.setSelectionRange(from, to);
  if (!document.execCommand("insertText", false, text)) {
    ta.setRangeText(text, from, to, "end");
    ta.dispatchEvent(new Event("input"));
  }
}

function onEditorKey(e) {
  const ta = e.target;
  // ⌘S / Ctrl+S：立刻保存，别让浏览器弹「另存网页」
  if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); flushSave(); return; }
  // isComposing = 正在用输入法打拼音，这时的回车是「选字」，不能当换行处理
  if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.keyCode === 229) return;
  if (ta.selectionStart !== ta.selectionEnd) return;
  const plan = enterInList(ta.value, ta.selectionStart);
  if (!plan) return;
  e.preventDefault();
  replaceRange(ta, plan.removeFrom, plan.removeTo, plan.insert);
}

function applyListKind(kind) {
  const ta = $("body-edit");
  if (!ta) return;
  const r = toggleListKind(ta.value, ta.selectionStart, ta.selectionEnd, kind);
  if (r.text === ta.value) return;
  // 只替换变了的那一段，撤回时才不会整篇跳一下
  let a = 0;
  while (a < ta.value.length && ta.value[a] === r.text[a]) a++;
  let b = 0;
  while (b < ta.value.length - a && b < r.text.length - a &&
    ta.value[ta.value.length - 1 - b] === r.text[r.text.length - 1 - b]) b++;
  replaceRange(ta, a, ta.value.length - b, r.text.slice(a, r.text.length - b));
  ta.setSelectionRange(r.selStart, r.selEnd);
}

function setHint(s) {
  const h = $("save-hint");
  if (h) h.textContent = s;
}

/** 停手 1 秒自动存，不用点保存（跟 App 一样） */
function scheduleSave() {
  setHint("有改动，还没存");
  clearTimeout(editor.timer);
  editor.timer = setTimeout(() => flushSave(), 1000);
}

/** 有没存的改动就马上存。切换记录、切页面、退出前都会先调一次 */
async function flushSave() {
  clearTimeout(editor.timer);
  if (editor.saving) await editor.saving;
  const c = editor.capture;
  if (!c) return;
  const text = editor.text;
  if (text === editor.saved) return;
  setHint("保存中…");
  editor.saving = (async () => {
    try {
      await api.updateCaptureText(c.id, text);
      editor.saved = text;
      c.corrected_text = text;
      // 列表里那一条的预览也跟着变
      const row = state.rows.find((r) => r.id === c.id);
      if (row) { row.corrected_text = text; renderList(); }
      if (editor.capture === c) setHint(editor.text === text ? "已保存" : "有改动，还没存");
    } catch (e) {
      setHint("");
      toast(`没存上：${errText(e)}。改动还在，过一会儿会再试`);
      clearTimeout(editor.timer);
      editor.timer = setTimeout(() => flushSave(), 5000);
    } finally { editor.saving = null; }
  })();
  await editor.saving;
}

// 有没存上的改动时，关标签页 / 刷新先拦一下
window.addEventListener("beforeunload", (e) => {
  if (editor.capture && editor.text !== editor.saved) { e.preventDefault(); e.returnValue = ""; }
});

// 切回这个标签页时：手机上可能刚改过，没在编辑就拉一下最新的
document.addEventListener("visibilitychange", async () => {
  if (document.hidden || !api.isLoggedIn()) return;
  const r = parseHash();
  if (r.view === "tasks") return loadTasks();
  if (editor.capture && !editor.editing && editor.text === editor.saved) {
    try {
      const fresh = await api.getCapture(editor.capture.id);
      if (fresh && editor.capture?.id === fresh.id && !editor.editing && editor.text === editor.saved) {
        editor.capture = fresh;
        editor.saved = editor.text = fresh.corrected_text ?? fresh.final_text ?? "";
        renderDetail();
      }
    } catch {}
  }
  if (!editor.editing) loadList(true);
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
