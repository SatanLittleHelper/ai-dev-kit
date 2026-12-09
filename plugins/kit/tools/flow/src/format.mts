import type { AgentPackageResponse, FlowOutput, FlowResponse, PackageResponse, Stage } from './types.mts'

const EXIT_CODES = { guard: 0, ok: 0, pending: 0, approved: 0, blocked: 1, dismissed: 1, 'needs-input': 2, annotated: 2, 'review-feedback': 2, 'review-handoff': 2 } as const

const MARKS = { pending: '[ ]', done: '[x]', skipped: '[-]' } as const

export const exitCode = (response: FlowResponse): number => response.result === 'guard' && response.decision === 'deny' ? 3 : EXIT_CODES[response.result]

export const renderJson = (response: FlowResponse): string => JSON.stringify(response)

function stageLine(stage: Stage): string {
  const note = stage.status === 'skipped' ? ` — пропущена: ${stage.reason}` : ''
  return `${MARKS[stage.status]} ${stage.name}${note}`
}

export function renderText(response: FlowOutput): string {
  return [renderResponse(response), ...(response.warnings ?? []).map(line => `Предупреждение: ${line}`)].join('\n')
}

function renderResponse(response: FlowResponse): string {
  if (response.result === 'blocked') return `Отказ: ${response.reason}`
  if (response.result === 'guard') return response.message ?? ''
  if (response.result === 'needs-input') return [response.question, ...response.options.map((option, index) => `${index + 1}. ${option}`)].join('\n')

  if (response.result === 'pending' && response.backgroundReview) return response.instruction ?? 'Автоматическое ревью выполняется.'
  if (response.result === 'pending') return `${response.stage === 'review' ? 'Ревью кода ждёт решения в Plannotator.' : `Документ стадии ${response.stage} ждёт решения в Plannotator: ${response.draft}.`}${response.instruction ? `\n${response.instruction}` : ''}`
  if (response.result === 'approved') {
    const basis = response.plannotatorSkipped
      ? response.docReviewSkipped
        ? ' Plannotator и автоматическое ревью пропущены по настройке; основание закрытия — проверка формата.'
        : ' Plannotator пропущен по настройке; основание закрытия — вердикт NO_MAJOR_ISSUES.'
      : response.docReviewSkipped
        ? ' Автоматическое ревью пропущено по настройке.'
        : ''
    return `Согласовано: ${response.target}.${basis}${response.feedback ? `\n${response.feedback}` : ''}${response.instruction ? `\n${response.instruction}` : ''}`
  }
  if (response.result === 'annotated') return `Замечания${response.annotationCount === undefined ? '' : ` (${response.annotationCount})`}: ${response.feedback}${response.instruction ? `\n${response.instruction}` : ''}`
  if (response.result === 'dismissed') return `Согласование отклонено.${response.instruction ? `\n${response.instruction}` : ''}`
  if (response.result === 'review-feedback') return `Ревью, итерация ${response.iter} из ${response.max}: ${response.verdict}, отчёт ${response.reportPath}. ${response.instruction}`
  if (response.result === 'review-handoff') return `Ревью субагентом, итерация ${response.iter}: промпт ${response.promptPath}, отчёт ${response.reportPath}. ${response.instruction}`

  if ('usage' in response) return JSON.stringify({ stages: response.usage, main: response.main, ...(response.byStage ? { byStage: response.byStage } : {}) }, null, 2)
  if ('hours' in response) {
    const { hours, days, intervals, task } = response
    return `Время: ${hours} ч (${days} д), приближённо. Интервалов учтено ${intervals.counted}, пропущено ${intervals.skipped}. Готовность к закрытию: ${task.closeReady ? 'да' : 'нет'}.`
  }
  if ('forgotten' in response) {
    const ids = response.forgotten
    return `Задач: ${ids.length}${ids.length ? ` (${ids.join(', ')})` : ''}.`
  }
  if ('agentPackage' in response) return renderAgentPackage(response)
  if ('package' in response) return renderPackage(response)
  if ('valid' in response) return `Документ стадии ${response.stage} прошёл проверку.${response.taskCount === undefined ? '' : ` Задач в плане: ${response.taskCount}.`}`

  const lines = [`Задача ${response.task}`, ...response.stages.map(stageLine)]
  if (response.reset) lines.push(`Сброшены стадии ${response.reset.stages.join(', ')}: файл ${response.reset.file} ${response.reset.reason === 'deleted' ? 'удалён' : 'изменён'}.`)
  if (response.drift) lines.push(`Расходятся с согласованным: ${response.drift.map(entry => `${entry.stage} (${entry.file})`).join(', ')}. После approved текущего документа выполните flow sync.`)
  if (response.instruction) lines.push(response.instruction)
  lines.push(response.completed ? 'Задача завершена.' : `Текущая стадия: ${response.current}`)

  return lines.join('\n')
}

function renderPackage(response: PackageResponse): string {
  const pack = response.package
  const lines = [
    `Задача ${response.task}`,
    `Стадия: ${pack.stage}`,
    `Черновик: ${pack.draftPath}`,
    `Цель: ${pack.targetPath}`,
    `Папка правил: ${pack.rulesDir}`,
    ...(pack.stacks.length ? [`Стеки: ${pack.stacks.join(', ')}`] : []),
    '',
    ...pack.instructions.map(line => `- ${line}`),
  ]
  for (const rule of pack.rules) lines.push('', `--- ${rule.name} ---`, rule.text)

  return lines.join('\n')
}

function renderAgentPackage(response: AgentPackageResponse): string {
  const pack = response.agentPackage
  return [
    `Задача ${response.task}`,
    `Стадия: ${pack.stage}`,
    ...(pack.method ? [`Метод: ${pack.method}`] : []),
    ...(pack.evidencePath ? [`Файл доказательства: ${pack.evidencePath}`] : []),
    '',
    ...pack.instructions.map(line => `- ${line}`),
  ].join('\n')
}
