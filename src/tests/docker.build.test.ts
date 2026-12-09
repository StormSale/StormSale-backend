import assert from 'assert';
import fs from 'fs';
import path from 'path';

const repoRoot = path.resolve(__dirname, '../..');
const dockerfilePath = path.join(repoRoot, 'Dockerfile');
const dockerignorePath = path.join(repoRoot, '.dockerignore');

function runTests() {
  console.log('Running Dockerfile & .dockerignore production hardening tests...');

  // 1. Verify Dockerfile exists and uses multi-stage build
  assert.ok(fs.existsSync(dockerfilePath), 'Dockerfile must exist');
  const dockerfile = fs.readFileSync(dockerfilePath, 'utf8');

  assert.match(dockerfile, /^FROM\s+node:22-alpine\s+AS\s+builder/m, 'Stage 1 must be node:22-alpine AS builder');
  assert.match(dockerfile, /^FROM\s+node:22-alpine\s+AS\s+runner/m, 'Stage 2 must be node:22-alpine AS runner');

  const [, runnerStage] = dockerfile.split(/FROM\s+node:22-alpine\s+AS\s+runner/);
  assert.ok(runnerStage, 'Runner stage content must be present');

  // 2. Verify runner installs only production dependencies and does not invoke prisma CLI
  assert.match(runnerStage, /npm ci --omit=dev/, 'Runner stage must install production-only dependencies');
  assert.ok(
    !runnerStage.includes('npx prisma generate'),
    'Runner stage must copy pre-generated Prisma client from builder instead of running npx prisma generate'
  );
  assert.match(runnerStage, /COPY --from=builder.*\/app\/dist\s+\.\/dist/, 'Runner must copy compiled dist/');
  assert.match(runnerStage, /COPY --from=builder.*\/app\/prisma\s+\.\/prisma/, 'Runner must copy prisma/');
  assert.match(
    runnerStage,
    /COPY --from=builder.*\/app\/node_modules\/\.prisma\s+\.\/node_modules\/\.prisma/,
    'Runner must copy generated Prisma client from builder'
  );

  // 3. Verify non-root user, ownership, exposed port, and healthcheck
  assert.match(runnerStage, /^USER\s+node\b/m, 'Runner stage must run as non-root USER node');
  assert.match(runnerStage, /--chown=node:node/, 'Copied assets must be owned by node:node');
  assert.match(runnerStage, /^EXPOSE\s+3000\b/m, 'Runner stage must expose port 3000');
  assert.match(runnerStage, /^HEALTHCHECK\s+/m, 'Runner stage must define a HEALTHCHECK');

  // 4. Verify .dockerignore excludes sensitive and non-runtime files
  assert.ok(fs.existsSync(dockerignorePath), '.dockerignore must exist');
  const dockerignore = fs.readFileSync(dockerignorePath, 'utf8');
  const requiredIgnores = ['node_modules', 'dist', '.git', '.env', 'src/tests'];
  for (const entry of requiredIgnores) {
    assert.ok(
      dockerignore.split(/\r?\n/).some((line) => line.trim() === entry),
      `.dockerignore must exclude ${entry}`
    );
  }

  console.log('ALL DOCKER BUILD HARDENING TESTS PASSED (4/4)');
}

runTests();
