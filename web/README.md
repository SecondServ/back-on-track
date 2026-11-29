# Back on Track 网页版

电脑（或 iPhone 的浏览器）上看、改手机 App 里的记录和待办。
跟 Android App 用的是**同一个 Supabase 项目、同一个账号**，改了哪边，另一边刷新就能看到。

纯 HTML + JavaScript，**零依赖、不用构建**：这个文件夹里的几个文件原样放到任何静态网站托管上就能用。

| 文件 | 干嘛的 |
|---|---|
| `index.html` | 页面骨架 |
| `style.css` | 样式（跟着系统走浅色 / 深色，窄屏自动变成手机布局） |
| `config.js` | Supabase 地址 + anon key（公开的那把，跟 App 里 `Config.kt` 一样） |
| `api.js` | 登录、换票、读写数据库，照抄 Android 的 `net/Api.kt` |
| `listtext.js` | 正文里的方框清单 / 圆点，规则跟 Android 的 `ui/ListText.kt` 一致 |
| `app.js` | 界面逻辑 |

## 第一轮能做什么

- **登录 / 退出**：邮箱 + 密码，跟 App 一样。access token 一小时过期，会自动用 refresh token 续上。
  退出只退这个浏览器（`scope=local`），**不会把手机踢下线**。
- **记录**：按 全部 / 备忘 / 灵感 / 选题 / 日记 / 饮食 / 提问 筛，最新在前，每次 50 条、可以加载更多，能搜索。
  筛选和搜索都在服务端做 —— 不会重蹈 App 以前「只拉最新 50 条再本地筛、日记被挤掉」的覆辙。
- **日记要再输一次密码**：电脑没有指纹，所以点「日记」时再核一次登录密码。
  解锁只在当前标签页的内存里，**刷新或关掉标签页就重新上锁**；「全部」里不含日记。
- **看全文、改正文**：点「编辑正文」或双击正文进入编辑，停手 1 秒自动保存（也可以 ⌘S）。
  写回的是 `corrected_text`，并置上 `text_is_manual`，跟 App 一样，之后服务端重新处理也不会覆盖。
  正文里的 `- [ ] ` / `- [x] ` 显示成可以点的方框，`- ` 显示成圆点；编辑时工具栏有「清单」「圆点」按钮，
  在清单行末尾回车会自动续上下一项，在空的清单项上回车退出清单。
- **待办**：未完成 / 循环 / 最近 30 天完成 三组。一次性待办可以勾掉、也可以改回没完成。
  **循环待办这一版只读**（原因见下面「已知限制」）。

## 在自己电脑上打开（本地预览）

网页用了 JavaScript 模块，**不能直接双击 `index.html` 打开**（浏览器出于安全不让本地文件互相加载），
要用一个小小的本地服务器。macOS 自带 Python，在终端里进到仓库根目录运行：

```bash
python3 -m http.server 8765 --bind 127.0.0.1 --directory web
```

然后浏览器打开 <http://localhost:8765>。终端窗口别关，关了网页就打不开了；用完按 `Ctrl+C` 停掉。

## 部署到 GitHub Pages（还没做，等你点头）

GitHub Pages = GitHub 免费帮你托管静态网页，给一个 `https://xxx.github.io/...` 的地址，
手机、电脑、别人的电脑都能打开（打开了也得登录你的账号才看得到东西）。

**先确认一件事：仓库是公开还是私有。**
- 公开仓库：Pages 免费。
- 私有仓库（`SecondServ/back-on-track` 很可能是私有的）：GitHub 免费账号**不能**给私有仓库开 Pages，
  要 GitHub Pro（$4/月）。免费的绕法是**单独建一个公开仓库只放 `web/` 这几个文件** ——
  这几个文件里没有任何秘密（anon key 本来就是公开的，App 安装包里也有），公开没有风险。

**会公开出去的只有这个文件夹。** 数据库的安全靠 RLS（每一行只有主人能读写），
不靠「别人不知道网址」。

### 方案 A：单独建一个公开仓库（免费，推荐）

1. 在 GitHub 网页上新建一个**公开**仓库，比如叫 `bot-web`，什么都不勾。
2. 把 `web/` 里的文件推上去（在仓库根目录运行；`你的用户名` 换成你的 GitHub 用户名，比如 `SecondServ`）：
   ```bash
   cd web && git init -b main && git add . && git commit -m "网页版" && git remote add origin git@github.com:你的用户名/bot-web.git && git push -u origin main
   ```
   这会在 `web/` 里面建一个独立的小仓库。为了不跟外层仓库打架，推完后可以删掉 `web/.git`，
   以后更新时再按同样的步骤推一次（或者到时候让 Claude 帮你写个一键脚本）。
3. 打开那个新仓库 → **Settings** → 左边 **Pages** → *Build and deployment* 里
   Source 选 **Deploy from a branch**，Branch 选 `main`、文件夹选 `/ (root)` → **Save**。
4. 等一两分钟，同一页顶上会出现地址：`https://你的用户名.github.io/bot-web/`。

### 方案 B：仓库本身就是公开的，或者你开了 GitHub Pro

Pages 的「从分支部署」只认根目录或 `/docs`，不认 `/web`，所以要用 GitHub Actions
（GitHub 自带的自动化：每次推送到 main 就自动把 `web/` 发布出去）。
加一个文件 `.github/workflows/pages.yml`：

```yaml
name: 发布网页版
on:
  push:
    branches: [main]
    paths: ["web/**"]
  workflow_dispatch:
permissions:
  contents: read
  pages: write
  id-token: write
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/upload-pages-artifact@v3
        with:
          path: web
      - id: deployment
        uses: actions/deploy-pages@v4
```

然后仓库 **Settings → Pages → Source** 选 **GitHub Actions**。之后每次推送改了 `web/` 都会自动更新网页。

### 发新版本时别忘了

浏览器会缓存 js / css 文件，改完代码用户那边可能还是旧的。每次发新版，把这几处的 `?v=1` 一起加 1：
`index.html` 里两处、`app.js` 里两处、`api.js` 里一处（搜 `?v=` 就能找到）。

## 已知限制 / 以后可以做

- **循环待办不能在网页上打卡。** 打卡要调服务端函数 `reschedule-task` 把时间滚到下一次，
  但现在所有 edge function 都没有处理浏览器的「跨域预检」（CORS：浏览器在网页调用别的网站接口之前，
  会先发一个 OPTIONS 请求问「允不允许」，函数现在直接回 405 拒绝）。
  要支持的话得给函数加几行 CORS 处理、重新部署 —— 不改数据库，但要部署，所以留到下一轮、先问你。
- 网页上勾掉的一次性待办，手机上已经排好的本地闹钟要等 App 下次同步提醒时才撤掉。
- 不能录音、不能改分类、不能删除 —— 第一轮只做「看 + 改正文 + 勾待办」。
- 两边同时改同一条正文时，后存的那边会覆盖先存的（App 也是这样）。网页切回前台时会自动拉最新的一版。
