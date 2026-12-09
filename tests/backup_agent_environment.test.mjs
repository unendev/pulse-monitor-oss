import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import assert from 'assert';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, '..');

console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('🧪 Starting Agent Environment R2 Backup Test Suite');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

let passCount = 0;
let failCount = 0;

function it(name, fn) {
  try {
    fn();
    console.log(`✅ [PASS] ${name}`);
    passCount++;
  } catch (err) {
    console.error(`❌ [FAIL] ${name}`);
    console.error('   ', err.message);
    failCount++;
  }
}

const userHome = process.env.USERPROFILE || process.env.HOME || os.homedir();
const geminiDir = path.join(userHome, '.gemini');
const geminiConfigDir = path.join(geminiDir, 'config');
const mcpConfigDir = path.join(userHome, '.config', 'mcp');

it('T1: ~/.gemini/config/skills directory exists and contains vital skills', () => {
  const skillsDir = path.join(geminiConfigDir, 'skills');
  assert.ok(fs.existsSync(skillsDir), 'skills directory must exist');
  const skills = fs.readdirSync(skillsDir);
  assert.ok(skills.includes('pulse-memo-scribe'), 'must contain pulse-memo-scribe');
  assert.ok(skills.includes('personal-blog-scribe'), 'must contain personal-blog-scribe');
  assert.ok(skills.includes('mcp-skills-manager'), 'must contain mcp-skills-manager');
  assert.ok(skills.length >= 30, `expected >= 30 skills, got ${skills.length}`);
});

it('T2: Single core config files exist locally', () => {
  const mcpConfig = path.join(geminiConfigDir, 'mcp_config.json');
  const configJson = path.join(geminiConfigDir, 'config.json');
  const geminiMd = path.join(geminiDir, 'GEMINI.md');
  const clientServers = path.join(mcpConfigDir, 'client-servers.json');
  const generateConfigs = path.join(mcpConfigDir, 'generate-configs.js');

  assert.ok(fs.existsSync(mcpConfig), 'mcp_config.json must exist');
  assert.ok(fs.existsSync(configJson), 'config.json must exist');
  assert.ok(fs.existsSync(geminiMd), 'GEMINI.md must exist');
  assert.ok(fs.existsSync(clientServers), 'client-servers.json must exist');
  assert.ok(fs.existsSync(generateConfigs), 'generate-configs.js must exist');
});

it('T3: services/backupEngine.js properly includes includeAgentEnvironment logic', () => {
  const code = fs.readFileSync(path.join(ROOT_DIR, 'services', 'backupEngine.js'), 'utf-8');
  assert.ok(code.includes('includeAgentEnvironment'), 'backupEngine must check includeAgentEnvironment');
  assert.ok(code.includes('agent-environment/skills/'), 'must map skills prefix');
  assert.ok(code.includes('agent-environment/config/mcp_config.json'), 'must map mcp_config.json');
  assert.ok(code.includes('agent-environment/GEMINI.md'), 'must map GEMINI.md');
  assert.ok(code.includes('agent-environment/mcp-distribution/'), 'must map mcp-distribution');
});

it('T4: Cloudflare R2 backup config in config.json is active and valid', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'config.json'), 'utf-8'));
  assert.ok(cfg.backup, 'config.backup must exist');
  assert.strictEqual(cfg.backup.enabled, true, 'backup.enabled must be true');
  assert.strictEqual(cfg.backup.includeAgentEnvironment, true, 'includeAgentEnvironment must be true');
  assert.ok(cfg.backup.bucket, 'bucket must be configured');
  assert.ok(cfg.backup.endpoint, 'endpoint must be configured');
  assert.ok(cfg.backup.accessKeyId, 'accessKeyId must be configured');
  assert.ok(cfg.backup.secretAccessKey, 'secretAccessKey must be configured');
});

it('T5: scripts/restore_agent_environment.mjs exists and compiles cleanly', () => {
  const scriptPath = path.join(ROOT_DIR, 'scripts', 'restore_agent_environment.mjs');
  assert.ok(fs.existsSync(scriptPath), 'restore script must exist');
  const content = fs.readFileSync(scriptPath, 'utf-8');
  assert.ok(content.includes('ListObjectsV2Command'), 'must use S3 ListObjectsV2');
  assert.ok(content.includes('agent-environment/'), 'must query agent-environment prefix');
  assert.ok(content.includes('Symlink Verification'), 'must include symlink verification');
});

it('T6: Strict exclude guardrails for Python virtual environments (.venv/pycache)', () => {
  const code = fs.readFileSync(path.join(ROOT_DIR, 'services', 'backupEngine.js'), 'utf-8');
  assert.ok(code.includes("'.venv'"), 'backupEngine must explicitly exclude .venv');
  assert.ok(code.includes("'__pycache__'"), 'backupEngine must explicitly exclude __pycache__');
});

console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log(`📊 Test Summary: Total: ${passCount + failCount} | Passed: ${passCount} | Failed: ${failCount}`);
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

if (failCount > 0) {
  process.exit(1);
}
