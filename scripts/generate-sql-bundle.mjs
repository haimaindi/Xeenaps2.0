import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const dbDir = path.join(rootDir, 'database');
const outFile = path.join(rootDir, 'api', '_utils', 'bundledDatabaseSql.ts');

if (!fs.existsSync(dbDir)) {
  console.error('[generate-sql-bundle] Missing database directory:', dbDir);
  process.exit(1);
}

const sqlFiles = fs
  .readdirSync(dbDir)
  .filter((name) => name.toLowerCase().endsWith('.sql'))
  .sort();

const entries = sqlFiles.map((filename) => {
  const sql = fs.readFileSync(path.join(dbDir, filename), 'utf8');
  return `  ${JSON.stringify(filename)}: ${JSON.stringify(sql)}`;
});

const content = `// Auto-generated from database/*.sql by scripts/generate-sql-bundle.mjs
// Provides an in-memory SQL blueprint fallback for runtimes without disk access (e.g. Cloudflare Workers/Pages).

export const BUNDLED_DATABASE_SQL: Record<string, string> = {
${entries.join(',\n')}
};
`;

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, content, 'utf8');
console.log(`[generate-sql-bundle] Bundled ${sqlFiles.length} SQL files into api/_utils/bundledDatabaseSql.ts`);
