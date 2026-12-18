function imports(names) {
  return {
    ImportDeclaration(node) {
      if (node.source.value !== '@angular/core') return;
      for (const specifier of node.specifiers) {
        if (specifier.type === 'ImportSpecifier') names.set(specifier.local.name, specifier.imported.name);
      }
    },
  };
}

export const signalIo = {
  meta: { type: 'problem', schema: [], messages: { forbidden: 'Используйте сигнальные input() и output().' } },
  create(context) {
    const names = new Map();
    return {
      ...imports(names),
      Decorator(node) {
        const callee = node.expression.type === 'CallExpression' ? node.expression.callee : node.expression;
        if (callee.type === 'Identifier' && ['Input', 'Output'].includes(names.get(callee.name))) context.report({ node, messageId: 'forbidden' });
      },
    };
  },
};

export const externalFiles = {
  meta: { type: 'problem', schema: [], messages: { forbidden: 'Вынесите шаблон или стили компонента в отдельный файл.' } },
  create(context) {
    const names = new Map();
    return {
      ...imports(names),
      Decorator(node) {
        const call = node.expression;
        if (call.type !== 'CallExpression' || call.callee.type !== 'Identifier' || names.get(call.callee.name) !== 'Component') return;
        const options = call.arguments[0];
        if (options?.type !== 'ObjectExpression') return;
        for (const property of options.properties) {
          if (property.type === 'Property' && !property.computed && ['template', 'styles'].includes(property.key.name ?? property.key.value)) context.report({ node: property, messageId: 'forbidden' });
        }
      },
    };
  },
};
