export default {
  meta: { type: 'suggestion', schema: [], messages: { max: 'Четыре и более параметра передавайте одним объектом.' } },
  create(context) {
    function isDecoratedClassConstructor({ parent }) {
      return parent?.type === 'MethodDefinition' && parent.kind === 'constructor'
        && Boolean(parent.parent.parent.decorators?.length);
    }
    function check(node) {
      if (node.params.some(p => p.decorators?.length) || isDecoratedClassConstructor(node)) return;
      const params = node.params.filter(p => !(p.type === 'Identifier' && p.name === 'this'));
      if (params.length > 3) context.report({ node, messageId: 'max' });
    }
    return { FunctionDeclaration: check, FunctionExpression: check, ArrowFunctionExpression: check };
  },
};
