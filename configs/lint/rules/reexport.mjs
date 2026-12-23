export default {
  meta: { type: 'problem', schema: [], messages: { reexport: 'Импортируйте из исходного модуля; реэкспорт допустим только в index.ts и public-api.ts.' } },
  create(context) {
    const imported = new Set();
    const report = node => context.report({ node, messageId: 'reexport' });
    return {
      Program(node) {
        for (const statement of node.body) {
          if (statement.type !== 'ImportDeclaration') continue;
          for (const specifier of statement.specifiers) imported.add(specifier.local.name);
        }
      },
      ExportAllDeclaration: report,
      ExportNamedDeclaration(node) {
        if (node.source || node.specifiers.some(specifier => imported.has(specifier.local.name))) report(node);
      },
      ExportDefaultDeclaration(node) {
        if (node.declaration.type === 'Identifier' && imported.has(node.declaration.name)) report(node);
      },
    };
  },
};
