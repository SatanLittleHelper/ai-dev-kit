export type Block = 'http' | 'auth'
export const OPTIONAL_BLOCKS: Block[] = ['http', 'auth']

type Packages = { dependencies: string[]; devDependencies: string[] }

const CORE: Packages = {
  dependencies: [
    '@nestjs/config', 'joi', 'class-validator', 'class-transformer',
    'nestjs-pino', 'pino', 'pino-http', 'pino-pretty',
  ],
  devDependencies: [
    'vitest', '@vitest/coverage-v8', 'unplugin-swc', 'vite-tsconfig-paths', 'eslint', 'prettier',
    'typescript-eslint', 'eslint-config-prettier', 'eslint-plugin-import', 'eslint-plugin-prettier',
    'husky', 'lint-staged',
  ],
}

const PRISMA: Packages = {
  dependencies: [
    'prisma', '@prisma/client', '@prisma/adapter-pg', 'pg', 'nestjs-cls',
    '@nestjs-cls/transactional', '@nestjs-cls/transactional-adapter-prisma',
  ],
  devDependencies: ['@types/pg'],
}

const TESTS: Packages = {
  dependencies: [],
  devDependencies: ['@nestjs/testing', 'supertest', '@types/supertest', 'testcontainers', '@testcontainers/postgresql'],
}

const OPTIONAL: Record<Block, Packages> = {
  http: { dependencies: ['@nestjs/axios', 'axios'], devDependencies: [] },
  auth: { dependencies: ['jose', 'cookie-parser'], devDependencies: ['@types/cookie-parser'] },
}

export const PRISMA_VERSION_SOURCE = '@prisma/client'
const PRISMA_FAMILY = new Set(['prisma', '@prisma/client', '@prisma/adapter-pg'])

// eslint-plugin-import не поддерживает ESLint 10.
const PINNED: Record<string, string> = { eslint: '^9' }

type Versions = { prisma: string; nx?: string }

export function selectPackages(blocks: Block[], declared: Set<string>, versions: Versions): Packages {
  const selected = [CORE, PRISMA, TESTS, ...blocks.map(block => OPTIONAL[block])]
  const nx: Packages = { dependencies: [], devDependencies: versions.nx ? ['@nx/eslint-plugin'] : [] }
  const spec = (name: string) => {
    if (PRISMA_FAMILY.has(name)) return `${name}@${versions.prisma}`
    if (name.startsWith('@nx/')) return `${name}@${versions.nx}`
    return `${name}@${PINNED[name] ?? 'latest'}`
  }
  const pick = (key: keyof Packages) =>
    [...selected, nx].flatMap(block => block[key]).filter(name => !declared.has(name)).map(spec)

  return { dependencies: pick('dependencies'), devDependencies: pick('devDependencies') }
}
