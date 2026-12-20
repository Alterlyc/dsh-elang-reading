import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const moduleUrl = pathToFileURL(path.join(ROOT, 'lib', 'elang.js')).href;
const { ElangReading, _internal } = await import(moduleUrl);
const { resolveOption, publicQuestions, parseTopicFromUrl } = _internal;

const temporaryDirectories = [];

async function temporaryDirectory() {
  const directory = await fs.mkdtemp(path.join(ROOT, '.test-tmp-'));
  temporaryDirectories.push(directory);
  return directory;
}

after(async () => {
  await Promise.all(temporaryDirectories.map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

function readingState(overrides = {}) {
  return {
    kind: 'reading',
    url: 'https://elang.zju.edu.cn/#/pc/read/praxis?log_id=123&resources_id=456',
    title: 'A public test passage',
    resourceId: '456',
    logId: '123',
    passage: 'A short passage.',
    instructions: [],
    units: [{
      id: '1',
      type: 'true_false',
      prompt: 'A statement.',
      options: [
        { key: 'A', label: 'A True', text: 'True' },
        { key: 'B', label: 'B False', text: 'False' },
      ],
      selected: null,
      blockIndex: 0,
      optionIndex: 0,
    }],
    timerSeconds: 0,
    timer: '00:00',
    total: 1,
    answered: 0,
    hint: '请先将原文阅读到底部',
    submitDisabled: true,
    ...overrides,
  };
}

test('answers resolve by option key, boolean alias, or fill-in text', () => {
  const trueFalse = {
    type: 'true_false',
    options: [
      { key: 'A', label: 'A True', text: 'True' },
      { key: 'B', label: 'B False', text: 'False' },
    ],
  };
  assert.equal(resolveOption(trueFalse, 'A').key, 'A');
  assert.equal(resolveOption(trueFalse, 'True').key, 'A');
  assert.equal(resolveOption(trueFalse, 'T').key, 'A');
  assert.equal(resolveOption(trueFalse, '对').key, 'A');
  assert.equal(resolveOption(trueFalse, 'False').key, 'B');
  assert.equal(resolveOption(trueFalse, '错').key, 'B');
  assert.equal(resolveOption(trueFalse, 'not-an-option'), undefined);

  const fill = {
    type: 'fill',
    options: [
      { key: 'A', label: 'A - hearty', text: 'hearty', rawValue: 'A- hearty' },
      { key: 'F', label: 'F - decompress', text: 'decompress', rawValue: 'F-decompress' },
    ],
  };
  assert.equal(resolveOption(fill, 'F').key, 'F');
  assert.equal(resolveOption(fill, 'decompress').key, 'F');
  assert.equal(resolveOption(fill, 'F - decompress').key, 'F');
  assert.equal(resolveOption(fill, ''), undefined);
  assert.equal(resolveOption(fill, 42), undefined);
});

test('fill questions share one compact option bank', () => {
  const options = [
    { key: 'A', label: 'A - alpha', text: 'alpha' },
    { key: 'B', label: 'B - beta', text: 'beta' },
  ];
  const units = [
    { id: '6-1', type: 'fill', prompt: ': first', options, selected: 'A', blockIndex: 0, optionIndex: 0 },
    { id: '6-2', type: 'fill', prompt: ': second', options, selected: null, blockIndex: 0, optionIndex: 1 },
    {
      id: '1',
      type: 'true_false',
      prompt: 'Statement',
      options: [
        { key: 'A', label: 'A True', text: 'True' },
        { key: 'B', label: 'B False', text: 'False' },
      ],
      selected: 'B',
      blockIndex: 0,
      optionIndex: 0,
    },
  ];
  const result = publicQuestions(units);
  assert.equal(result.fillOptionBanks.length, 1);
  assert.equal(result.questions[0].optionBank, 0);
  assert.equal(result.questions[1].optionBank, 0);
  assert.equal(result.questions[0].options, undefined);
  assert.deepEqual(result.questions[0].selected, 'A');
  assert.equal(result.questions[2].options.length, 2);
  assert.equal(result.questions[2].selected, 'B');
});

test('topic selection is recovered only from a complete topic URL', () => {
  assert.deepEqual(
    parseTopicFromUrl('https://elang.zju.edu.cn/#/pc/read/learn?subject_id=14&subject_name=%E5%95%86%E4%B8%9A%E4%B8%8E%E7%BB%8F%E6%B5%8E'),
    { id: '14', name: '商业与经济' },
  );
  assert.equal(parseTopicFromUrl('https://elang.zju.edu.cn/#/pc/read/index'), null);
  assert.equal(parseTopicFromUrl('https://elang.zju.edu.cn/#/pc/read/learn?subject_id=14'), null);
  assert.equal(parseTopicFromUrl(''), null);
});

test('a fresh install has no personal default topic', async () => {
  const dataDir = await temporaryDirectory();
  const fresh = new ElangReading({ dataDir, headless: true });
  await fresh.loadState();
  assert.equal(fresh.topic, null);

  const incomplete = new ElangReading({ dataDir, defaultSubjectId: 14 });
  await incomplete.loadState();
  assert.equal(incomplete.topic, null);

  const explicit = new ElangReading({
    dataDir,
    defaultSubjectId: 14,
    defaultSubjectName: '商业与经济',
  });
  await explicit.loadState();
  assert.deepEqual(explicit.topic, { id: '14', name: '商业与经济' });
});

test('first list returns choose_topic instead of silently choosing a subject', async () => {
  const dataDir = await temporaryDirectory();
  const reader = new ElangReading({ dataDir });
  reader.launch = async () => {};
  reader.discoverSubjects = async () => ({
    ok: true,
    status: 'subjects',
    subjects: [
      { name: '商业与经济', resourceCount: 16 },
      { name: '科技与创新', resourceCount: 41 },
    ],
  });
  const result = await reader.list({});
  assert.equal(result.ok, true);
  assert.equal(result.status, 'choose_topic');
  assert.equal(result.subjects.length, 2);
  assert.equal(reader.topic, null);
});

test('subject name selection matches the live card and remembers its id', async () => {
  const dataDir = await temporaryDirectory();
  const reader = new ElangReading({ dataDir });
  await reader.loadState();
  const subjects = [
    { name: '商业与经济', resourceCount: 16 },
    { name: '科技与创新', resourceCount: 41 },
  ];
  let clickedName = null;
  reader.discoverSubjects = async () => ({ ok: true, status: 'subjects', subjects });
  reader.extract = async () => ({ kind: 'subjects', url: 'https://elang.zju.edu.cn/#/pc/read/index', subjects });
  reader.page = {
    evaluate: async (_callback, targetName) => {
      clickedName = targetName;
      return true;
    },
    waitForFunction: async () => {},
  };
  reader.waitForKind = async () => ({
    kind: 'list',
    url: 'https://elang.zju.edu.cn/#/pc/read/learn?subject_id=14&subject_name=%E5%95%86%E4%B8%9A%E4%B8%8E%E7%BB%8F%E6%B5%8E',
    items: [],
  });

  const result = await reader.selectSubjectByName('商业');
  assert.equal(clickedName, '商业与经济');
  assert.equal(result.ok, true);
  assert.deepEqual(reader.topic, { id: '14', name: '商业与经济' });
});

test('a failed subject click never falls back to the previously saved topic', async () => {
  const dataDir = await temporaryDirectory();
  const reader = new ElangReading({ dataDir });
  reader.launch = async () => {};
  await reader.loadState();
  const oldTopic = { id: '14', name: '商业与经济' };
  reader.topic = oldTopic;
  const subjects = [
    oldTopic,
    { name: '科技与创新', resourceCount: 41 },
  ];
  let saved = false;
  reader.discoverSubjects = async () => ({ ok: true, status: 'subjects', subjects });
  reader.extract = async () => ({ kind: 'subjects', url: 'https://elang.zju.edu.cn/#/pc/read/index', subjects });
  reader.page = {
    evaluate: async () => true,
    waitForFunction: async () => {},
  };
  reader.waitForKind = async () => ({ kind: 'subjects', subjects });
  reader.saveState = async () => { saved = true; };

  const result = await reader.list({ subjectName: '科技与创新' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'subject_navigation_failed');
  assert.deepEqual(reader.topic, oldTopic);
  assert.equal(saved, false);
});

test('solving a captcha on a new topic recovers and saves that topic from the list URL', async () => {
  const dataDir = await temporaryDirectory();
  const reader = new ElangReading({ dataDir });
  reader.launch = async () => {};
  await reader.loadState();
  reader.topic = { id: '14', name: '商业与经济' };
  const newUrl = `https://elang.zju.edu.cn/#/pc/read/learn?subject_id=21&subject_name=${encodeURIComponent('科技与创新')}`;
  let solved = false;
  let filled = null;
  let savedTopic = null;
  reader.extract = async () => (solved
    ? { kind: 'list', url: newUrl, items: [{ index: 1, title: 'Article', completed: false, status: '未完成' }] }
    : { kind: 'captcha', url: newUrl, imageCount: 1, inputCount: 1, prompt: '请输入验证码：' });
  reader.page = {
    locator() {
      return {
        count: async () => 1,
        first() { return this; },
        filter() { return this; },
        fill: async (value) => { filled = value; },
        click: async () => { solved = true; },
      };
    },
  };
  reader.waitForKind = async () => reader.extract();
  reader.saveState = async () => { savedTopic = reader.topic; };

  const result = await reader.captcha('1234');
  assert.equal(filled, '1234');
  assert.equal(result.ok, true);
  assert.equal(result.status, 'list');
  assert.deepEqual(reader.topic, { id: '21', name: '科技与创新' });
  assert.deepEqual(savedTopic, { id: '21', name: '科技与创新' });
});

test('legacy and unsaved text cannot enter persisted state', async () => {
  const dataDir = await temporaryDirectory();
  const reader = new ElangReading({ dataDir });
  reader.topic = { id: '14', name: '商业与经济' };
  reader.lastResult = {
    kind: 'result',
    title: 'A public test passage',
    textExcerpt: 'raw page text should not be persisted',
    total: 1,
    correct: 1,
  };
  await reader.saveState();
  const raw = await fs.readFile(path.join(dataDir, 'state.json'), 'utf8');
  assert.equal(raw.includes('textExcerpt'), false);
  assert.equal(raw.includes('raw page text'), false);
  const saved = JSON.parse(raw);
  assert.deepEqual(saved.topic, { id: '14', name: '商业与经济' });
  assert.equal(saved.lastResult.correct, 1);
});

test('readiness requires explicit viewing evidence, a readable timer, and an enabled button', async () => {
  const dataDir = await temporaryDirectory();
  const reader = new ElangReading({ dataDir });
  reader.launch = async () => {};
  reader._wheelPanel = async () => ({ top: 1, max: 1 });
  const cases = [
    [{ hint: '', timerSeconds: 130, submitDisabled: true }, 'not_ready', false],
    [{ hint: '请在认真阅读答题后提交', timerSeconds: null, submitDisabled: true }, 'timer_unreadable', false],
    [{ hint: '请在认真阅读答题后提交', timerSeconds: 30, submitDisabled: true }, 'waiting_for_timer', false],
    [{ hint: '请在认真阅读答题后提交', timerSeconds: 130, submitDisabled: true }, 'not_ready', false],
    [{ hint: '请在认真阅读答题后提交', timerSeconds: 130, submitDisabled: false }, 'ready_to_submit', true],
  ];
  for (const [overrides, status, ok] of cases) {
    reader.extract = async () => readingState(overrides);
    const result = await reader.prepare();
    assert.equal(result.status, status, JSON.stringify(overrides));
    assert.equal(result.ok, ok, JSON.stringify(overrides));
  }
});

test('unsaved answers and active reading are protected unless discard is explicit', async () => {
  const dataDir = await temporaryDirectory();
  const reader = new ElangReading({ dataDir });
  reader.context = {};
  reader.page = { isClosed: () => false };

  const unanswered = readingState();
  reader.extract = async () => unanswered;
  assert.equal((await reader.leavingReadingGuard(false)).status, 'active_reading');
  assert.equal(await reader.leavingReadingGuard(true), null);

  const answered = readingState({ units: [{ ...unanswered.units[0], selected: 'A' }], answered: 1 });
  reader.extract = async () => answered;
  const guard = await reader.leavingReadingGuard(false);
  assert.equal(guard.status, 'unsaved_answers');
  assert.equal(guard.answered, 1);
  assert.deepEqual(guard.selectedAnswers, [{ id: '1', selected: 'A' }]);
  assert.equal(await reader.leavingReadingGuard(true), null);
});

test('empty or unknown answers are rejected without touching the page', async () => {
  const dataDir = await temporaryDirectory();
  const reader = new ElangReading({ dataDir });
  reader.launch = async () => {};
  reader.extract = async () => readingState();
  reader.page = {
    locator() {
      throw new Error('page should not be touched for invalid answers');
    },
  };
  const empty = await reader.answer({});
  assert.equal(empty.ok, false);
  assert.equal(empty.status, 'invalid_answers');
  const unknown = await reader.answer({ 99: 'A' });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.status, 'invalid_answers');
  assert.match(unknown.errors[0], /不存在的题号/);
});

test('list selects a topic by name and saves the returned list', async () => {
  const dataDir = await temporaryDirectory();
  const reader = new ElangReading({ dataDir });
  reader.launch = async () => {};
  reader.extract = async () => ({ kind: 'list' });
  reader.saveState = async () => { reader.saved = true; };
  reader.selectSubjectByName = async (name) => {
    assert.equal(name, '商业与经济');
    reader.topic = { id: '14', name: '商业与经济' };
    return {
      ok: true,
      status: 'list',
      state: {
        kind: 'list',
        items: [
          { index: 1, title: 'First', completed: true, status: '已完成' },
          { index: 2, title: 'Second', completed: false, status: '未完成' },
        ],
      },
    };
  };
  const result = await reader.list({ subjectName: '商业与经济' });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'list');
  assert.equal(result.total, 2);
  assert.equal(result.completed, 1);
  assert.equal(result.unfinished, 1);
  assert.deepEqual(result.topic, { id: '14', name: '商业与经济' });
  assert.equal(reader.saved, true);
});

test('explicit id and name navigate directly to the encoded topic URL', async () => {
  const dataDir = await temporaryDirectory();
  const reader = new ElangReading({ dataDir });
  reader.launch = async () => {};
  reader.saveState = async () => {};
  let visited = null;
  reader.page = {
    goto: async (url) => {
      visited = url;
      return { status: () => 200 };
    },
  };
  reader.waitForKind = async () => ({
    kind: 'list',
    items: [{ index: 1, title: 'Only item', completed: false, status: '未完成' }],
  });
  const result = await reader.list({ subjectId: 14, subjectName: '商业与经济' });
  assert.equal(result.ok, true);
  assert.equal(result.total, 1);
  assert.match(visited, /subject_id=14/);
  assert.match(visited, /subject_name=%E5%95%86%E4%B8%9A%E4%B8%8E%E7%BB%8F%E6%B5%8E/);
});

test('blank or incomplete explicit topics are rejected instead of reusing saved state', async () => {
  const dataDir = await temporaryDirectory();
  const reader = new ElangReading({ dataDir });
  reader.launch = async () => {};
  reader.topic = { id: '14', name: '商业与经济' };
  await reader.loadState();
  assert.equal((await reader.list({ subjectName: '   ' })).status, 'invalid_topic');
  assert.equal((await reader.list({ subjectId: '23' })).status, 'invalid_topic');
  assert.deepEqual(reader.topic, { id: '14', name: '商业与经济' });
});
