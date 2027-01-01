# `@miorin/text-morphisms` 设计

本文定义 `@miorin/text-morphisms` 独立同构库的产品边界、算子代数、动态 Schema、界面形态、分层不变量与验收标准。

## 要解决的问题

输入草稿与口述转写往往需要经过多种性质截然不同的文本处理：单字母缩写合并（`A P I → API`）、
术语大小写与混排校对（`github → GitHub`）、大模型口述润色（去重、断句、改口与上下文纠错），
以及只提示风险、不改文字的校验器。

在早期的插件实现中，这些能力被拆成两套割裂的系统：口述润色先直接改字再叠出原位绿/红对照，
草稿术语校对则保持原文不动、只在底纹与弹窗里等待手动打钩；确定性改写又容易误流进大模型提示词，白白消耗上下文预算。

本质上，它们都是作用在文本上的可组合**改写算子（Morphism）**。
将其抽成脱离宿主的独立同构库后，确定性本地改写、模型改写与只读风险校验共享同一套极简代数、
同一套有序编排界面和同一套统一改写审阅界面，可被 DSH 插件、Web 编辑器或 CLI 复用。

## 设计理念

1. **严格一元、纯线性、函数式。** 每个算子从一段文本与只读上下文映射到结构化改写结果；管线按明确顺序串行推进，
   每一步产出不可变快照，不引入隐式共享可变状态。
2. **极简唯一原语。** 算子对外只输出字面区间 `Patch[]` 与整体 `Metadata`，不在协议层引入正则、
   条件脚本等复杂匹配语法；任何复杂逻辑（Trie、词库守卫、正则或模型调用）都封装在算子内部。
3. **自信原则（Happy Path）。** 只要算子对规则准确率有足够信心，对应改写就默认 `preselect: true` 走主路径；
   偶发改错由用户在审阅界面单点取消或回退。
   内部检测到高风险变化（如模型改写否定词或数字）时，算子主动将该条降为 `preselect: false` 并附带警示。
4. **有序编排，不做自由画布。** 文本改写主流程天然偏线性。
   节点编排界面采用类似配方轨道的有序列表（调序、启停、增删、按动态 Schema 配置参数），
   拒绝容易拉乱且不适配窄屏的自由 2D 无限画布。
5. **数据与代码分离、零运行时依赖。** 用户保存和分享的「管线配置」是纯 JSON 数据，不含可执行代码；
   算子实现由宿主或应用注册进 Registry；本包保持零运行时依赖（词库、模型等均通过配置或只读上下文注入）。

## 核心算子代数

```ts
export interface MorphismContext {
  readonly signal?: AbortSignalLike
  /** 按动态 Schema `ref` 槽位解析宿主作用域内的外部资产（如当前工作区词表或模型客户端） */
  readonly resolveRef?: (kind: string, id: string) => unknown
  /** 可选只读作用域标识（如 workspaceId），供调用方缓存或诊断使用 */
  readonly scopeId?: string | null
}

export type TextMorphism<Config = unknown> = (
  text: string,
  config: Config,
  ctx?: MorphismContext,
) => MorphismResult | Promise<MorphismResult>

export type MetaSeverity = 'info' | 'warn'

export interface PatchAdvisory {
  readonly severity: MetaSeverity
  readonly code?: string
  readonly message: string
}

export interface PatchMeta {
  readonly source?: string
  readonly ruleKey?: string
  /** 统一承载单条或多条风险警示（例如同一处同时触发否定词与数字改动） */
  readonly advisories?: readonly PatchAdvisory[]
  readonly detail?: Readonly<Record<string, string | number | boolean>>
}

export interface Patch {
  /** UTF-16 左闭右开坐标，满足 0 <= start <= end <= text.length，且不得切破 UTF-16 代理对 */
  readonly start: number
  readonly end: number
  /**
   * 替换后的字面文本：
   * - 存在字符串（含 "" 删除）表示文本改写；
   * - 省略（undefined）表示原样不动，仅复用区间定位挂载 span 级 metadata。
   */
  readonly to?: string
  /** 仅对带 `to` 的改写有效；默认 true（走 happy path） */
  readonly preselect?: boolean
  /** 局部（span 级）metadata */
  readonly meta?: PatchMeta
}

export interface PassageMeta {
  readonly severity: MetaSeverity
  readonly code?: string
  readonly message: string
}

export interface MorphismResult {
  /** 空列表 [] 即 noop；模型或整段改写算子在内部通过共用 diffToPatches 折算为 patches */
  readonly patches: readonly Patch[]
  /** 整体（passage 级）metadata，用于不绑定具体区间的全局提示或风险警告 */
  readonly meta?: readonly PassageMeta[]
}
```

### 四类典型算子的统一表达

- **确定性局部改写（如单字母缩写合并、词表大小写）**：直接产出带 `to` 的 `Patch[]`，默认 `preselect: true`，
  `meta` 携带 `source` 与规范 `ruleKey`。
- **模型整段改写（如口述润色）+ 内置变更校验**：模型先输出完整新文本，
  算子内部调用库内置的 `diffToPatches(before, after)`（沿用经中英混排验证的 `Intl.Segmenter` 词级 LCS 对齐、
  窄化、空白桥合并与 `MAX_CELLS` 保护策略）折算为 `Patch[]`。
  凡是需要对比改写前后文本的校验器（例如检查否定词、数字、
  日期变化的 `advisory`），**直接内聚在它所关心的改写算子内部运行**，
  把警示挂到对应 `Patch.meta.advisories`（可顺手置 `preselect: false`）或写入 `PassageMeta`，
  不改动外层算子的一元签名，也不破坏线性结构。
- **独立强校验器（不改字，定位可疑片段）**：输出省略 `to` 的 `Patch[]`，
  直接复用区间的坐标定位与映射能力呈现 span 级提醒。
- **独立弱校验器（不改字，整体提示风险）**：输出 `patches: []` 与 `meta: [{ severity: 'warn', message }]`，
  提醒用户通读核对。

### 管线执行、组合与 Headless 审阅语义

管线按节点顺序线性执行 $M_1 \to M_2 \to \dots \to M_n$，产出不可变执行轨迹 `PipelineTrace`：

1. **单步输出严格校验（`validatePatches`）**：
   - 坐标必须为整数且满足 `0 <= start <= end <= text.length`，不得切破 UTF-16 代理对（高/低代理项中间）；
   - 按 `(start, end)` 升序且互不重叠：允许零宽插入（`start === end`）与紧邻的 `[end, ...)` 共存，但禁止同点双零宽插入；
   - 无变化替换（`to === text.slice(start, end)`）若无 `meta` 则自动剥离，
     若有 `meta` 则归一化为纯标注 Patch（移除 `to`）；
   - 违反合法性不变式时视为该步执行失败，绝不静默截断或越界切片。
2. **生效推进与冲突闭环**：
   - 推向下一步 $M_{k+1}$ 的输入文本，只应用第 $k$ 步的**已生效改写**（带 `to` 且 `preselect !== false`）；
   - **上游未预选建议与下游碰撞**：若上游 `preselect: false` 建议的区间被下游已生效改写覆盖，
     该建议在审阅状态中标为 `superseded`（不再与下游独立冲突）；若多个 `preselect: false` 建议命中重叠区间，
     在审阅状态机中按**互斥候选组**管理（启用其一自动取消冲突项）。
   - **纯标注 Patch 的映射与挂靠**：省略 `to` 的纯标注若未命中已改区间，随下游编辑做坐标前向映射；
     若落在下游已改区间内，自动挂靠到所属改写块/复合块的 `advisories` 列表中，不丢失也不悬空。
3. **跨步重叠的复合块与分步回退（Headless 审阅状态机）**：
   - 互不重叠的跨步已生效改写各自成为独立审阅项（保留来源节点标识）；
   - 当下游已生效改写与一个或多个上游已生效改写区间重叠时，按原始坐标区间连通分量合并为一个**复合改写块**，
     保留有序分步快照 `steps: readonly ReviewStepSnapshot[]`（`steps[0]` 为原文，后续依次为各触及节点的阶段文本，
     末项为最终文本）与当前指针 `activeStepIndex`；
   - `./core` 导出的 headless 审阅状态机支持：
     - `toggleReviewItem(state, id)`（在最终态与原文间切换）；
     - `setReviewItemStep(state, id, stepIndex)`（**支持分步回退**，例如保留步 1 的确定性 `API` 合并，
       仅撤销步 2 的 LLM 改写）；
     - `setAllReviewItems(state, enabled)` 与 `renderReviewedText(state)`；
     - 所有交互均基于不可变 `PipelineTrace` 本地完成，零模型重调。
4. **取消、超时、容错与缺节点处理**：
   - 支持 `ctx.signal` 中止与节点级 `timeoutMs`；
   - 节点级 `onError` 支持 `'skip'`（默认：保留上一步有效文本并记录结构化错误进 `Trace`）与 `'abort'`（中止整链）；
   - 通用执行器将未注册的 `morphismId` 记为 `missing`，按 `onError` 继续或中止。
     `<PipelineEditor>` 保留占位卡片与原始参数，允许用户移除该节点。

## 动态 Schema 与注册表

- **算子定义（`MorphismDefinition`）** 包含 `id`、默认显示名与说明、角色标签（`rewrite` | `validate`）、
  执行属性（`local-deterministic` | `model` | `async`）、声明式 `ConfigSchema`、默认配置与算子实现（`TextMorphism`，
返回 `{ patches, meta? }`）。宿主可在注册时声明正整数 `maxInstances`，缺省不限。
按 `morphismId` 计数，停用的节点仍占一个名额。
- **轻量动态 Schema**：纯数据 JSON 结构，描述字段键名、类型（`boolean`、`number`、`string`、`enum`、
  `stringList`、`ref`）、默认值、约束与纯数据显隐条件
  （`visibleWhen: { field, equals | in | truthy }`，禁止函数或字符串表达式求值）。
Schema 校验错误统一返回结构化 `{ path, code, params }`，不硬编码单一语言文案。
- **纯数据管线配置（`PipelineSpec`）**：
  `version: 1` + 有序节点列表 `nodes: readonly { id, morphismId, enabled, config, onError?, timeoutMs? }[]`，
  经 JSON 往返序列化完全保真。

`validatePipelineSpec` 校验数据结构和节点 ID。
保存前，`validateRegisteredPipeline(value, registry)` 还校验算子是否已注册、
实例数与每个节点的参数，成功时返回补齐 Schema 默认值的管线。
错误路径指向具体节点与字段，如 `nodes[2].config.digits`。

执行器在调用任何步骤之前检查整条管线的实例数。
超限时原文保持不变，轨迹仅记录首个超限节点的 `invalid-config` 与 `max-instances`，并置 `aborted`。
由此即使重复节点出现在末尾，前面的模型也不会被调用。

## 术语匹配与建议（`./glossary`）

`mergeTerms(base, global, workspace)` 按基础、全局、工作区的顺序覆盖同键规则。
键只折叠 ASCII 大小写和水平空白。`compileTerms` 编译一次，供同作用域的本地校对、缩写合并和参考筛选共用。
存储、作用域解析、输入校验、配额和发送授权由调用方管理。

`scan(text)` 按原文从左至右做最长匹配，返回两组按位置排序的 UTF-16 半开区间。

- `matches` 只包含有改动的候选。大小写纠正保留原文空格并预选，别名替换等待确认。
- `ranges` 记录所有命中。正确写法、别名目标、停用项和跨层循环成员即使没有候选，也保护所在位置。

`glossary-suggestions` 通过 `resolveRef('glossary', 'active')` 取得当前输入的扫描结果，同步生成补丁。
`meta.source` 标识规则来源，`meta.ruleKey` 保留可停用的原始键，包括 `IP 地址` 对应的 `ip地址`。
草稿可在同一份原文上分别调用两个算子，使用同一次扫描的候选和占用区间。
预选只决定预览的初始写法，写入由编辑器控制。

`GlossaryRequest` 和 `GlossaryViews` 描述同一次查询所需的缩写与个人参考视图。
`personalReferences(index, vocabulary)` 从完整匹配中筛出个人规则，按键去重。
随附词汇由 `vocabularyFor` 按调用方指定的数量选取，工作区优先。
缩写算子的输出不会自动成为参考词条。

`exampleReferences(global, workspace, excluded)` 优先取工作区例句，同句覆盖全局，排除项只作用于继承句。
`pinned` 按保存顺序保留最多两条固定句。`search(text)` 按各分句与动态例句的相邻词元对计算 Dice 相似度，
取至少三对重合且最高分超过 0.30 的前三句，同分按工作区优先、保存顺序排列。
例句只供参考，不产生补丁。

## 分块组合子（`chunkMorphism`）

句子分割与标点处理产出的是句子列表（`List`）而非单段文本自同态，因此不在 `PipelineSpec` 中作为算子节点存在。
当单个有界上下文算子（例如小窗口润色模型）需要按外部提供的区间列表逐块执行时，
可使用高阶组合子 `chunkMorphism(morphism, selectSpans)` 将其提升为普通的一元 `TextMorphism`：

- `validateSpans(text, spans)` 拒绝越界、空或逆序区间、重叠及代理对切分。
- `chunkMorphism` 按顺序在各区间切片上调用 `morphism`，把局部 `Patch[]` 抬升回原文坐标，
  并合并相邻分块边界上兼容的零宽插入（避免误触 `duplicate-zero-width`），对外仍严格保持 `Text -> MorphismResult` 签名，
  不向 `runPipeline` 引入隐式区间状态。

## 单字符缩写合并（`spaced-acronyms`）

算子用 `ctx.resolveRef('acronyms', catalogueRef)` 取得只读目录，默认引用 `active`。
`AcronymCatalogueLike` 提供 `entries` 和可选的 `disabled`。
`AcronymView` 还提供 `protectedRanges(text)`，按本步实际输入返回按起点升序排列的非空占用区间。
先匹配完整缩写，再剔除相交补丁，相邻区间互不影响。
前一步改变了文本时，调用方对新输入重新扫描。
词条和停用项由目录统一管理，节点只配置来源与预选方式。

- **停用保护掩码**：`disabled` 中的词条在 Trie 中保留为 `{ to: null }` 掩码（而非直接删键），防止停用 `iOS`、
  `vLLM` 或 `gRPC` 后 `i O S` 退化命中 `O S → OS` 错改成 `i OS`。
- **支持形态**：纯大写（`API`、`DSH`、`HTTPS`、`AI`、`UI`、`IP`、`RAM`）、混合大小写逐字母缩写（`IoT`、
  `DDoS`、`NVMe`、`LoRA`、`MoE`、`SaaS`、`iOS`、`gRPC`、`vLLM`）与纯字母数字缩写（`W3C`、
  `S3`、`ES6`、`K8s`、`IPv4`、`IPv6`、`P2P`、`MP4`）。
- **显式非目标**：第一版只处理单个水平空格分隔的单字符序列，暂不处理半粘连（`A PI`、`D SH`）与点分隔（`A.P.I`）。
- **四重加固守卫**：
  1. **整串拦截（覆盖大写、小写与尾部数字）**：
     左右紧邻不得再出现「单空格 + 单字母（大写或小写）」或右侧紧邻「单空格 + 单数字」（拦截 `M A P I`、`A P I S`、
     `A C P I`、`检查 m a p i`、`I P V 6 4`、`S 3 2`；已知保守取舍：句首大写的 `A C P U` 或 `I S S H` 宁漏不错；
     小写冠词 `a` 后跟大写 `C L I` 如 `a C L I tool` 允许放行）。
  2. **表面大小写约束**：
     - 纯大写缩写要求全大写（`D S H`、`A P I`），
       或仅限 ≥3 字符且左右不邻拉丁词时的全小写（如中文语境 `检查 d s h 的 a p i`）；
       绝不接受首小写后大写的混杂形式（拦截 `a C P`）。
     - 混合大小写缩写接受全大写（`I O T`、`N V M E`）或与目标逐位一致的大小写（`I o T`、`i O S`、`N V M e`）。
     - 字母+数字缩写要求字母部分全大写或与目标逐位一致（如 `I P V 6`、`I P v 6`、`K 8 S`、`K 8 s`），
       ≥3 字符且不邻拉丁词时允许全小写（如中文语境 `配置 k 8 s 集群`）。
  3. **严格单空格分隔与禁制表符**：单字符之间只允许**单个水平空格**（`[ \u00A0\u3000]` 等单个 `\p{Zs}`），
     拒绝 `\t`（`A\tP\tI`）与多空格对齐列（`A    P    I`）。
  4. **局部语境、代码跳区与高危 2 字母守卫**：
     - 代码跳区完整跳过围栏代码块（```` ```...``` ````）、行内反引号（`` `...` ``）、路径/URL/标识符与运算符，
       同时放行中英文引号、书名号、括号（`「A P I」`、`“D S H”`、`[A P I]`）与 `U+FFFC` 芯片占位符作为合法词界。
     - 同分句（前后约 20 字符）排除选项/按键/坐标/「保留空格」语境（注意只排除 `选项`，
       **不排除过宽的 `选择`**，保证「请选择 A I 模型」「选择 A P I 密钥」正常命中）。
     - **含 `A` / `I` 的独立 2 字母缩写**：仅允许全大写；当紧邻英文词上下文（例如前接英文
       编号引导词 `Option/Grade/Plan/Step/Type/Part/Group/Class/Level/Section/Track/Case`
       或后接英文小写实词/代词谓语如 `A I think` / `A I got` / `A I made` / `I P ...`，
       或双侧均邻普通拉丁词且呈 `X I <verb/word>` 主语结构）时保守跳过，而中文混排（`打开 A I 设置`、`修改 U I`、
       `换一个 I P`、`查看 I D`）及明确英文技术短语（`the U I panel`、`my I P`）正常命中，以完备正反例测试集锁定边界。
- **输出元数据**：默认 `preselect: true`，每个 `Patch.meta` 携带显式 `source` 与 `ruleKey`（统一使用折叠后的规范键）。

## 中文数字转写（`chinese-numerals`）

`chinese-numerals` 是零运行时依赖、无需词表即可独立运行的本地确定性改写算子（默认 `preselect: true`，
`meta.source = 'chinese-numerals'`，`meta.ruleKey` 为命中的原始汉字串）。
同一模块还导出 `normalizeChineseNumeral(raw)`，供下游变更校验器（如否定与数字风险提示）共享严格数值等价判定，
避免 `万/亿`、小数、百分数与千分数转换被误报为数字篡改。

- **共享保护区与词表避让**：复用 `./protected-spans.js` 跳过围栏代码块、行内反引号、
  URL 与路径；若宿主通过 `resolveRef('acronyms', catalogueRef)` 提供带 `protectedRanges(text)` 的视图，
  自动避让显式术语区间；未提供引用时照常运行。
- **支持转换的精确形式**：
  - 精确复合整数（使用 `BigInt` 累计，长度 ≥ 2）：支持 `十/百/千/万/亿` 严格位权语法与跨节零桥规则（`十二 → 12`、
    `五百一十二 → 512`、`九万 → 90000`、`一万两千 → 12000`、`十万零五百 → 100500`、
    `三亿五千万 → 350000000`、`二〇二六年十二月二十九日 → 2026年12月29日`）。
    `两` 仅在 `[百千万亿]` 前及非时刻单字小数点前作数词，末尾重量单位 `两` 不吞入数字（`二十两银子 → 20两银子`）。
  - 连读单汉字数字：`≥ 3` 位直接逐位转写（`四零六零 → 4060`、`五二三一九 → 52319`、`四零四 → 404`）；
    `2` 位仅限前导零代号（`零三号 → 03号`）及带 `后/年代/年` 后缀的年代简称（`八零后 → 80后`、`九零年代 → 90年代`）。
  - 常见画幅比例支持 `1:1`、`2:1`、`3:2`、`4:3`、`5:4`、`16:9`、`16:10`、`21:9`、`32:9` 及其反向写法。
    「比」两侧可用汉字或阿拉伯数字，允许留空格。
    每个比例整体转写，保留原顺序（`四比三 → 4:3`、`16比九 → 16:9`、`九比十六 → 9:16`）。
    普通比较句（`四比三大一`）和连续配比（`四比三比二`）不套用画幅规则。
  - 小数、口述版本号及识别器半转写的阿拉伯-中文混写形式（`零点零五 → 0.05`、`0点05 → 0.05`、`2点5G → 2.5G`、
    `Qwen3点5B → Qwen3.5B`、`1.8点0 → 1.8.0`、`1点8.0 → 1.8.0`、`192点168点1点1 → 192.168.1.1`），
    以及百分数/千分数（`百分之五 → 5%`、`百分之5 → 5%`、`百分之0.05 → 0.05%`、`百分之0点05 → 0.05%`、
    `千分之10 → 10‰`）。
- **六道防误伤守卫（宁漏勿错）**：
  1. **最长连续数词原子切分**：遇非法或拒收的连续数词簇时整段跳过，不在内部偏移处截断误转（拦截 `二三十`、
     `十四五`、`二十三四`、`一五一十`、`九九八十一`、`三七二十一`）。
  2. **保留自然单字与裸位权词**：独立单字数词保持原样（`三个文件`、`两次`、`八秒`、`周四`、`看一看`、`十分重要`、
     `十两`）；除句首/词首裸 `十` 外，拒绝无前置系数的 `百/千/万/亿`（拦截 `千万别`、`万一`、`百分之百`）。
  3. **严格零桥**：拒绝口语末位省略（`一百二`、`两千五`、`三万五`、`一亿五`）与非法插零（`二十零五`、`一万零两千`）。
  4. **成语与固定表达黑名单**：整段保护 `三三两两`、`七上八下`、`十有八九`、`乱七八糟`、
     `七零八落`、`十二生肖`、`二十四节气`、`三十六计`、`七十二变`、`十万火急`、`十万八千里`、`百万富翁`、
     `退一万步`、`九一八` 等高频固词。
  5. **时刻、历法、概数与节日守卫**：跳过 `下午三点零五分`、`三点零五分`、`两点零五`、`下午3点5分`、
     `0点05分`、`00点30` 等钟点时刻；对双侧阿拉伯数字的 `<1..24>点<00..59>`（ASR 会把「三点一五」与「三点十
     五」坍缩为同形 `3点15`）要求显式版本前缀 `v`/`V` 或度量/技术单位后缀（如 `v2点15`、
     `1点25倍`、`3点15%`、`1点44MB`），保留 `我们3点15开会`、`改到10点30`、`14点00集合`；
     跳过 `十二分精神/感谢`（保留 `十二分钟 → 12分钟`）、`二十几个`/`二十来个`、
     `正月十五`/`大年三十`/`年三十`、`双十一`/`十一假期`、`二十大`（保留 `二十大类 → 20大类`）。
     小数/版本号允许紧邻 ASCII 字母（如 `Qwen3点5B`、`TLS1点3`），但拒绝下划线包裹的标识符（`foo_3点5_bar`）；
     非小数整数与连读串仍拒绝两侧均为 ASCII 标识符字符的嵌套串。
  6. **不转换金融大写**：暂不处理 `壹贰叁肆伍陆柒捌玖拾佰仟`。

## 界面形态（`@miorin/text-morphisms/react`）

提供同构、无宿主耦合的受控 React 组件，
遵循可插拔 UI 原语契约（`MorphismsPrimitives`）与可注入本地化文案（`messages` / `translate`，内置中英默认文案）：

### 1. 有序管线编排界面（`<PipelineEditor>`）

- 垂直有序的线性轨道，按执行顺序展示算子；启停开关常驻，上移、下移与移除收在每步的更多菜单里，
  从 Registry 添加算子时选中即添加，以及按动态 Schema 渲染的算子子选项表单（`<SchemaConfigForm>`，
  通过注入 `resolveRefOptions` 渲染 `ref` 字段下拉项）。
  已启用且有子选项的算子默认展开表单，点标题可收起，停用时自动收起。
- 数字与文本子选项在离开输入框或按回车后才提交，输入途中的半截数值不会传给宿主。
  数字超出范围时取最近的允许值，无法识别时恢复原值。
- 添加菜单只列出仍有名额的算子，全部满额时隐藏。
  删除节点会释放名额。
- 每步清晰标识「本地确定性 / 模型」与「改写 / 校验」徽章；遇到未注册 `morphismId` 时展示只读占位卡片并保留原始配置。

### 2. 统一改写审阅界面（`<RewriteReview>`）

- 首版定位为**独立受控的对照与列表审阅组件**（直接消费 `./core` headless 状态机，
  不耦合任何 live textarea portal 覆盖层）：
  - 默认展示 `preselect: true` 生效后的结果，支持逐处单点切换回原文、整段切换，
    以及在复合改写块上按 `steps` 分步回退（保留前置确定性改写、单独撤销后置模型改写）；
  - 清晰标注来源节点、跨步溯源、行内 span 级 `advisories` 以及顶部的整体 `PassageMeta` 风险条。

### 3. 行内术语校对（`<InlineTermReview>`）

在同一句原文中逐处对照写法，未预选的别名也能直接看到候选。
采用时划去原词并突出新写法，保留时让原词保持清晰、候选退为次要。
点按一处只切换这一处，方向键在各处之间移动，回车和空格切换当前选择。
指针打开时不抢焦点，键盘用户能辨认焦点。
宿主决定当前词的操作、关闭和批量写回方式。

## 子路径分层与不变量

| 子路径 | 运行环境 | 职责与边界 |
| --- | --- | --- |
| `@miorin/text-morphisms`（重导出 `./core`） | 全环境（零 Node / DOM / React / DSH） | 核心类型、管线执行器、`validatePatches`、`validateSpans`、`chunkMorphism`、`diffToPatches`、headless 审阅状态机、动态 Schema 与校验、注册表、内置 `spaced-acronyms` 与 `chinese-numerals` 算子及 `normalizeChineseNumeral`。 |
| `@miorin/text-morphisms/glossary` | 同 `./core` | 术语分层、索引、建议算子和参考视图。只导入核心类型，核心也无需加载词表。 |
| `@miorin/text-morphisms/react` | 浏览器 / React 18–19（零 DSH） | `<PipelineEditor>`、`<SchemaConfigForm>`、`<RewriteReview>`、`<InlineTermReview>`、内置默认原语与中英默认文案。 |

### 必须维持的不变量

1. **零运行时依赖、零 DSH 依赖**：`package.json` 不含 `dependencies`，`src/`、`test/`、
   `dist/` 零 `@deepseek-ai/*` 引用；`./core` 零 Node/DOM/React 依赖；导出的 `.d.ts` 不泄漏 Node 环境类型。
2. **可逆与零隐式重调**：审阅状态机中的所有单点切换、分步回退与整段切换均为纯本地状态更新，不触发模型重算。
3. **本地计算**。确定性本地算子不产生网络请求。
   下游模型步骤收到上游已生效的正文，额外术语参考由宿主单独授权和传入。

## 成功标准

| 场景 | 可观察结果 |
| --- | --- |
| 添加第三种算子 | 注册可调参数的混排空格步骤后，菜单和表单按定义呈现。调序改变模型收到的正文。保存后重放能独立撤回空格，也能还原全文。 |
| 术语与缩写共用规则 | 登记 `A P I 设置 → 接口设置` 后，原文「打开 A P I 设置，查看 A P I」的第一处只给术语建议，第二处可合并为 `API`。上游增加前缀后仍只合并第二处。 |
| 一元线性管线与冲突闭环 | 串联「缩写合并 → 模拟整段改写（`diffToPatches` + 多条 `advisories`）→ 弱校验器（`[]` + 整体 `meta`）」时，下游收到上一步已生效文本；重叠改写合并为支持分步回退的复合块；被覆盖的未预选建议标为 `superseded`，纯标注自动映射或挂靠；越界、重叠、同点双零宽插入与切破 UTF-16 代理对的 Patch 均被明确拒绝。 |
| 内置缩写合并算子 | 注入 `@miorin/cs-ai-acronyms` + 用户层后，命中纯大写（`A P I → API`、`D S H → DSH`）、混合大小写（`I o T → IoT`、`N V M E → NVMe`）与字母+数字（`I P V 6 → IPv6`、`K 8 S → K8s`），默认 `preselect: true`；停用 `iOS` 后 `i O S` 保持原样不退化成 `i OS`；`M A P I`、`检查 m a p i`、`I P V 6 4`、`a C P`、`A    P    I`、`A\tP\tI`、围栏代码块、`Option A I think` 与选项/保留空格语境零误伤；`请选择 A I 模型`、`「A P I」`、`a C L I tool` 正常命中。 |
| 内置中文数字转写算子 | 复合整数（`九千五百 → 9500`、`三亿五千万 → 350000000`、`二十两银子 → 20两银子`）、连读单字（`四零六零 → 4060`、`零三号 → 03号`、`八零后 → 80后`）、小数/版本号及混写形式（`零点零五 → 0.05`、`0点05 → 0.05`、`Qwen3点5B → Qwen3.5B`、`1.8点0 → 1.8.0`）与百分/千分数（`百分之五 → 5%`、`百分之5 → 5%`、`千分之10 → 10‰`）默认 `preselect: true` 精确转换；单字（`三个文件`、`十分重要`）、裸位权（`千万别`、`百分之百`）、成语（`三三两两`、`七上八下`、`十二分精神`、`十万八千里`）、概数与口语省略（`二三十`、`十四五`、`一百二`、`三万五`）、钟点时刻（`下午三点零五分`、`我们3点15开会`、`改到10点30`、`00点30`）、节日历法（`双十一`、`年三十`）、下划线标识符（`foo_3点5_bar`）及代码/URL/术语保护区零误伤；与 `spaced-acronyms` 及下游模型串联时支持分步回退。 |
| 动态 Schema、容错与上下文 | 声明式 Schema 校验返回结构化 `code + params`，纯数据 `visibleWhen` 正常求值，非法配置拒绝；`ctx.resolveRef` 支持按作用域注入词表；`AbortSignal`、`timeoutMs`、`onError` 与未注册 `morphismId` 行为符合预期；`PipelineSpec` 经 JSON 往返后结果一致。 |
| 有序编排与统一审阅界面 | `<PipelineEditor>` 支持调序、启停、增删、动态表单、未注册节点只读占位卡；`<RewriteReview>` 默认采用 `preselect: true` 项，支持单点切换、复合块分步回退、溯源与两级警示展示，默认原语与自定义注入原语双态均正常渲染。 |
| 构建与依赖隔离 | `npm run check` 全绿，零运行时依赖、零 `@deepseek-ai/` 引用、零 Node 环境类型泄漏。 |
