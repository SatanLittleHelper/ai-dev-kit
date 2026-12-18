export default {
  meta: { type: 'suggestion', schema: [], messages: { max: 'Три и более параметра передавайте одним объектом.' } },
  create(context) {
    function check(node) {
      if (node.parent?.type === 'MethodDefinition' && node.parent.kind === 'constructor') return;
      if (node.params.length >= 3) context.report({ node, messageId: 'max' });
    }
    return { FunctionDeclaration: check, FunctionExpression: check, ArrowFunctionExpression: check };
  },
};
