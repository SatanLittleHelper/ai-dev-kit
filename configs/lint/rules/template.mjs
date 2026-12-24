const FORM_BINDINGS = new Set(['formField', 'field', 'formControl', 'formControlName', 'formGroup', 'formGroupName']);
const DEFAULT_INDEX_NAMES = ['$index', 'index', 'i'];
// В track псевдонимы из let ещё не видны, поэтому индекс доступен только как $index.
const TRACK_INDEX = /(?<![\w$.])\$index(?![\w$])/;
const MAX_CLASS_BINDINGS = 3;

const location = (context, span) => context.sourceCode.parserServices.convertNodeSourceSpanToLoc(span);

// Псевдоним индекса объявляется в @for (let idx = $index) и в *ngFor (let idx = index).
const usesIndex = (source, name) => {
  const escaped = name.replace('$', '\\$');
  return new RegExp(`(\\[|\\.at\\()\\s*${escaped}\\s*[\\])]|^\\s*${escaped}\\s*$`).test(source);
};

export const templateIndex = {
  meta: { type: 'problem', schema: [], messages: { index: 'Привязывайте строки списка к id, а не к индексу.' } },
  create(context) {
    const names = new Set(DEFAULT_INDEX_NAMES);
    const bindings = new Map();
    const report = span => context.report({ loc: location(context, span), messageId: 'index' });
    const collect = variables => {
      for (const variable of variables ?? []) {
        if (['$index', 'index'].includes(variable.value)) names.add(variable.name);
      }
    };
    return {
      ForLoopBlock(node) {
        collect(node.contextVariables);
        if (TRACK_INDEX.test(node.trackBy?.source ?? '')) report(node.sourceSpan);
      },
      Template(node) { collect(node.variables); },
      BoundAttribute(node) {
        // *ngFor и *ngIf повторяют привязки элемента на обёртке: позиция в файле у них одна.
        if (FORM_BINDINGS.has(node.name)) bindings.set(node.sourceSpan.start.offset ?? node.sourceSpan.start, node);
      },
      'Program:exit'() {
        for (const node of bindings.values()) {
          const source = node.value?.source ?? '';
          if ([...names].some(name => usesIndex(source, name))) report(node.sourceSpan);
        }
      },
    };
  },
};

export const maxClassBindings = {
  meta: { type: 'suggestion', schema: [], messages: { many: 'Больше трёх [class.*] на элементе: вынесите классы в @utility или карту классов.' } },
  create(context) {
    return {
      '*[inputs]'(node) {
        // Обёртка структурной директивы повторяет привязки элемента.
        if (node.type.startsWith('Template') && node.name !== 'ng-template' && node.tagName !== 'ng-template') return;
        const bindings = node.inputs.filter(input => input.keySpan?.details?.startsWith('class.'));
        if (bindings.length > MAX_CLASS_BINDINGS) context.report({ loc: location(context, node.startSourceSpan ?? node.sourceSpan), messageId: 'many' });
      },
    };
  },
};
