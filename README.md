# Supplier Records

记录供应商发票和支票付款的单用户 Web 应用。数据存放在 Cloudflare D1，任何设备登录后读写的都是同一份数据。

- 前端：Vue 3、Vue Router、Tailwind CSS 4，由 Vite 构建
- 后端：Cloudflare Workers（静态资源和 `/api/*`），数据库为 Cloudflare D1
- 认证：一个访问令牌（`AUTH_TOKEN` secret），登录后发放 180 天的 HttpOnly cookie

## 本地开发

需要 Node.js 22.23+、24.22+ 或 26.12+，以及 pnpm 12（`npm i -g pnpm@latest`）。

```bash
pnpm install
```

```bash
cp .dev.vars.example .dev.vars
```

`.dev.vars` 里的 `AUTH_TOKEN` 就是本地登录用的令牌（至少 16 个字符）。这个文件不会进入 git。

```bash
pnpm db:migrate:local
```

```bash
pnpm dev
```

打开 http://localhost:5173 ，输入 `.dev.vars` 里的令牌登录。本地数据库存放在 `.cloudflare/state`，与线上数据互不影响。

| 命令 | 作用 |
| --- | --- |
| `pnpm test` | 单元测试，以及在 workerd 和本地 D1 里运行的 API 测试 |
| `pnpm typecheck` | 检查前端、Worker 和配置文件的类型 |
| `pnpm lint` | ESLint（`pnpm lint:fix` 自动修复） |
| `pnpm build` | 类型检查并构建到 `.cloudflare/output` |

## 首次部署到 Cloudflare

以下命令都在项目目录里运行，`pnpm cf` 使用项目自带的 `cf` CLI。

1. 登录 Cloudflare：

   ```bash
   pnpm cf auth login
   ```

2. 创建 D1 数据库（`apac` 让主库靠近马来西亚）：

   ```bash
   pnpm cf d1 create --name supplier-records --primary-location-hint apac
   ```

   把输出里的数据库 id 填进 `cloudflare.config.ts` 的 `D1_DATABASE_ID`，替换 `00000000-…` 占位值。本地数据库按 id 区分，改完后本地需要再运行一次 `pnpm db:migrate:local`。

3. 在线上数据库建表：

   ```bash
   pnpm db:migrate:remote
   ```

4. 生成访问令牌，写进一个不会提交到 git 的文件（`*.secrets.env` 已在 `.gitignore` 中）：

   ```bash
   printf 'AUTH_TOKEN=%s\n' "$(openssl rand -hex 24)" > production.secrets.env
   ```

   用 `cat production.secrets.env` 查看令牌，存进密码管理器。之后每台设备登录都用它。

5. 构建并部署，同时上传令牌：

   ```bash
   pnpm run build && pnpm cf deploy --prebuilt --secrets-file production.secrets.env
   ```

   部署完成后会显示网址，形如 `https://supplier-records.<你的子域>.workers.dev`。需要自定义域名时，可在 Cloudflare 控制台里给这个 Worker 添加。

6. 令牌存好之后删除这个文件：

   ```bash
   rm production.secrets.env
   ```

以后更新代码只需：

```bash
pnpm run deploy
```

已上传的令牌会保留。要更换令牌（所有设备都会被登出）：

```bash
pnpm cf workers secrets update AUTH_TOKEN --worker supplier-records
```

## 一次性数据迁移：旧版 → 新版

旧版（GitHub Pages 上的版本）把数据存放在**浏览器的 localStorage** 里：每台设备、每个浏览器各有一份，彼此不同步。迁移就是把其中一份导出，再导入新版。

1. **先导出，再改动任何东西。** 在数据最完整的那台设备和浏览器上打开旧版，点击 **Backup**，保存下载的 JSON 文件（例如 `suppliers 2026-12-16 09-50-00.json`）。如果在几台设备上都用过，请每台都导出一份，然后选数据最完整的那份导入（导入会整体替换，不会合并）。
2. 在旧版的统计页面记下核对用的数字：发票总额和支票总额（全部时间）。
3. 按上一节完成部署。
4. 在**时区与当初录入时相同**的设备上（例如马来西亚，UTC+8）打开新版并登录，进入 **Settings → Import or migrate → Choose file**，选择第 1 步的文件。旧版的日期是按设备时区保存的时间戳，所以要在同一时区转换。
5. 预览会显示供应商数、记录数、发票总额、已付总额、日期范围，以及需要注意的问题（例如重名供应商）。核对无误后点击 **Replace all data with this file** 并确认。
6. 导入后在 **Statistics** 里选 **All time**，分别对比 **Invoiced** 和 **Paid** 与第 2 步记下的数字。

转换规则：

| 旧版 | 新版 |
| --- | --- |
| 供应商名称 | 去掉首尾空格；空名称变成 `Unnamed supplier`；重名（不区分大小写）的变成 `名称 (2)`，并在预览中提示 |
| 日期（毫秒时间戳） | 按本机时区换算成 `YYYY-MM-DD`；`0` 或空值表示没有日期 |
| 金额（小数） | 以整数“分”保存，四舍五入到 0.01，避免浮点误差 |
| 记录顺序 | 保留为创建顺序；账目表按发票日期排序（旧版的拖动排序不再保留） |
| 记录 id | 有效且不重复的保留，否则重新生成 |

安全措施：

- 导入在一个 D1 事务里完成，要么全部成功，要么什么都不改。
- 新版的 **Settings → Download backup** 随时可以导出完整备份，这个文件也能在同一处重新导入。
- D1 自带 Time Travel，可以把数据库恢复到过去任意一分钟（免费版 7 天内，付费版 30 天内），见 `pnpm cf d1 time-travel restore --help`。
- 旧版网站在删除部署流程后不会再更新，但会继续在线。核对完新版后，可以在 GitHub 仓库的 **Settings → Pages** 里停用它；在那之前，旧数据始终留在原来的浏览器里。

## 目录结构

```
src/          前端：views/ 页面，components/ 组件，lib/ 同步、API 和格式化
server/       Worker：路由、认证、校验（zod）、D1 读写
shared/       前后端共用：类型、金额、日期、备份格式与旧版转换
migrations/   D1 表结构
test/unit/    共用逻辑的单元测试
test/worker/  在 workerd 中运行的 API 测试
scripts/      d1-migrate.mjs：按 cloudflare.config.ts 里的 id 执行迁移
```

## 数据同步与认证

- 编辑会立即显示，并按顺序写入服务器；断网时会排队，联网后自动重试，侧边栏底部显示保存状态。
- 应用启动、窗口重新获得焦点或标签页重新可见时，会从服务器拉取最新数据，所以在另一台设备上的修改切换回来就能看到。
- 登录后 cookie 有效 180 天，使用中会自动续期。脚本也可以带上请求头 `Authorization: Bearer <令牌>` 直接调用 `/api/data`。
- 金额以整数“分”存储，日期以 `YYYY-MM-DD` 文本存储，不受时区影响。
