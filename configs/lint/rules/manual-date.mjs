const DATE_PARTS = new Set(['getDate', 'getMonth', 'getFullYear', 'getHours', 'getMinutes', 'getSeconds', 'getUTCDate', 'getUTCDay', 'getUTCMonth', 'getUTCFullYear', 'getUTCHours', 'getUTCMinutes', 'getUTCSeconds', 'getUTCMilliseconds']);
const STRING_CUTS = new Set(['slice', 'split', 'substring']);

const methodName = node => node.type === 'CallExpression' && node.callee.type === 'MemberExpression' ? node.callee.property.name : undefined;

export default {
  meta: { type: 'suggestion', schema: [], messages: { manual: 'Разбирайте и форматируйте даты общим хелпером или pipe, а не вручную.' } },
  create(context) {
    return {
      CallExpression(node) {
        const name = methodName(node);
        if (!name) return;
        const [first] = node.arguments;
        const manual = (DATE_PARTS.has(name) && !node.arguments.length)
          || (STRING_CUTS.has(name) && methodName(node.callee.object) === 'toISOString')
          || (name === 'split' && (first?.value === 'T' || first?.quasis?.[0]?.value.raw === 'T' && !first.expressions.length))
          || (name === 'padStart' && first?.value === 2);
        if (manual) context.report({ node, messageId: 'manual' });
      },
    };
  },
};
