import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { apply, inject, name } = await import(pathToFileURL(path.join(ROOT, 'index.js')).href);

const temporaryDirectories = [];
after(async () => {
  await Promise.all(temporaryDirectories.map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

test('plugin registers its DSH tool, skill, schema, and cleanup effect', async () => {
  const dataDir = await fs.mkdtemp(path.join(ROOT, '.test-tmp-'));
  temporaryDirectories.push(dataDir);
  let registeredTool;
  let registeredSkill;
  let dispose;
  const ctx = {
    effect(factory) {
      dispose = factory();
      return dispose;
    },
    tools: {
      register(tool) {
        registeredTool = tool;
        return () => {};
      },
    },
    skills: {
      register(skill) {
        registeredSkill = skill;
        return () => {};
      },
    },
  };
  apply(ctx, { dataDir });
  assert.equal(name, 'elang-reading');
  assert.deepEqual(inject, ['tools', 'skills']);
  assert.equal(registeredTool.name, 'elang_reading');
  assert.equal(registeredTool.parameters.type, 'object');
  assert.deepEqual(registeredTool.parameters.required, ['action']);
  assert.equal(registeredTool.parameters.additionalProperties, false);
  assert.deepEqual(
    registeredTool.parameters.properties.action.enum,
    ['status', 'subjects', 'list', 'open', 'answer', 'prepare', 'submit', 'captcha', 'login'],
  );
  assert.equal(registeredTool.timeoutMs > 120000, true);
  assert.equal(typeof registeredTool.execute, 'function');
  assert.equal(typeof registeredTool.presentCall, 'function');
  assert.deepEqual(registeredTool.output.render({}, { ok: true }).map((part) => part.type), ['text']);
  assert.equal(registeredSkill.name, 'zju-elang-reading');
  assert.deepEqual(registeredSkill.invocation, { modelInvocable: true, userInvocable: true });
  assert.match(registeredSkill.content, /choose_topic/);
  assert.match(registeredSkill.content, /discard:true/);
  assert.match(registeredSkill.content, /subjectName/);
  assert.match(registeredTool.description, /choose_topic/);
  assert.match(registeredTool.description, /fillOptionBanks/);
  assert.equal(typeof dispose, 'function');
  await dispose();
});

test('public manifest, patch row, exports, and bundled files are consistent', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'dsh-elang-reading');
  assert.equal(pkg.private, true);
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.4');
  assert.equal(pkg.exports['.'], './index.js');
  assert.equal(pkg.exports['./icon'], './icon.svg');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  for (const required of [
    'index.js', 'lib', 'vendor/playwright-core', 'cordis.patch.yml', 'locale',
    'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'SECURITY.md', 'CHANGELOG.md', 'icon.svg',
  ]) {
    assert.equal(pkg.files.includes(required), true, `missing from package files: ${required}`);
    await fs.access(path.join(ROOT, required));
  }
  const patch = await fs.readFile(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
  assert.match(patch, /id:\s*elang-reading/);
  assert.match(patch, /name:\s*['"]dsh-elang-reading['"]/);
  assert.match(patch, /headless:\s*true/);
  assert.doesNotMatch(patch, /defaultSubjectId|defaultSubjectName|subject_id|subject_name/i);
  assert.doesNotMatch(patch, /@local\//);
});

test('release ships no runtime state and ignores it', async () => {
  for (const privatePath of ['profile', 'state.json', 'captcha.png', 'tmp', '.env']) {
    await assert.rejects(fs.access(path.join(ROOT, privatePath)), undefined, privatePath);
  }
  const ignore = await fs.readFile(path.join(ROOT, '.gitignore'), 'utf8');
  for (const entry of ['profile/', 'state.json', 'captcha.png', 'tmp/', '.env', '.test-tmp-*/']) {
    assert.equal(ignore.split(/\r?\n/).includes(entry), true, `not ignored: ${entry}`);
  }
});

test('engine has no hard-coded fallback subject and exposes live topic discovery', async () => {
  const engine = await fs.readFile(path.join(ROOT, 'lib', 'elang.js'), 'utf8');
  assert.doesNotMatch(engine, /defaultSubjectId\s*\?\?/);
  assert.doesNotMatch(engine, /defaultSubjectName\s*\?\?/);
  assert.match(engine, /READ_INDEX_URL/);
  assert.match(engine, /parseTopicFromUrl/);
  assert.doesNotMatch(engine, /this\.topic\s*=\s*\{\s*id:\s*['"]\d+['"]/);
});

test('license and vendored Playwright notices are present', async () => {
  const ownLicense = await fs.readFile(path.join(ROOT, 'LICENSE'), 'utf8');
  assert.match(ownLicense, /^MIT License/);
  const vendor = JSON.parse(await fs.readFile(path.join(ROOT, 'vendor', 'playwright-core', 'package.json'), 'utf8'));
  assert.equal(vendor.name, 'playwright-core');
  assert.equal(vendor.version, '1.62.1');
  assert.equal(vendor.license, 'Apache-2.0');
  for (const notice of ['LICENSE', 'NOTICE', 'ThirdPartyNotices.txt']) {
    const content = await fs.readFile(path.join(ROOT, 'vendor', 'playwright-core', notice), 'utf8');
    assert.equal(content.length > 80, true, notice);
  }
  const thirdParty = await fs.readFile(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  assert.match(thirdParty, /playwright-core 1\.62\.1/);
  assert.match(thirdParty, /Apache License 2\.0/);
});

test('README documents setup, privacy, and honest verification limits', async () => {
  const readme = await fs.readFile(path.join(ROOT, 'README.md'), 'utf8');
  for (const phrase of [
    '系统要求', '添加插件', 'subjectName', 'discard', 'dataDir',
    '隐私与仓库卫生', '尚未在真实失效场景完整验证', 'MIT License', 'Apache License 2.0',
  ]) {
    assert.equal(readme.includes(phrase), true, `README missing: ${phrase}`);
  }
});
