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
  readonly validationExpectedBoolean: string
  readonly validationExpectedNumber: string
  readonly validationExpectedInteger: string
  readonly validationExpectedString: string
  readonly validationInvalidEnum: string
  readonly validationTooSmall: string
  readonly validationTooLarge: string
  readonly validationTooShort: string
  readonly validationTooLong: string
  readonly validationTooManyItems: string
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
  validationExpectedBoolean: 'Must be true or false.',
  validationExpectedNumber: 'Must be a finite number.',
  validationExpectedInteger: 'Must be an integer.',
  validationExpectedString: 'Must be text.',
  validationInvalidEnum: 'Unsupported option.',
  validationTooSmall: 'Must be at least {min}.',
  validationTooLarge: 'Must be at most {max}.',
  validationTooShort: 'Must be at least {minLength} characters.',
  validationTooLong: 'Must be at most {maxLength} characters.',
  validationTooManyItems: 'At most {maxItems} items allowed.',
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
  validationExpectedBoolean: '必须为布尔开关值。',
  validationExpectedNumber: '必须为有效数字。',
  validationExpectedInteger: '必须为整数。',
  validationExpectedString: '必须为文本。',
  validationInvalidEnum: '不支持的选项。',
  validationTooSmall: '不能小于 {min}。',
  validationTooLarge: '不能大于 {max}。',
  validationTooShort: '长度不能少于 {minLength} 个字符。',
  validationTooLong: '长度不能超过 {maxLength} 个字符。',
  validationTooManyItems: '最多允许 {maxItems} 项。',
  validationGeneric: '配置值无效（{code}）。',
}

export function resolveMessages(
  locale: MorphismsLocale = 'en',
  overrides?: Partial<MorphismsMessages>,
): MorphismsMessages {
  const base = locale === 'zh' ? MESSAGES_ZH : MESSAGES_EN
  return overrides ? { ...base, ...overrides } : base
}

export function formatMessage(
  template: string,
  vars?: Readonly<Record<string, string | number | boolean>>,
): string {
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in vars ? String(vars[key]) : match,
  )
}

export function roleLabel(role: MorphismRole, messages: MorphismsMessages): string {
  return role === 'rewrite' ? messages.roleRewrite : messages.roleValidate
}

export function executionLabel(execution: MorphismExecution, messages: MorphismsMessages): string {
  switch (execution) {
    case 'local-deterministic': return messages.execLocal
    case 'model': return messages.execModel
    case 'async': return messages.execAsync
  }
}

export function formatValidationIssue(issue: ValidationIssue, messages: MorphismsMessages): string {
  switch (issue.code) {
    case 'required': return messages.validationRequired
    case 'expected-boolean': return messages.validationExpectedBoolean
    case 'expected-number':
    case 'expected-finite-number': return messages.validationExpectedNumber
    case 'expected-integer': return messages.validationExpectedInteger
    case 'expected-string': return messages.validationExpectedString
    case 'invalid-enum-value': return messages.validationInvalidEnum
    case 'number-too-small': return formatMessage(messages.validationTooSmall, issue.params)
    case 'number-too-large': return formatMessage(messages.validationTooLarge, issue.params)
    case 'string-too-short': return formatMessage(messages.validationTooShort, issue.params)
    case 'string-too-long': return formatMessage(messages.validationTooLong, issue.params)
    case 'too-many-items': return formatMessage(messages.validationTooManyItems, issue.params)
    case 'item-too-long': return formatMessage(messages.validationTooLong, issue.params)
    default: return formatMessage(messages.validationGeneric, { code: issue.code, ...issue.params })
  }
}
