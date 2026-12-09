# 钉钉 AI 表按钮与 Automa 接线

用于真实 AI 表自动化配置、表内按钮唤起浏览器流程，以及运行结果写回点击行。先分清执行位置，再生成文件或实施。仅升级技能、生成示例或审阅定义时，不创建、启用云流程，也不运行浏览器业务。

## 1. 选择触发方式

| 用户目标 | 实现 | 执行位置与限制 |
| --- | --- | --- |
| 点击按钮执行 AI 表内部动作或云 API | `WhenButtonClicked → 用户要求的动作 → UpdateRecord` | 钉钉云端；触发参数为真实 `sheetId`、`buttonFieldId`，同一按钮只能绑定一个云工作流。 |
| 点击表内按钮启动现有 Automa | 按钮 `open_link` 绑定本行 URL 字段；目标浏览器的 `visit-web` 接手 | 需要本机浏览器、正确 Profile、已安装且启用的 Automa 和目标网站登录态。 |
| 新行自动拥有浏览器入口 | `WhenRecordCreated → UpdateRecord(previous)` | 只写入口 URL，不上传、不发布、不打开用户电脑。 |

原生云按钮和 `open_link` 是两种按钮用途，不把同一字段同时假设为两种用途。普通链接按钮不执行网页 JavaScript，也不会自行发送 `automa:execute-workflow` CustomEvent。`publicId` 适合能控制 JavaScript 的自有页面，不是普通 AI 表按钮的替代配置。

没有中转服务器的浏览器路线是：

```mermaid
flowchart LR
  A[点击 AI 表本行按钮] --> B[打开官方业务页及本行定位片段]
  B --> C[同一浏览器 Profile 的 Automa visit-web]
  C --> D[先校验目标表和本行 ID]
  D --> E[读取本行并运行已核验业务步骤]
  E --> F[原生 HTTP 回写本行并 GET 核验]
```

钉钉云端 HTTP 请求不能直接控制用户电脑的扩展，也不能把云端的 `localhost` 当成用户电脑。

### 仅配置钉钉原生云按钮

如果用户只要点击 AI 表按钮执行云节点，不要求本机浏览器，直接构建 `WhenButtonClicked` 流程；不要求 targetUrl、marker、Automa安装或浏览器凭据。[原生按钮本行回执示例](examples/dingtalk-native-button.workflow.example.json) 使用演示ID，仅说明“按钮点击→本行测试回执”的最小拓扑，不可原样提交，也不把测试回执命名为业务成功。

取得真实表、可绑定的按钮和可写结果字段后，按本次 `workflow edit-example` 配置云动作；同一个按钮字段不能绑定多个云流程。创建/更新后核对云定义、按钮绑定和运行状态。获准测试时点击一次，确认回执只写触发行；再替换为用户要求的完整业务动作和成功判定。需要调用HTTP/Python时，只使用本次真实接口契约和云端可用授权，不把本机登录态当云端凭据。

## 2. 取得本次配置

复用会话中已经确认的目标，查询缺失项；不要让用户重复确认已授权的同一项配置。

- 同组织的 DWS profile、真实 `baseId`、`tableId`。
- 入口 URL 字段 ID、现有按钮字段 ID，以及新行就绪字段 ID。
- 用户选择的官方业务 URL，包含已确认必须保留的固定 query；不能默认套抖音或陌生中转域名。
- 独立的 main marker、只读 proof marker，以及“仅点击行”或“手动批量”的范围。
- 接入业务时再取得输入字段映射、唯一入队开关、成功证据和结果字段映射；只读唤起测试不需要应用凭据。

使用当前可访问的 `dingtalk-aitable` 技能和 `dws`。已知精确 leaf 直接调用；参数或风险语义不明时只查该 leaf 的 compact Schema，不查父 Help/Catalog。工作流节点结构取本次 `workflow edit-example`，不把旧 `flowSchema` 当新的编辑 DSL。命令示意中的大写值仅说明参数，实际执行须来自本次真实读取或用户明确提供的目标。

```sh
dws --profile PROFILE_ID aitable field get --base-id BASE_ID --table-id TABLE_ID --field-ids FIELD_IDS --format json
dws aitable workflow edit-example --format json
```

2026-12-03 本机契约核对：`workflow create/update/get/enable` 可用；create/update 提交完整 `workflow-dsl/v1`，没有已声明的初始停用或独立 dry-run 参数。当前 `field create` 的类型枚举不含 `button`，不能承诺 CLI 可新建按钮字段。未来执行仍以当时 Runtime Schema 为准。

URL 字段可按当前 `field create` 契约创建。按钮缺失且 CLI 未声明支持时，说明这个具体缺口，由用户在字段管理添加按钮，或按用户允许的 UI 路线完成；其余已授权、CLI 可完成的工作继续。已有按钮应先读取完整 config，保留颜色、文字和其他用户配置，只改本次需要的绑定，再独立读回。历史 `open_link` 配置是版本绑定样例，不代表网关支持任意 config。

## 3. 本地生成接线包

在 `vendor/automa-flow` 目录：

```sh
node bin/automa-flow.mjs dingtalk-button-bundle --config test/fixtures/dingtalk-button.config.json --out-dir /tmp/automa-button-demo
```

若宿主 `tsx` 启动发生 IPC 限制，可在同目录用等效入口：

```sh
node --import tsx src/cli/index.ts dingtalk-button-bundle --config test/fixtures/dingtalk-button.config.json --out-dir /tmp/automa-button-demo
```

示例只有合成 ID，用于离线生成演示，不可原样提交真实表。实际配置 JSON 接收：

| 配置 | 含义 |
| --- | --- |
| `baseId`、`tableId` | 本次已确认目标 |
| `launchUrlFieldId`、`buttonFieldId` | 可写 URL 字段及现有按钮字段 |
| `mustHaveFieldId` | 新行就绪字段，必填单个 fieldId；不是数组 |
| `targetUrl` | 明确指定的 HTTPS 业务页；固定 query 保留，不能有原有 fragment 或 URL 凭据 |
| `marker` | main 的独立路由标记，不是认证凭据 |
| `proofMarker` | 可选；省略时生成独立 proof 标记，两者不能互为子串 |
| `name`、`buttonText` | 可选显示名称 |
| `recordIds` | 可选；明确要补入口的已有记录 ID |

生成器只写本地文件：

- `new-row-entry.workflow.json`：新行填写入口的完整云 DSL。
- `button-field-config.proposal.json`：已有按钮绑定建议，实施前与真实字段配置合并。
- `existing-row-entry-patch.json`：仅在提供已有行 ID 时生成，只写入口列。
- `readonly-wakeup.automa.json`：独立 marker 的只读唤起证明；只记录范围校验结果，不请求业务 API、不上传、不回填。
- `row-scope.js`：main 可复用的定位校验段。接入原生 `tab-url` 声明的 `dingtalkEntryUrl`，通过后设置 `targetBaseId`、`targetTableId`、`targetRecordId`、`rowScopeValidated`；业务拼接处自行接续，不把它当完整业务流程。
- `routing-contract.json`：main/proof URL 前缀和生成契约。

按钮提案文件的 `config` 才是候选字段配置，其外层说明和 ID 不是 `dws field update --config` 的参数。读取现有配置后只合并本次需要的操作/链接属性，再提交真实目标配置，不直接把整份提案传给 DWS。生成器拒绝覆盖同名产物，以免上次已有行补填文件残留；重跑使用新的输出目录。

生成不等于 DWS 发布、远端绑定、扩展导入或业务完成。构建器不把任意旧发布 JSON 的字符串替换假装成通用 adapter；业务段应来自现场已验证流程，明确改单行取数和目标回填，再做语义回归。

## 4. 官方页面及本行范围

目标形式为：`官方URL#独立marker?baseId=…&tableId=…&recordId=…`。片段不作为 HTTP 请求目标发到业务服务器，但仍不是秘密或鉴权通道，不能放 token、appSecret 或签名附件地址。

Automa 使用 `visit-web` 匹配带分隔符的 `#marker?`，经原生 `tab-url` 读取其执行标签页地址，在认证和所有业务动作前核对：

1. HTTPS origin、pathname、固定 query 与配置完全一致。
2. fragment marker 精确一致，只允许各出现一次的 `baseId/tableId/recordId`。
3. Base/Table 与冻结目标一致，recordId 格式合法；拒绝缺参数、额外参数、重复参数及编码绕过。

`isUrlRegex=false` 的字面 marker 可能按子串命中，所以 proof marker 不能简单使用 `mainMarker + '-proof'`。主入口不能命中 proof，proof 也不能命中主监听。进入业务页后清除路由片段时，canonical URL 应不再触发同一工作流。同一入口保留一个已启用监听者；迁移旧云流程的停用按实际 Runtime 授权执行，不因为更新本地 JSON 就关闭生产流程。

主流程优先直接 GET `records/{targetRecordId}`，并核对响应 ID。不把列表第一条或另一条“也满足条件”的记录作为后备。若现有流程只能分页，所有页仍只寻找冻结 ID，找不到就结束。每次点击最多执行目标行一次。

是否按某个“是/否”字段入队、失败后开关是否关闭、状态用几种值，均沿用本次用户已确认的规则；不要把历史抖音案例的列名、状态或账号变成技能通用默认值。

## 5. 用 CLI 实施与独立读回

AI 表业务命令按当前 DWS 契约逐条原样执行，保留完整回执；不把写命令接到 shell 管道、重定向或额外处理命令。文件准备与解析在本地单独完成。

已有按钮的绑定样式：

```json
{
  "operationType": "open_link",
  "linkConfig": {"linkType": "bind-field", "boundFieldId": "REAL_URL_FIELD_ID"}
}
```

这是待合并配置片段，不是可直接创建按钮的 Schema。新行辅助触发器必须有 `sheetId` 和 `mustHaveFields`；当前 DSL 为记录创建后24小时内首次填写该字段时触发。更新动作固定 `target.type=previous`、`step=start`、`rowId={"ref":"$.start.rowId"}`，只写入口字段。

```sh
dws --profile PROFILE_ID aitable workflow create --base-id BASE_ID --dsl @/absolute/new-row-entry.workflow.json --locale zh-CN --format json
dws --profile PROFILE_ID aitable workflow update --base-id BASE_ID --workflow-id FLOW_ID --dsl @/absolute/new-row-entry.workflow.json --locale zh-CN --format json
dws --profile PROFILE_ID aitable workflow get --base-id BASE_ID --workflow-id FLOW_ID --format json
dws --profile PROFILE_ID aitable workflow enable --base-id BASE_ID --workflow-id FLOW_ID --format json
```

根据本次目标选择 create 或 update，不把示意的两个写命令连续用于同一流程。update 前保存当前定义和原 DSL，提交完整目标 DSL；不得把服务端编译结果中的运行时表达式直接塞回编辑 DSL。

create/update 需检查实际返回信封、`valid=true`、`issues=[]` 和真实 flowId；更新的 ID 必须匹配目标。`enabled=true` 仅表示启用动作回执，须 get/list 确认实际 `RUNNING`。结果未知时先查真实 ID/唯一目标，不自动重复 create/update/run。启用授权按用户原话及会话已有授权判断，已明确要求接通并启用时直接完成，不机械再问；只生成或只升级技能不提供线上配置授权。

接口不能保证初始 STOP、而用户尚未授权运行时，先准备具体、可审阅的本地定义并说明发布/运行影响，再解决这一个缺口；不能先创建可能立即运行的流程，再当成停用草稿。不能发明 `--disabled`、`enable:false` 或专用 `--dry-run` 参数。

已有行补入口使用真实 ID 列表及当前 `+record-update` 契约，只改入口字段；独立按同一批 ID 读回，验证每个 URL 的 recordId。不要重建记录、改视频或改业务结果来接线。

## 6. 业务结果回填

范围通过后冻结 recordId，取数、任务领取、提交成功判定、结果写入和 GET 回读都使用它。云端新行辅助的“本行入口已写入”不证明浏览器业务结果已写入。

业务输入与输出字段按用户确认映射；例如原视频附件与发布后作品链接不能默认用同一列。原生 HTTP 写表后再 GET 同一行核对目标、状态、结果和真实链接。浏览器 DOM 变化、进入管理页、接口受理、审核通过及可播放是不同业务证据，按场景给出准确结论。

提交已确认而结果链接延迟时，保存已提交/待补结果等本次约定状态，恢复时只查询和补结果，不重新执行发布。页面或 API 结果未知、写入超时或回读不符时停止自动重放。普通表格的任务号 PUT→GET 只有冲突检测，不能承诺跨电脑原子锁；同一队列采用一个执行实例或另有已验证锁机制。

## 7. 验收与交付

先运行生成物 `validate --production`、`doctor` 及对应自然语言用例，零 error 后交付。只读 proof 没有认证依赖；业务 JSON 仍必须枚举自身的 Credentials/Storage Variables、网站和表权限，不从 proof 推断凭据齐全。

先验证独立 proof marker：手动打开 proof URL 只验证浏览器监听；要验证真正的表内按钮，在已授权测试行临时填写 proof URL、读回、点按钮、观察 proof，再恢复该行 main URL 并核对。测试期间不能让 proof URL 命中业务 main。新行辅助可用允许的测试行验证，但只应改变入口字段，不触动发布开关和结果。

业务部分验证目标行、其他行不被误选；成功结果写回原行；失败、未知和待补结果不自动重做。缺行、返回别行、错域名/路径/query、marker 冲突、缺/重复/额外参数都应在业务动作前拒绝。

分别报告：本地生成、DWS 发布与字段读回、目标 Profile 导入/启用、按钮实际唤起、业务结果和原行回读。浏览器没有 Automa、插件停用、不同 Profile、钉钉内置浏览器不带扩展、Storage 缺失或网站未登录时，不能称端到端通过。首次在新电脑/Profile交付，按 [delivery.md](delivery.md) 重新预检。CLI 配置回执、旧版历史日志或一次只读 proof 均不能替代当前完整业务验证。
