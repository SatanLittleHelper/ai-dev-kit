export default {
  meta: { type: 'suggestion', schema: [], messages: { max: 'Четыре и более параметра передавайте одним объектом.' } },
  create(context) {
    function check(node) {
      if (node.parent?.type === 'MethodDefinition' && node.parent.kind === 'constructor') return;
      const params = node.params.filter(p => !(p.type === 'Identifier' && p.name === 'this'));
      if (params.length > 3) context.report({ node, messageId: 'max' });
    }
    return { FunctionDeclaration: check, FunctionExpression: check, ArrowFunctionExpression: check };
  },
};
