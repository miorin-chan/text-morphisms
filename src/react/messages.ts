import type { MorphismExecution, MorphismRole, ValidationIssue } from '../core/types.js'

export type MorphismsLocale = 'en' | 'zh'

export interface MorphismsMessages {
  readonly addMorphism: string
  readonly selectMorphismPlaceholder: string
  readonly emptyPipeline: string
  readonly moveUp: string
  readonly moveDown: string
  readonly remove: string
  readonly configure: string
  readonly hideConfig: string
  readonly enabled: string
  readonly missingMorphismTitle: string
  readonly missingMorphismHint: string
  readonly addListItem: string
  readonly removeListItem: string
  readonly listItemPlaceholder: string
  readonly selectPlaceholder: string
  readonly roleRewrite: string
  readonly roleValidate: string
  readonly roleSegment: string
  readonly execLocal: string
  readonly execModel: string
  readonly execAsync: string
  readonly reviewTitle: string
  readonly acceptAll: string
  readonly restoreOriginal: string
  readonly revertToOriginal: string
  readonly reapplyEdit: string
  readonly stepOriginal: string
  readonly stepLabel: string
  readonly suggestionSection: string
  readonly suggestionEnable: string
  readonly suggestionDisable: string
  readonly suggestionSuperseded: string
  readonly annotationSection: string
  readonly noChanges: string
  readonly validationRequired: string
  readonly validationInvalidType: string
  readonly validationInvalidEnum: string
  readonly validationOutOfRange: string
  readonly validationTooShort: string
  readonly validationTooLong: string
  readonly validationGeneric: string
}

export const MESSAGES_EN: MorphismsMessages = {
  addMorphism: 'Add pass',
  selectMorphismPlaceholder: 'Select a morphism to add...',
  emptyPipeline: 'No passes configured yet.',
  moveUp: 'Move up',
  moveDown: 'Move down',
  remove: 'Remove',
  configure: 'Configure',
  hideConfig: 'Hide',
  enabled: 'Enabled',
  missingMorphismTitle: 'Unregistered pass',
  missingMorphismHint: 'Preserved as read-only placeholder; original config is kept intact.',
  addListItem: 'Add',
  removeListItem: 'Remove item',
  listItemPlaceholder: 'Enter item...',
  selectPlaceholder: 'Select...',
  roleRewrite: 'Rewrite',
  roleValidate: 'Validate',
  roleSegment: 'Segment',
  execLocal: 'Local deterministic',
  execModel: 'Model',
  execAsync: 'Async',
  reviewTitle: 'Rewrite review',
  acceptAll: 'Accept all',
  restoreOriginal: 'Restore original',
  revertToOriginal: 'Revert',
  reapplyEdit: 'Reapply',
  stepOriginal: 'Original',
  stepLabel: 'Step {step}',
  suggestionSection: 'Optional suggestions',
  suggestionEnable: 'Apply',
  suggestionDisable: 'Skip',
  suggestionSuperseded: 'Superseded by {node}',
  annotationSection: 'Notes',
  noChanges: 'No changes to review.',
  validationRequired: 'This field is required.',
  validationInvalidType: 'Expected {expected}.',
  validationInvalidEnum: 'Unsupported option.',
  validationOutOfRange: 'Value is out of range.',
  validationTooShort: 'Must be at least {min}.',
  validationTooLong: 'Must be at most {max}.',
  validationGeneric: 'Invalid value ({code}).',
}

export const MESSAGES_ZH: MorphismsMessages = {
  addMorphism: '添加算子',
  selectMorphismPlaceholder: '选择要添加的改写算子…',
  emptyPipeline: '尚未配置任何改写算子。',
  moveUp: '上移',
  moveDown: '下移',
  remove: '移除',
  configure: '配置',
  hideConfig: '收起',
  enabled: '启用',
  missingMorphismTitle: '未注册算子',
  missingMorphismHint: '已作为只读占位卡片保留，原始配置不会被删除。',
  addListItem: '添加',
  removeListItem: '删除项',
  listItemPlaceholder: '输入条目…',
  selectPlaceholder: '请选择…',
  roleRewrite: '改写',
  roleValidate: '校验',
  roleSegment: '分块',
  execLocal: '本地确定性',
  execModel: '模型调用',
  execAsync: '异步',
  reviewTitle: '改写审阅',
  acceptAll: '全部采用',
  restoreOriginal: '恢复原文',
  revertToOriginal: '退回原文',
  reapplyEdit: '重新采用',
  stepOriginal: '原文',
  stepLabel: '步 {step}',
  suggestionSection: '可选建议',
  suggestionEnable: '采用',
  suggestionDisable: '取消',
  suggestionSuperseded: '已被 {node} 覆盖',
  annotationSection: '风险标注',
  noChanges: '暂无可审阅的改写。',
  validationRequired: '此项为必填。',
  validationInvalidType: '需要类型为 {expected}。',
  validationInvalidEnum: '不支持的选项。',
  validationOutOfRange: '数值超出允许范围。',
  validationTooShort: '不能少于 {min}。',
  validationTooLong: '不能超过 {max}。',
  validationGeneric: '配置值无效（{code}）。',
}

export const resolveMessages = (
  locale: MorphismsLocale = 'en',
  overrides?: Partial<MorphismsMessages>,
): MorphismsMessages => {
  const base = locale === 'zh' ? MESSAGES_ZH : MESSAGES_EN
  return overrides ? { ...base, ...overrides } : base
}

export const formatMessage = (
  template: string,
  vars?: Readonly<Record<string, string | number | boolean>>,
): string =>
  vars ? template.replace(/\{(\w+)\}/g, (m, k: string) => k in vars ? String(vars[k]) : m) : template

export const roleLabel = (role: MorphismRole, messages: MorphismsMessages): string =>
  role === 'rewrite' ? messages.roleRewrite
  : role === 'segment' ? messages.roleSegment
  : messages.roleValidate

export const executionLabel = (execution: MorphismExecution, messages: MorphismsMessages): string =>
  execution === 'local-deterministic' ? messages.execLocal
  : execution === 'model' ? messages.execModel
  : messages.execAsync

export function formatValidationIssue(issue: ValidationIssue, messages: MorphismsMessages): string {
  switch (issue.code) {
    case 'required': return messages.validationRequired
    case 'invalid-type': return formatMessage(messages.validationInvalidType, issue.params)
    case 'invalid-enum': return messages.validationInvalidEnum
    case 'out-of-range': return messages.validationOutOfRange
    case 'too-short': return formatMessage(messages.validationTooShort, issue.params)
    case 'too-long': return formatMessage(messages.validationTooLong, issue.params)
    default: return formatMessage(messages.validationGeneric, { code: issue.code, ...issue.params })
  }
}
