const augmentsForeignTypes = node => node.type === 'TSModuleDeclaration'
  && (node.declare || node.kind === 'global' || node.id.type === 'Literal');

export default {
  meta: { type: 'suggestion', schema: [], messages: { misplaced: 'Объявите тип в файле *.types.ts.' } },
  create(context) {
    function check(node) {
      // declare module и declare global расширяют чужие типы там, где это нужно.
      if (context.sourceCode.getAncestors(node).some(augmentsForeignTypes)) return;
      context.report({ node: node.id, messageId: 'misplaced' });
    }
    return { TSInterfaceDeclaration: check, TSTypeAliasDeclaration: check };
  },
};
