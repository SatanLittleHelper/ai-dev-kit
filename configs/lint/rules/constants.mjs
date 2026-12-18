export default {
  meta: { type: 'problem', schema: [], messages: { forbidden: 'Файл констант не должен содержать эту конструкцию.' } },
  create(context) {
    const report = node => context.report({ node, messageId: 'forbidden' });
    return {
      Program(node) {
        for (const statement of node.body) {
          const item = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
          if (item?.type === 'ImportDeclaration' || (item?.type === 'VariableDeclaration' && item.kind === 'const')) continue;
          report(statement);
        }
      },
      'CallExpression, NewExpression, FunctionExpression, ArrowFunctionExpression, ClassExpression, TaggedTemplateExpression, AssignmentExpression, UpdateExpression, AwaitExpression, SpreadElement': report,
      Property(node) { if (node.method || node.kind !== 'init') report(node); },
    };
  },
};
