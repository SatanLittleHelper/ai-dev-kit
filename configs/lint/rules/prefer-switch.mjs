const CONSTANT_NAME = /^[A-Z][A-Z0-9_]+$/;
const TYPE_NAME = /^[A-Z]/;
const EXITS = new Set(['ReturnStatement', 'ThrowStatement', 'ContinueStatement', 'BreakStatement']);

function isConstant(node) {
  if (node.type === 'Literal') return ['string', 'number'].includes(typeof node.value);
  if (node.type === 'UnaryExpression') return node.operator === '-' && isConstant(node.argument);
  if (node.type === 'Identifier') return CONSTANT_NAME.test(node.name);
  return node.type === 'MemberExpression' && !node.computed && node.object.type === 'Identifier' && TYPE_NAME.test(node.object.name);
}

function isReference(node) {
  if (node.type === 'ChainExpression') return isReference(node.expression);
  if (node.type === 'MemberExpression') return !node.computed && isReference(node.object);
  return node.type === 'Identifier' || node.type === 'ThisExpression';
}

function exits(node) {
  return node.type === 'BlockStatement' ? node.body.length > 0 && exits(node.body.at(-1)) : EXITS.has(node.type);
}

export default {
  meta: { type: 'suggestion', schema: [], messages: { switch: 'Ветвление по значениям «{{name}}» запишите через switch.' } },
  create(context) {
    const text = node => context.sourceCode.getText(node);

    function subject(test) {
      if (test.type === 'LogicalExpression') {
        const left = test.operator === '||' && subject(test.left);
        return left && left === subject(test.right) ? left : undefined;
      }
      if (test.type !== 'BinaryExpression' || test.operator !== '===') return undefined;
      const [value, other] = isConstant(test.right) ? [test.right, test.left] : [test.left, test.right];
      return isConstant(value) && isReference(other) && !isConstant(other) ? text(other) : undefined;
    }

    function chainSubjects(node) {
      const subjects = [];
      for (let branch = node; branch?.type === 'IfStatement'; branch = branch.alternate) subjects.push(subject(branch.test));
      return subjects;
    }

    function report(node, name) {
      context.report({ node, messageId: 'switch', data: { name } });
    }

    function checkSequence(statements) {
      let run = [];
      const flush = () => {
        if (run.length > 1) report(run[0].node, run[0].name);
        run = [];
      };
      for (const node of statements) {
        const name = node.type === 'IfStatement' && !node.alternate && exits(node.consequent) ? subject(node.test) : undefined;
        if (!name || (run.length && run[0].name !== name)) flush();
        if (name) run.push({ node, name });
      }
      flush();
    }

    return {
      IfStatement(node) {
        if (node.parent.type === 'IfStatement' && node.parent.alternate === node) return;
        const [first, ...rest] = chainSubjects(node);
        if (first && rest.length && rest.every(name => name === first)) report(node, first);
      },
      'BlockStatement, Program, StaticBlock': node => checkSequence(node.body),
      SwitchCase: node => checkSequence(node.consequent),
    };
  },
};
