const cannotBeExtended = ({ type }) => type === 'TSUnionType' || type.endsWith('Keyword');

export default {
  meta: { type: 'suggestion', schema: [], messages: { intersection: 'Пересечение с объектным типом объявляйте как interface с extends.' } },
  create(context) {
    return {
      TSTypeAliasDeclaration({ id, typeParameters, typeAnnotation }) {
        if (typeParameters || typeAnnotation.type !== 'TSIntersectionType') return;
        const { types } = typeAnnotation;
        if (types.some(cannotBeExtended) || !types.some(type => type.type === 'TSTypeLiteral')) return;
        context.report({ node: id, messageId: 'intersection' });
      },
    };
  },
};
