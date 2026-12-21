# Account Records

记录发票和支票付款的单用户 Web 应用，合并了原来的 Supplier Records 和 Customer Records。数据存放在 Cloudflare D1，任何设备登录后读写的都是同一份数据。

数据分成三个账本，侧边栏顶部切换：

| 账本 | 网址 | 对应旧版 |
| --- | --- | --- |
| Suppliers（供应商） | `/suppliers` | Supplier Records |
| Customers（客户） | `/customers` | Customer Records |
| Government（政府客户） | `/gov` | Customer Records (Gov) |

每个账本有自己的账户列表、账目、待付发票、统计和概览，互不混合。同一个名称可以在不同账本里各出现一次。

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

`.dev.vars` 里的 `AUTH_TOKEN` 就是本地登录用的令牌，长度不限，但不能为空。这个文件不会进入 git。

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
| `pnpm db:seed:local [条数]` | 在本地开发服务器（`pnpm dev` 运行中）生成测试数据，三个账本共 100 万条（默认）。会替换全部本地数据，只对本机地址运行 |

## 首次部署到 Cloudflare

以下命令都在项目目录里运行，`pnpm cf` 使用项目自带的 `cf` CLI。

1. 登录 Cloudflare：

   ```bash
   pnpm cf auth login
   ```

2. 创建 D1 数据库（`apac` 让主库靠近马来西亚）：

   ```bash
   pnpm cf d1 create --name account-records --primary-location-hint apac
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

   部署完成后会显示网址，形如 `https://account-records.<你的子域>.workers.dev`。需要自定义域名时，可在 Cloudflare 控制台里给这个 Worker 添加。

6. 令牌存好之后删除这个文件：

   ```bash
   rm production.secrets.env
   ```

以后更新代码只需：

```bash
pnpm run deploy
```

如果这次更新在 `migrations/` 里加了新文件，先在线上数据库应用它，再部署：

```bash
pnpm db:migrate:remote
```

已上传的令牌会保留。要更换令牌（所有设备都会被登出）：

```bash
pnpm cf workers secrets update AUTH_TOKEN --worker account-records
```

## 账本助手

侧边栏的 **Assistant** 打开账本助手：用文字或照片（比如手写账本的一页）告诉它要录什么、查什么、改什么。它会自己判断是哪本账、哪个账户，拿不准就问你（点选回答）。要改的东西整理成一份清单，你在清单里勾选、改正没把握的地方，确认后才保存。它可以新建账户、改名、合并、新增和修改记录，但不能删除任何账户或记录。

它把从你这里学到的写法和简称记在 **Memory** 页（聊天页右上角）：可以随时改、删或撤销。账户改名或合并后，旧名字会自动留作别名，方便它认出照片上的旧写法。

### 设置

助手用 Claude API（默认模型 `claude-haiku-5-5`，在 `cloudflare.config.ts` 的 `AGENT_MODEL` 里改）。需要在 [Claude Console](https://platform.claude.com) 建一个 API key。没有 key 时其他功能照常，助手会提示 “The assistant isn't set up yet”。

本地：把 key 写进 `.dev.vars` 的 `ANTHROPIC_API_KEY=`，再重新运行 `pnpm dev`。

线上（会提示你粘贴 key）：

```bash
pnpm cf workers secrets update ANTHROPIC_API_KEY --worker account-records
```

助手用到的表在 `migrations/0003_assistant.sql`，部署前先在线上数据库应用它：

```bash
pnpm db:migrate:remote
```

### 需要知道的

- 聊天内容和照片会发送给 Anthropic 的 API。照片在那边保存 90 天，之后助手看不到原图，但聊天里的缩略图还在。
- 费用按 Claude Console 的用量计费：Haiku 5.5 每 100 万输入 token 0.10 美元，输出 0.50 美元（2026 年 11 月的价格，以官网为准）。
- 关掉页面后，正在进行的回复还会继续约 30 秒；更长的话，回来时点 **Continue**。
- Workers 免费版每次请求的 CPU 时间是 10 ms，等 Claude 回复的时间不算在内。如果 `pnpm cf workers tail account-records` 里出现 CPU 超限的错误，需要升级到 Workers Paid。

## 一次性数据迁移：旧版 → 新版

旧版（GitHub Pages 上的 Supplier Records、Customer Records 和它的 Gov 页面）把数据存放在**浏览器的 localStorage** 里：每台设备、每个浏览器各有一份，彼此不同步。迁移就是把每个旧版各导出一份，再分别导入新版对应的账本。三个旧版要导入三次，每次只替换一个账本，其他账本不受影响。

1. **先导出，再改动任何东西。** 在数据最完整的那台设备和浏览器上打开每个旧版页面，点击 **Backup**，保存下载的 JSON 文件：
   - Supplier Records：文件名形如 `suppliers 2026-12-16 09-50-00.json`
   - Customer Records 和 Gov 页面：文件名**都**形如 `customers 2026-12-16 09-50-00.json`，内容格式也一样，所以导出后请马上改名区分，例如 `customers …` 和 `gov …`

   如果在几台设备上都用过，请每台都导出一份，然后选数据最完整的那份导入（导入会替换整个账本，不会合并）。
2. 在每个旧版的统计页面记下核对用的数字：发票总额和支票总额（全部时间）。
3. 按“首次部署到 Cloudflare”一节完成部署。
4. 在**时区与当初录入时相同**的设备上（例如马来西亚，UTC+8）打开新版并登录，进入 **Settings → Import or migrate → Choose file**，选择一个文件。旧版的日期是按设备时区保存的时间戳，所以要在同一时区转换。
5. 预览会显示文件类型、要导入的账本（**Import into**）、账户数、记录数、发票总额、已付总额、日期范围，以及需要注意的问题（例如重名）。供应商文件默认导入 Suppliers，客户文件默认导入 Customers；**Gov 页面的文件要手动选 Government**。核对无误后点击 **Replace … with this file** 并确认。按钮上会显示进度，完成前请保持页面打开。
6. 对另外两个文件重复第 4、5 步。
7. 导入后切换到每个账本，在 **Statistics** 里选 **All time**，分别对比 **Invoiced** 和 **Paid** 与第 2 步记下的数字。

转换规则：

| 旧版 | 新版 |
| --- | --- |
| 供应商或客户名称 | 去掉首尾空格；空名称变成 `Unnamed supplier` 或 `Unnamed customer`；同一文件里重名（不区分大小写）的变成 `名称 (2)`，并在预览中提示 |
| 日期（毫秒时间戳） | 按本机时区换算成 `YYYY-MM-DD`；`0` 或空值表示没有日期 |
| 金额（小数） | 以整数“分”保存，四舍五入到 0.01，避免浮点误差 |
| 记录顺序 | 保留为创建顺序；账目表按发票日期排序（旧版的拖动排序不再保留） |
| 记录 id | 有效且不重复的保留，否则重新生成 |

安全措施：

- 导入先把数据分块（每块 1000 条）写进临时表，最后一步才一次性替换现有数据。中途出错或关闭页面，现有数据不变；网络短暂中断时会自动重试。
- 新版的 **Settings → Download backup** 随时可以导出完整备份（三个账本都在一个文件里），这个文件也能在同一处重新导入，会替换全部三个账本。旧版 Supplier Records 2.x 的备份文件也能导入，进入 Suppliers。
- D1 自带 Time Travel，可以把数据库恢复到过去任意一分钟（免费版 7 天内，付费版 30 天内），见 `pnpm cf d1 time-travel restore --help`。
- 旧版网站在删除部署流程后不会再更新，但会继续在线。核对完新版后，可以在两个 GitHub 仓库的 **Settings → Pages** 里停用它们；在那之前，旧数据始终留在原来的浏览器里。

## 目录结构

```
src/          前端：views/ 页面，components/ 组件，lib/ 同步（store）、按需查询（queries）、
              备份导入导出（transfer）、分段渲染（progressive）和格式化
server/       Worker：路由、认证、校验（zod）、D1 读写
server/agent/ 账本助手：对话循环、工具、改动清单、记忆、调用 Claude
shared/       前后端共用：类型、金额、日期、备份格式与旧版转换
migrations/   D1 表结构，以及维护汇总的触发器
test/unit/    共用逻辑的单元测试
test/worker/  在 workerd 中运行的 API 测试
scripts/      d1-migrate.mjs：按 cloudflare.config.ts 里的 id 执行迁移
```

## 数据同步与认证

- 编辑会立即显示，并按顺序写入服务器；断网时会排队，联网后自动重试，侧边栏底部显示保存状态。
- 应用启动、窗口重新获得焦点或标签页重新可见时，会向服务器确认数据版本，有变化才重新下载；已打开的账目过期后会重新加载。所以在另一台设备上的修改，切换回来就能看到。
- 登录后 cookie 有效 180 天，使用中会自动续期。脚本也可以带上请求头 `Authorization: Bearer <令牌>` 调用 API，例如分页导出 `/api/export?after=0`。
- 金额以整数“分”存储，日期以 `YYYY-MM-DD` 文本存储，不受时区影响。

## 数据量与性能

数据按需加载，按约 100 万条记录、几千个账户设计：

- 服务器用触发器维护每个账户、每个账本每个月的汇总（记录数、未付数和金额、最早未付日期、发票和支票合计）。打开应用只下载三个账本的账户列表和这些汇总；数据没有变化时，只确认一下版本号。
- 账目按账户和年份分页加载（每页 1000 条），长表格和列表分段渲染。
- 待付发票、搜索、最新发票和统计都在服务器上按账本查询，全部走索引，不会读到其他账本的数据。
- 每次写入都会返回更新后的汇总，页面不用重新加载。

本地实测：100 万条记录、3000 个供应商，Apple 芯片的 Mac 上运行 `pnpm dev`（测于加入客户账本之前；之后每张表多了一个账本列，索引以账本开头，查询方式不变）。部署到 Cloudflare 后，每个请求还要加上几十毫秒的网络时间。

| 操作 | 耗时 |
| --- | --- |
| 打开应用（供应商列表和汇总，压缩后 112 KB） | 23 ms；没有变化时 7 ms |
| 普通供应商（约 200 条）的全部账目 | 9 ms |
| 最大的供应商（54,203 条）的全部账目 | 首页 0.5 秒，全部 4.4 秒 |
| 待付发票搜索 | 60–75 ms |
| 一年的统计 | 47 ms |
| 修改一条记录 | 5 ms |
| 删除一个有 5 万条记录的供应商 | 0.1 秒 |
| 下载完整备份（249 MB） | 15 秒 |
| 导入 100 万条 | 约 2.5 分钟 |

### Cloudflare 免费版的限制

| | 免费版 | Workers Paid（每月 5 美元） |
| --- | --- | --- |
| D1 写入 | 每天 10 万行，UTC 0 点（马来西亚早上 8 点）重置 | 每月 5000 万行，超出部分每百万行 1 美元 |
| D1 读取 | 每天 500 万行 | 每月 250 亿行 |
| 单个数据库大小 | 500 MB | 10 GB |

（以上数字摘自 2026 年 12 月的 Cloudflare 文档，以官网为准。）

- 导入时每条记录大约写入 7 行（记录本身、索引和月度汇总），平时修改一次写入 3 到 10 行。所以免费版每天大约能导入 1.3 万条，或修改约 1 万次。超出当天额度后，数据库会拒绝所有请求，直到额度重置。
- 100 万条记录约占 370 MB。导入时新数据先写进临时表，旧数据到最后一步才删除，所以替换数据时需要能容纳两份的空间。
- 几万条记录以内用免费版就够。数据接近百万条，或者要一次导入大量数据，请先在 Cloudflare 控制台升级到 Workers Paid。
- 大文件请用电脑浏览器导入：100 万条的备份文件约 250 MB，浏览器解析时大约要用 0.5 GB 内存。
