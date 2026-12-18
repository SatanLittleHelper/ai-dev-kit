export function withIgnores(blocks, ignores = []) {
  if (!ignores.length) return blocks;
  return blocks.map(block => ({ ...block, ignores: [...(block.ignores ?? []), ...ignores] }));
}
