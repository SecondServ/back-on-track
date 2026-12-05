// Supabase REST 客户端（网页版）。
//
// 跟 Android 端 net/Api.kt 一样，刻意不用任何第三方库：浏览器自带的 fetch 就够了。
// 表、字段、过滤写法都照抄 Api.kt，两边改的是同一个数据库。

import { SUPABASE_URL, SUPABASE_ANON_KEY, AUDIO_BUCKET } from "./config.js?v=3";

export class ApiError extends Error {
  constructor(status, body) {
    super(`HTTP ${status}: ${String(body).slice(0, 300)}`);
    this.status = status;
    this.body = body;
  }
}

// ── 登录态 ─────────────────────────────────────────────────────────────
//
// 存在 localStorage（浏览器给每个网站的一小块本地存储），关掉浏览器再开也还登录着。
// 形如 { access_token, refresh_token, expires_at(秒), user: { id, email } }

const SESSION_KEY = "bot_session";
let session = readStored();
const listeners = new Set();

function readStored() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); }
  catch { return null; }
}

function store(s) {
  session = s;
  if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  else localStorage.removeItem(SESSION_KEY);
  listeners.forEach((f) => f(s));
}

// 同一个浏览器开了两个标签页：一边换了票，另一边要跟着用新票，
// 否则它拿着已经作废的旧 refresh token 去换，会被服务端拒掉、把人踢回登录页
window.addEventListener("storage", (e) => {
  if (e.key !== SESSION_KEY) return;
  session = readStored();
  listeners.forEach((f) => f(session));
});

export const onSessionChange = (f) => listeners.add(f);
export const currentUser = () => session?.user ?? null;
export const isLoggedIn = () => !!session?.access_token;

function fromAuthResponse(res, fallbackRefresh) {
  return {
    access_token: res.access_token,
    refresh_token: res.refresh_token ?? fallbackRefresh ?? null,
    expires_at: res.expires_at ?? Math.floor(Date.now() / 1000) + (res.expires_in ?? 3600),
    user: { id: res.user?.id ?? session?.user?.id, email: res.user?.email ?? session?.user?.email },
  };
}

async function authPost(path, payload, token) {
  const r = await fetch(SUPABASE_URL + path, {
    method: "POST",
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: "Bearer " + (token ?? SUPABASE_ANON_KEY),
      "Content-Type": "application/json",
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const text = await r.text();
  if (!r.ok) throw new ApiError(r.status, text);
  return text ? JSON.parse(text) : null;
}

/** 邮箱 + 密码登录，跟 App 的 LoginScreen 是同一个接口 */
export async function signIn(email, password) {
  const res = await authPost("/auth/v1/token?grant_type=password", { email, password });
  store(fromAuthResponse(res));
}

/**
 * 退出。**只退这个浏览器**：scope=local。
 * 不带这个参数时 Supabase 默认 global —— 会把手机上的登录也一起踢掉，提醒全部失效。
 */
export async function signOut() {
  const t = session?.access_token;
  store(null);
  if (t) { try { await authPost("/auth/v1/logout?scope=local", null, t); } catch {} }
}

/**
 * 看日记前再核一次密码。
 *
 * 用密码换一张临时票，换得到就说明密码对；换来的那张票马上注销（同样只注销它自己），
 * 不留下一堆没人用的登录。
 */
export async function verifyPassword(password) {
  const email = session?.user?.email;
  if (!email) throw new Error("不知道当前账号的邮箱，请退出后重新登录");
  try {
    const res = await authPost("/auth/v1/token?grant_type=password", { email, password });
    try { await authPost("/auth/v1/logout?scope=local", null, res.access_token); } catch {}
    return true;
  } catch (e) {
    if (e instanceof ApiError && e.status === 400) return false; // 密码不对
    throw e;
  }
}

// access token 只有 1 小时寿命。快过期就用 refresh token 换一张新的，
// 否则每隔一小时就得重新登录。同一时刻只换一次（refresh token 是一次性的）。
let refreshing = null;

function expiresSoon() {
  if (!session?.expires_at) return false;
  return session.expires_at * 1000 - Date.now() < 60_000;
}

function refresh() {
  if (!refreshing) {
    const used = session?.refresh_token;
    refreshing = (async () => {
      if (!used) return false;
      try {
        const res = await authPost("/auth/v1/token?grant_type=refresh_token", { refresh_token: used });
        store(fromAuthResponse(res, used));
        return true;
      } catch (e) {
        // 别的标签页可能刚换过票（我们手里这张就作废了）：用它换来的新票就行
        const latest = readStored();
        if (latest?.refresh_token && latest.refresh_token !== used) {
          session = latest;
          return true;
        }
        // 只有服务端用 4xx 明确拒绝才算凭据真的废了；没网、超时不该把人踢出去
        if (e instanceof ApiError && e.status >= 400 && e.status < 500) store(null);
        return false;
      }
    })().finally(() => { refreshing = null; });
  }
  return refreshing;
}

/** 票过期的几种样子：401、Storage 的 403、以及 400 但正文里写着 jwt / exp（同 Api.kt） */
function isAuthFailure(status, body) {
  if (status === 401 || status === 403) return true;
  return status === 400 && /jwt|"exp"/i.test(body);
}

async function rawRequest(path, { method = "GET", body, headers = {}, binary = false } = {}) {
  const send = () => fetch(SUPABASE_URL + path, {
    method,
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: "Bearer " + (session?.access_token ?? SUPABASE_ANON_KEY),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (expiresSoon()) await refresh();
  let r = await send();
  if (!r.ok) {
    const text = await r.text();
    if (isAuthFailure(r.status, text) && session?.refresh_token && (await refresh())) {
      r = await send();
      if (!r.ok) throw new ApiError(r.status, await r.text());
    } else {
      throw new ApiError(r.status, text);
    }
  }
  return r;
}

async function request(path, opts) {
  const r = await rawRequest(path, opts);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

// ── 记录 ───────────────────────────────────────────────────────────────

const CAPTURE_FIELDS =
  "id,summary,corrected_text,final_text,kind,asr_status,asr_error,audio_path," +
  "created_at,deleted_at,logged_on,mood,mood_is_manual,text_version";

/**
 * 每个筛选项在服务端对应的条件（PostgREST 的写法）。
 *
 * **在服务端按分类过滤，再分页** —— App 以前是「拉最新 50 条、到手机上再筛」，
 * 饮食和提问一多，日记就被挤出了那 50 条，看起来像丢了。网页从一开始就不这么做。
 */
export const FILTERS = {
  // 「全部」跟 App 一样不含待办、也不含日记（日记要单独解锁）。
  // 分析失败的记录要放行：kind=task 但一条待办都没生成的，「记录」里被挡掉、
  // 「待办」里又没有，会彻底消失在缝里（同 Api.kt listCaptures）
  all: [
    "or(kind.is.null,kind.neq.task,and(corrected_text.is.null,asr_error.not.is.null))",
    "or(kind.is.null,kind.neq.diary)",
  ],
  // note 是迁到 memo 之前的老分类；inbox 是「待分类」；kind 为空的是还在处理的
  memo: ["or(kind.in.(memo,note,inbox),kind.is.null)"],
  idea: ["kind.eq.idea"],
  content: ["kind.eq.content"],
  writing: ["kind.eq.writing"],
  diary: ["kind.eq.diary"],
  meal: ["kind.eq.meal"],
  ask: ["kind.eq.ask"],
};

/** PostgREST 逻辑条件里的值：加双引号，免得用户搜的逗号、括号把语法搅乱 */
function quote(v) {
  return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

/**
 * 分页拉一个分类的记录，最新的在前。返回 { rows, total }。
 * q 非空时在摘要、正文、原始转写里模糊搜（不分大小写）。
 */
export async function listCaptures({ filter = "all", q = "", offset = 0, limit = 50 } = {}) {
  const conds = [...(FILTERS[filter] ?? FILTERS.all)];
  const term = q.trim();
  if (term) {
    const like = quote(`*${term}*`);
    conds.push(`or(summary.ilike.${like},corrected_text.ilike.${like},final_text.ilike.${like})`);
  }
  const qs = new URLSearchParams({
    select: CAPTURE_FIELDS,
    deleted_at: "is.null",
    and: `(${conds.join(",")})`,
    order: "created_at.desc",
    limit: String(limit),
    offset: String(offset),
  });
  // count=exact：顺便告诉我们这个分类一共有几条，用来显示「共 N 条」和判断还有没有下一页
  const r = await rawRequest(`/rest/v1/captures?${qs}`, { headers: { Prefer: "count=exact" } });
  const rows = await r.json();
  const range = r.headers.get("Content-Range") || "";
  const total = Number(range.split("/")[1]);
  return { rows, total: Number.isFinite(total) ? total : rows.length };
}

export async function getCapture(id) {
  const rows = await request(
    `/rest/v1/captures?id=eq.${encodeURIComponent(id)}&select=${CAPTURE_FIELDS}`);
  return rows[0] ?? null;
}

/**
 * 写回正文。跟 App 一样置上 text_is_manual，之后服务端重新处理这条语音时不会覆盖你手改的这一版。
 *
 * baseVersion = 我是在第几版的基础上改的。只有库里还是这一版时才会写进去
 * （数据库每次正文变了自动把 text_version +1，见 migrations/0028）。
 * 返回新的版本号；返回 null 表示「这期间另一边已经存过了」，什么都没改 —— 交给调用方处理冲突。
 */
export async function updateCaptureText(id, text, baseVersion) {
  const rows = await request(
    `/rest/v1/captures?id=eq.${encodeURIComponent(id)}&text_version=eq.${Number(baseVersion)}` +
      "&select=text_version", {
      method: "PATCH",
      body: { corrected_text: text, text_is_manual: true },
      headers: { Prefer: "return=representation" },
    });
  return rows?.length ? rows[0].text_version : null;
}

/** 这条现在是第几版。开着的笔记每隔几秒看一眼，变了就说明另一边改过 */
export async function getTextVersion(id) {
  const rows = await request(
    `/rest/v1/captures?id=eq.${encodeURIComponent(id)}&select=text_version`);
  return rows[0]?.text_version ?? null;
}

/** 「问问题」那类记录的对话 */
export async function listQaTurns(captureId) {
  return request(`/rest/v1/qa_turns?capture_id=eq.${encodeURIComponent(captureId)}` +
    "&select=role,text,created_at&order=created_at");
}

/** 下载录音，返回一个能塞进 <audio> 的本地地址 */
export async function audioUrl(objectPath) {
  const r = await rawRequest(
    `/storage/v1/object/${AUDIO_BUCKET}/${objectPath.split("/").map(encodeURIComponent).join("/")}`);
  return URL.createObjectURL(await r.blob());
}

// ── 待办 ───────────────────────────────────────────────────────────────

const TASK_FIELDS =
  "id,capture_id,title,due_at,due_is_fuzzy,priority,status,snooze_count,created_at," +
  "completed_at,wants_reminder,recur_kind,recur_interval,recur_weekdays";

/** 没完成的，按 deadline 升序（没有 deadline 的排最后），同 Api.listOpenTasks */
export async function listOpenTasks() {
  return request(`/rest/v1/tasks?select=${TASK_FIELDS}&status=eq.open&deleted_at=is.null` +
    "&order=due_at.asc.nullslast,priority.desc,created_at.desc&limit=300");
}

/** 最近 days 天里完成的 */
export async function listDoneTasks(days = 30) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  return request(`/rest/v1/tasks?select=${TASK_FIELDS}&status=eq.done` +
    `&completed_at=gte.${encodeURIComponent(since)}&deleted_at=is.null` +
    "&order=completed_at.desc&limit=200");
}

/** 循环待办最近几次打卡（done / skipped），按任务分组，最新在前 */
export async function recentOutcomes(taskIds, perTask = 7) {
  if (!taskIds.length) return {};
  const rows = await request(`/rest/v1/task_occurrences?task_id=in.(${taskIds.join(",")})` +
    "&select=task_id,outcome&order=occurred_at.desc&limit=300");
  const out = {};
  for (const r of rows) {
    const list = (out[r.task_id] ??= []);
    if (list.length < perTask) list.push(r.outcome);
  }
  return out;
}

/**
 * 勾掉 / 取消勾掉一条**一次性**待办，同 Api.setTaskStatus。
 * 取消时把完成时间清掉，否则它还会被当成「最近完成」。
 * 手机上的提醒不用这边管：App 同步提醒时只排 status=open 的。
 */
export async function setTaskStatus(taskId, status) {
  const body = { status };
  if (status === "open") body.completed_at = null;
  if (status === "done") body.completed_at = new Date().toISOString();
  await request(`/rest/v1/tasks?id=eq.${encodeURIComponent(taskId)}`, {
    method: "PATCH", body, headers: { Prefer: "return=minimal" },
  });
}
