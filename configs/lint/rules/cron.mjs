export default {
  meta: { type: 'problem', schema: [], messages: { raw: 'Используйте CronExpression вместо строки расписания.' } },
  create(context) {
    const names = new Set();
    return {
      ImportDeclaration(node) {
        if (node.source.value !== '@nestjs/schedule') return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier' && specifier.imported.name === 'Cron') names.add(specifier.local.name);
        }
      },
      Decorator(node) {
        const call = node.expression;
        if (call.type !== 'CallExpression' || call.callee.type !== 'Identifier' || !names.has(call.callee.name)) return;
        const argument = call.arguments[0];
        if (argument?.type === 'TemplateLiteral' || (argument?.type === 'Literal' && typeof argument.value === 'string')) {
          context.report({ node: argument, messageId: 'raw' });
        }
      },
    };
  },
};
