# @miorin/text-morphisms

[English](README.md) | 中文

零运行时依赖的一元线性函数式文本改写算子库：包含纯函数管线执行器、词级 `diffToPatches`、
支持复合块分步回退的 headless 审阅状态机、声明式动态 Schema、内置 `spaced-acronyms` 单字母缩写合并算子，
以及可插拔原语的同构 React 编排与审阅界面。

## 导出子路径

- `@miorin/text-morphisms` / `@miorin/text-morphisms/core`：全环境运行，零 Node / DOM / React / DSH 依赖。
- `@miorin/text-morphisms/react`：同构受控 `<PipelineEditor>`、`<SchemaConfigForm>` 与 `<RewriteReview>`，
  支持通过 `MorphismsPrimitivesProvider` 注入宿主原生控件。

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

const registry = createMorphismRegistry([createSpacedAcronymsDefinition('default')])

const trace = await runPipeline(
  '用 A P I 调 D S H 并开启 I P V 6。',
  {
    version: 1,
    nodes: [
      { id: 'acronyms', morphismId: 'spaced-acronyms', enabled: true, config: { catalogueRef: 'default' } },
    ],
  },
  registry,
  {
    resolveRef: (kind, id) => kind === 'acronyms' && id === 'default' ? catalogue : undefined,
  },
)

const review = buildReviewState(trace)
console.log(renderReviewedText(review)) // 用 API 调 DSH 并开启 IPv6。
```

对于跨步重叠产生的复合改写块，
可调用 `setReviewItemStep(review, edit.id, stepIndex)` 回退到任意中间步骤（例如保留前置确定性缩写合并，
仅撤销后置模型改写），全程零重调模型。

## React 组件

```tsx
import { MorphismsPrimitivesProvider, PipelineEditor, RewriteReview } from '@miorin/text-morphisms/react'
```

默认自带零依赖基础控件；传入 `MorphismsPrimitivesProvider` 即可无缝替换为宿主原生控件与主题样式。

完整算子代数、不变量与远期接入规划见 [DESIGN.md](DESIGN.md)。
