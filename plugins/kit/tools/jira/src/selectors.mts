import type { Locator, Page } from 'playwright-core'
import { ISSUE_KEY } from './issue-key.mts'

// Селекторы диалога Create.
// Поиск не зависит от языка интерфейса: у Jira Server берутся id и атрибуты разметки, а английские подписи нужны для Cloud-подобной разметки (её имитирует тестовая Jira). Локаторы объединены через or().
const FIELD_IDS: Record<string, string> = {
  Project: '#project-field',
  'Issue Type': '#issuetype-field',
  Parent: '#parent-field, #parentIssue-field',
  Summary: '#summary',
  Description: '#description',
  Assignee: '#assignee-field',
}

const transitionAction = 'a.issueaction-workflow-transition, button.issueaction-workflow-transition'

export const transitionSel = {
  issueKey: (page: Page, key: string): Locator => page.locator('#key-val').or(sel.issueHeading(page, key)),
  classicStatus: (page: Page): Locator => page.locator('#status-val'),
  statusMenuTrigger: (page: Page): Locator => page.locator('#opsbar-transitions_more'),
  classicActions: (page: Page): Locator => page.locator('#opsbar-opsbar-transitions').locator(transitionAction),
  menu: (page: Page, id: string): Locator => page.locator(`[id=${JSON.stringify(id)}]`),
  menuActions: (menu: Locator): Locator => menu.getByRole('menuitem').or(menu.locator(transitionAction)),
  menuActionLabel: '.transition-label > .workflow-cell:first-child > span',
  menuActionStatus: '.transition-label .jira-issue-status-lozenge',
  error: (page: Page): Locator => page.locator('.aui-message-error, [role="alert"][data-type="error"]').first(),
  assigneeValue: (page: Page): Locator => page.locator('#assignee-val'),
  typeValue: (page: Page): Locator => page.locator('#type-val'),
  reporterUser: (page: Page): Locator => page.locator('#reporter-val [rel]'),
  createdTime: (page: Page): Locator => page.locator('#created-val time[datetime]'),
  assignLink: (page: Page): Locator => page.locator('#assign-issue'),
  assignDialog: (page: Page): Locator => page.locator('#assign-dialog'),
  assignField: (page: Page): Locator => page.locator('#assign-dialog #assignee-field'),
  assignSubmit: (page: Page): Locator => page.locator('#assign-dialog #assign-issue-form-submit'),
}
const TAB_SELECTORS: Record<string, string> = { Text: '[data-mode="source"] button' }

export const sel = {
  openCreate: (page: Page): Locator => page.getByRole('button', { name: 'Create', exact: true }).or(page.locator('#create_link')),
  dialog: (page: Page): Locator => page.getByRole('dialog', { name: 'Create Issue' }).or(page.locator('#create-issue-dialog')),
  field: (dialog: Locator, label: string): Locator => {
    const byLabel = dialog.getByLabel(label, { exact: true })
    return FIELD_IDS[label] ? byLabel.or(dialog.locator(FIELD_IDS[label])) : byLabel
  },
  tab: (dialog: Locator, name: string): Locator => {
    const byRole = dialog.getByRole('tab', { name, exact: true })
    return TAB_SELECTORS[name] ? byRole.or(dialog.locator(TAB_SELECTORS[name])) : byRole
  },
  assignToMe: (dialog: Locator): Locator => dialog.getByRole('button', { name: 'Assign to me', exact: true }).or(dialog.locator('#assign-to-me-trigger')),
  submitButton: (dialog: Locator): Locator => dialog.getByRole('button', { name: 'Create', exact: true }).or(dialog.locator('#create-issue-submit')),
  listboxReady: (page: Page): Locator => page.locator('[role="listbox"][aria-busy="false"]').or(page.locator('a.aui-list-item-link[role="option"]')).first(),
  options: (page: Page): Locator => page.getByRole('option').and(page.locator(':not(option)')),
  createdLink: (page: Page): Locator => page.getByRole('status').getByRole('link', { name: ISSUE_KEY }).or(page.locator('a.issue-created-key')).first(),
  errorAlert: (page: Page): Locator => page.locator('.aui-message-error, [role="alert"][data-type="error"]').or(page.getByRole('alert')),
  formError: (dialog: Locator): Locator => dialog.locator('.error, .error-message, [data-error]').filter({ visible: true }),
  issueHeading: (page: Page, key: string): Locator => page.getByRole('heading', { name: key, exact: true }),
}

export const editSel = {
  title: (page: Page): Locator => page.locator('#summary-val'),
  link: (page: Page): Locator => page.locator('#edit-issue'),
  dialog: (page: Page): Locator => page.locator('#edit-issue-dialog'),
  summaryField: (page: Page): Locator => page.locator('#edit-issue-dialog #summary'),
  descriptionField: (page: Page): Locator => page.locator('#edit-issue-dialog #description'),
  // Вкладка Text есть у каждого wiki-поля диалога (описание, комментарий), нужна только вкладка описания.
  textTab: (page: Page): Locator => page.locator('#edit-issue-dialog .field-group:has(#description) [data-mode="source"] button'),
  submit: (page: Page): Locator => page.locator('#edit-issue-dialog #edit-issue-submit'),
  cancel: (page: Page): Locator => page.locator('#edit-issue-dialog .cancel'),
}

export const commentSel = {
  link: (page: Page): Locator => page.locator('#comment-issue').or(page.locator('#footer-comment-button')).first(),
  field: (page: Page): Locator => page.locator('#addcomment textarea#comment'),
  textTab: (page: Page): Locator => page.locator('#addcomment [data-mode="source"] button'),
  submit: (page: Page): Locator => page.locator('#addcomment #issue-comment-add-submit'),
  comments: (page: Page): Locator => page.locator('.activity-comment'),
}

// Селекторы страницы родительской карточки: действие создания подзадачи и поля её формы.
export const subtaskSel = {
  createAction: (page: Page): Locator => page.locator('#create-subtask-action, #create-subtask, a[href*="CreateSubTaskIssue"]'),
  dialog: (page: Page): Locator => page.locator('#subtask-dialog, #create-subtask-dialog, #create-subtask-issue-dialog, #create-subtask, #create-issue-dialog').filter({ has: page.locator('#summary, #subtask-summary') }).first(),
  type: (dialog: Locator): Locator => dialog.locator('#subtask-type, #issuetype-field, select#issuetype').filter({ visible: true }).first(),
  summary: (dialog: Locator): Locator => dialog.locator('#subtask-summary, #summary'),
  description: (dialog: Locator): Locator => dialog.locator('#subtask-description, #description'),
  submit: (dialog: Locator): Locator => dialog.locator('#subtask-submit, #create-subtask-submit, #create-issue-submit, input[type=submit], button[type=submit]').first(),
  createdLink: (page: Page): Locator => page.getByRole('status').getByRole('link', { name: ISSUE_KEY }).or(page.locator('a.issue-created-key')).first(),
}

// Селекторы фактической связи дочерней карточки с родителем.
export const issueSel = {
  parentValue: (page: Page): Locator => page.locator('#parent-val, #parent_issue_summary, #parent-issuekey, #parentIssueKey, .parentIssue a.issue-link').first(),
}
