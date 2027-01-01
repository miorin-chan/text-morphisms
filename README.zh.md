# @miorin/text-morphisms

[English](README.md) | 中文

零运行时依赖的一元线性函数式文本改写算子库：包含纯函数管线执行器、分块提升组合子、词级 `diffToPatches`、
支持复合块分步回退的 headless 审阅状态机、声明式动态 Schema、内置 `spaced-acronyms` 与 `chinese-numerals` 算子，
以及可插拔原语的同构 React 编排与审阅界面。

## 导出子路径

- `@miorin/text-morphisms` / `@miorin/text-morphisms/core`：全环境运行，零 Node / DOM / React / DSH 依赖。
- `@miorin/text-morphisms/glossary` 提供术语分层、最长匹配、建议算子和个人参考。
- `@miorin/text-morphisms/react` 提供同构受控的 `<PipelineEditor>`、`<SchemaConfigForm>`、
  `<RewriteReview>` 与 `<InlineTermReview>`。

## 核心用法

```ts
import { resolveDefaultAcronyms } from '@miorin/cs-ai-acronyms'
import {
  buildReviewState,
  createMorphismRegistry,
  createSpacedAcronymsDefinition,
  renderReviewedText,
  runPipeline,
} from '@miorin/text-morphisms'

const catalogue = resolveDefaultAcronyms({
  extraLayers: [{ source: 'workspace', entries: ['DSH'] }],
})

const registry = createMorphismRegistry([createSpacedAcronymsDefinition()])

const trace = await runPipeline(
  '用 A P I 调 D S H 并开启 I P V 6。',
  {
    version: 1,
    nodes: [
      { id: 'acronyms', morphismId: 'spaced-acronyms', enabled: true, config: {} },
    ],
  },
  registry,
  {
    resolveRef: (kind, id) => kind === 'acronyms' && id === 'active' ? catalogue : undefined,
  },
)

const review = buildReviewState(trace)
console.log(renderReviewedText(review)) // 用 API 调 DSH 并开启 IPv6。
```

对于跨步重叠产生的复合改写块，
可调用 `setReviewItemStep(review, edit.id, stepIndex)` 回退到任意中间步骤（例如保留前置确定性缩写合并，
仅撤销后置模型改写），全程零重调模型。

## 让入口决定每个步骤可用几次

注册时用 `maxInstances` 指定上限，缺省不限。停用的节点仍占名额。
`PipelineEditor` 只列出可用步骤，全部满额时隐藏添加控件。

```ts
import { createMorphismRegistry, createSpacedAcronymsDefinition, validateRegisteredPipeline } from '@miorin/text-morphisms'

const registry = createMorphismRegistry([{ ...createSpacedAcronymsDefinition(), maxInstances: 1 }])
const checked = validateRegisteredPipeline({
  version: 1,
  nodes: [{ id: 'first', morphismId: 'spaced-acronyms', enabled: true, config: {} }],
}, registry)
if (checked.ok) console.log(checked.value.nodes[0].config) // { catalogueRef: 'active', preselect: true }
```

保存前检查校验结果，错误会指出未注册的步骤、超限节点或无效参数。
`runPipeline` 在执行第一步之前中止超限计划，缺失步骤仍按 `onError` 处理。

## 在多个步骤间复用术语规则

每个作用域编译一次索引。草稿可用一次扫描同时显示两种建议，等待用户确认。
缩写步骤默认读取 `active` 目录。覆盖写法和停用项均在目录中配置。

```ts
import { spacedAcronymsMorphism } from '@miorin/text-morphisms/core'
import { compileTerms, glossarySuggestionsMorphism, mergeTerms } from '@miorin/text-morphisms/glossary'

const index = compileTerms(mergeTerms([], [], [{ from: 'A P I 设置', to: '接口设置' }]))
const text = '打开 A P I 设置，查看 A P I。'
const scan = index.scan(text)
const view = {
  entries: [{ term: 'API', source: 'public' }],
  protectedRanges: (input: string) => (input === text ? scan : index.scan(input)).ranges,
}
const terms = glossarySuggestionsMorphism(text, {}, { resolveRef: () => scan })
const merged = spacedAcronymsMorphism(text, {}, { resolveRef: () => view })
console.log(terms.patches[0].to, merged.patches[0].to) // 接口设置 API
```

`scan.ranges` 也包含停用项、循环成员和已正确书写的短语，缩写步骤会跳过与它们相交的改动。
上游改变正文后，按当前步骤的新输入重新扫描。

同一入口的 `exampleReferences(global, workspace, excluded)` 提供例句视图。
读取 `pinned` 获取固定句，调用 `search(text)` 按当前输入检索相关例句。

## 内置中文数字转写算子

`createChineseNumeralsDefinition()` 在本地精确转换复合整数、连读单汉字数字（如 `四零六零 → 4060`）、小数/版本号、
百分/千分数和常见画幅比例（如 `四比三 → 4:3`、`16比九 → 16:9`），同时保留自然单字、成语、概数、口语省略与钟点时刻。
导出的 `normalizeChineseNumeral(raw)` 可供下游变更校验器复用严格数值等价判定。

## 在外部区间上提升单个算子

当单个有界上下文算子需要按调用方给出的区间列表逐块执行时，
用 `chunkMorphism(morphism, selectSpans)` 将其包装为普通一元算子，结果补丁会自动抬升回全文坐标并保持管线纯函数闭合。

```ts
import { chunkMorphism } from '@miorin/text-morphisms'

const perChunk = chunkMorphism(
  text => ({ patches: [{ start: 0, end: 0, to: '> ' }] }),
  text => [{ start: 0, end: text.length }],
)
```

## React 组件

```tsx
import { MorphismsPrimitivesProvider, PipelineEditor, RewriteReview } from '@miorin/text-morphisms/react'
```

默认自带零依赖基础控件；传入 `MorphismsPrimitivesProvider` 即可无缝替换为宿主原生控件与主题样式。

对照一组术语建议时，从同一入口导入 `InlineTermReview` 和 `INLINE_TERM_REVIEW_CSS`，样式只需加载一次。
传入原文 `text` 和按起点排序的 `items`。每项提供不重叠的 UTF-16 区间 `[start, end)` 与新写法 `to`。
用 `previousLabel` 和 `nextLabel` 提供本地化的导航名称。
按每项的 `preselect` 初始化选择，用 `isSelected(item)` 和 `onToggle(item, selected)` 逐处记录决定。
宿主可用 `children` 函数渲染当前词的操作，并决定何时写回。
键盘打开时可设置 `autoFocus`。

完整算子代数、术语匹配和审阅语义见 [DESIGN.md](DESIGN.md)。
