import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '../vendor/playwright-core/index.mjs';

const ORIGIN = 'https://elang.zju.edu.cn';
const ENTRY_URL = `${ORIGIN}/`;
const READ_INDEX_URL = `${ORIGIN}/#/pc/read/index`;
const MIN_SUBMIT_SECONDS = 120;

function clean(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function word(value) {
  return clean(value).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function abortError() {
  const error = new Error('Operation aborted');
  error.name = 'AbortError';
  return error;
}

function sleep(ms, signal) {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function defaultDataDir() {
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'dsh-elang-reading');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'dsh-elang-reading');
  }
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'dsh-elang-reading');
}

function defaultBrowserPath() {
  const candidates = [
    process.env.DSH_ELANG_BROWSER,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/microsoft-edge',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  return candidates.find((candidate) => fsSync.existsSync(candidate));
}

function parseTopicFromUrl(url) {
  const hash = String(url || '').split('#')[1] || '';
  const query = hash.split('?')[1] || '';
  if (!query) return null;
  const params = new URLSearchParams(query);
  const id = clean(params.get('subject_id'));
  const name = clean(params.get('subject_name'));
  return id && name ? { id, name } : null;
}

function normalizeAnswerToken(value) {
  return clean(value).toLowerCase().replace(/^[\s"'“”]+|[\s"'“”]+$/g, '');
}

function resolveOption(unit, input) {
  if (input === null || input === undefined || typeof input !== 'string') return undefined;
  const raw = clean(input);
  if (!raw) return undefined;
  const upper = raw.toUpperCase();
  if (/^[A-Z]$/.test(upper)) {
    const byKey = unit.options.find((option) => option.key === upper);
    if (byKey) return byKey;
  }
  const normalized = normalizeAnswerToken(raw);
  const aliases = new Map([
    ['t', 'true'], ['true', 'true'], ['对', 'true'], ['正确', 'true'],
    ['f', 'false'], ['false', 'false'], ['错', 'false'], ['错误', 'false'],
  ]);
  const alias = aliases.get(normalized) || normalized;
  const byWord = unit.options.find((option) => {
    const text = normalizeAnswerToken(option.text);
    const label = normalizeAnswerToken(option.label);
    return text === alias || label === normalized || word(text) === word(alias) || word(label) === word(normalized);
  });
  if (byWord) return byWord;
  if (unit.type === 'fill') {
    const lower = normalized.replace(/\s*[-–—]\s*/, '-');
    const byRaw = unit.options.find((option) => normalizeAnswerToken(option.rawValue || '') === lower);
    if (byRaw) return byRaw;
  }
  return undefined;
}

function publicQuestions(units) {
  const banks = [];
  const bankBySignature = new Map();
  const questions = units.map((unit) => {
    const common = { id: unit.id, type: unit.type, prompt: unit.prompt, selected: unit.selected };
    if (unit.type === 'fill') {
      const compactOptions = unit.options.map((option) => ({ key: option.key, text: option.text }));
      const signature = JSON.stringify(compactOptions);
      let bank = bankBySignature.get(signature);
      if (bank === undefined) {
        bank = banks.length;
        bankBySignature.set(signature, bank);
        banks.push(compactOptions);
      }
      return { ...common, optionBank: bank };
    }
    return {
      ...common,
      options: unit.options.map((option) => ({ key: option.key, label: option.label, text: option.text })),
    };
  });
  return { questions, fillOptionBanks: banks };
}

function readingSummary(state) {
  return {
    url: state.url,
    title: state.title,
    resourceId: state.resourceId,
    logId: state.logId,
    timerSeconds: state.timerSeconds,
    timer: state.timer,
    total: state.total,
    answered: state.answered,
    unansweredIds: state.units.filter((unit) => !unit.selected).map((unit) => unit.id),
    submitDisabled: state.submitDisabled,
    hint: state.hint,
  };
}

export class ElangReading {
  constructor(config = {}) {
    this.config = config && typeof config === 'object' ? config : {};
    this.dataDir = path.resolve(this.config.dataDir || process.env.DSH_ELANG_DATA_DIR || defaultDataDir());
    this.profileDir = path.join(this.dataDir, 'profile');
    this.tempDir = path.join(this.dataDir, 'tmp');
    this.statePath = path.join(this.dataDir, 'state.json');
    this.captchaPath = path.join(this.dataDir, 'captcha.png');
    this.browserPath = this.config.browserPath || defaultBrowserPath();
    this.context = null;
    this.page = null;
    this.topic = null;
    this.lastResult = null;
    this.listUrl = null;
    this._tail = Promise.resolve();
    this._stateLoaded = false;
    this._closed = false;
  }

  run(task) {
    const next = this._tail.then(task, task);
    this._tail = next.catch(() => {});
    return next;
  }

  async loadState() {
    if (this._stateLoaded) return;
    this._stateLoaded = true;
    try {
      const state = JSON.parse(await fs.readFile(this.statePath, 'utf8'));
      if (state && typeof state === 'object') {
        this.topic = state.topic || null;
        if (state.lastResult && typeof state.lastResult === 'object') {
          const { textExcerpt, ...publicResult } = state.lastResult;
          this.lastResult = publicResult;
        }
      }
    } catch {
      // A missing or stale state file is harmless: the page itself is authoritative.
    }
    const configuredId = this.config.defaultSubjectId;
    const configuredName = this.config.defaultSubjectName;
    if (!this.topic
      && configuredId !== undefined && configuredId !== null
      && clean(configuredId)
      && typeof configuredName === 'string' && clean(configuredName)) {
      this.topic = {
        id: clean(configuredId),
        name: clean(configuredName),
      };
    }
  }

  async saveState() {
    await fs.mkdir(this.dataDir, { recursive: true });
    const temporary = `${this.statePath}.tmp`;
    const storedResult = this.lastResult
      ? (({ textExcerpt, ...publicResult }) => publicResult)(this.lastResult)
      : null;
    await fs.writeFile(temporary, JSON.stringify({
      topic: this.topic,
      lastResult: storedResult,
      updatedAt: new Date().toISOString(),
    }, null, 2), 'utf8');
    await fs.rename(temporary, this.statePath);
  }

  async launch(headlessOverride) {
    await this.loadState();
    if (this.context && !this._closed) {
      if (headlessOverride === undefined || headlessOverride === this.headless) return;
      await this.closeBrowser();
    }
    this._closed = false;
    this.headless = headlessOverride ?? (this.config.headless !== false);
    await fs.mkdir(this.profileDir, { recursive: true });
    await fs.mkdir(this.tempDir, { recursive: true });
    if (!this.browserPath) {
      throw new Error('未找到 Edge 或 Chrome。请在插件配置中设置 browserPath。');
    }
    const launchOptions = {
      executablePath: this.browserPath,
      headless: this.headless,
      viewport: { width: 1440, height: 1000 },
      locale: 'zh-CN',
      acceptDownloads: false,
      env: { ...process.env, TEMP: this.tempDir, TMP: this.tempDir },
      args: ['--no-first-run', '--no-default-browser-check', '--disable-features=msEdgeFirstRunExperience,msEdgeSidebarV2'],
    };
    // Playwright creates its artifact directory through os.tmpdir(), which reads
    // TEMP/TMP in this host process. Scope the override to the launch itself so
    // a restricted DSH worker can still use the plugin's own data directory.
    const previousTemp = process.env.TEMP;
    const previousTmp = process.env.TMP;
    process.env.TEMP = this.tempDir;
    process.env.TMP = this.tempDir;
    try {
      this.context = await chromium.launchPersistentContext(this.profileDir, launchOptions);
    } finally {
      if (previousTemp === undefined) delete process.env.TEMP;
      else process.env.TEMP = previousTemp;
      if (previousTmp === undefined) delete process.env.TMP;
      else process.env.TMP = previousTmp;
    }
    this.context.setDefaultTimeout(15000);
    this.context.setDefaultNavigationTimeout(45000);
    this.page = this.context.pages()[0] || await this.context.newPage();
    this.context.on('close', () => {
      this.context = null;
      this.page = null;
    });
  }

  async closeBrowser() {
    this._closed = true;
    const context = this.context;
    this.context = null;
    this.page = null;
    if (context) {
      try {
        await context.close();
      } catch {
        // The process may already be gone.
      }
    }
  }

  topicUrl(topic = this.topic) {
    if (!topic || !topic.id || !topic.name) {
      throw new Error('尚未选择主题。请先调用 action="list" 或 action="subjects"。');
    }
    return `${ORIGIN}/#/pc/read/learn?subject_id=${encodeURIComponent(topic.id)}&subject_name=${encodeURIComponent(topic.name)}`;
  }

  setTopic(topic) {
    const next = { id: clean(topic.id), name: clean(topic.name) };
    if (!next.id || !next.name) throw new Error('主题编号和名称不能为空。');
    const current = this.topic || {};
    if (next.id !== current.id || next.name !== current.name) this.lastResult = null;
    this.topic = next;
    this.listUrl = this.topicUrl(next);
    return next;
  }

  adoptTopicFromUrl(url) {
    const selected = parseTopicFromUrl(url);
    if (!selected) return false;
    this.setTopic(selected);
    return true;
  }

  async extract() {
    return await this.page.evaluate(() => {
      const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
      const bodyText = document.body ? document.body.innerText : '';
      const url = location.href;
      const host = location.hostname;
      if (host !== 'elang.zju.edu.cn' || /统一身份认证平台/.test(document.title) || document.querySelector('input[type="password"]')) {
        return { kind: 'login', url, title: document.title, host };
      }
      if (/请输入验证码/.test(bodyText) && !document.querySelector('.question-panel')) {
        const inputs = [...document.querySelectorAll('input:visible')];
        return {
          kind: 'captcha',
          url,
          title: document.title,
          imageCount: document.querySelectorAll('img,canvas').length,
          inputCount: inputs.filter((input) => !['hidden', 'checkbox', 'radio', 'button', 'submit'].includes(input.type)).length,
          prompt: (bodyText.match(/[^\n]*验证码[^\n]*/) || [''])[0],
        };
      }
      if (document.querySelector('.article-panel') && document.querySelector('.question-panel')) {
        const params = new URLSearchParams((location.hash.split('?')[1] || ''));
        const h1 = document.querySelector('.article-panel h1');
        const article = document.querySelector('.article-content');
        const cardButtons = [...document.querySelectorAll('.answer-card .card-grid button')];
        const cardLabels = cardButtons.map((button) => clean(button.innerText));
        const blocks = [...document.querySelectorAll('.question-block')];
        const units = [];
        const instructions = [];
        let cursor = 0;
        for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
          const block = blocks[blockIndex];
          const direction = clean(block.querySelector('.question-directions')?.innerText || '');
          if (direction && !instructions.includes(direction)) instructions.push(direction);
          const heading = clean(block.querySelector('h2')?.innerText || '').replace(/^题\s*/, '');
          const titleLocator = block.querySelector('.question-title');
          const title = clean(titleLocator?.innerText || '');
          const optionButtons = [...block.querySelectorAll('.option-list .option-row')];
          const selects = [...block.querySelectorAll('select')];
          if (selects.length > 0) {
            for (let selectIndex = 0; selectIndex < selects.length; selectIndex += 1) {
              const select = selects[selectIndex];
              const id = cardLabels[cursor] || `${heading || units.length + 1}-${selectIndex + 1}`;
              cursor += 1;
              const options = [...select.options].filter((option) => option.value !== '').map((option) => {
                const rawValue = option.value;
                // textContent is more stable than innerText inside <option>.
                // A few articles also contain stray trailing letter markers
                // (for example "A - hearty B. C. D."); remove only that marker
                // suffix so matching by the vocabulary word stays possible.
                const rawLabel = clean(option.textContent || option.innerText);
                const label = rawLabel.replace(/\s+[A-Z]\.(?:\s+[A-Z]\.)*\s*$/, '').trim();
                const letterFromValue = (String(rawValue).match(/^\s*([A-Za-z])/) || [])[1];
                const match = label.match(/^([A-Za-z])\s*[-–—:：]\s*(.*)$/);
                const key = String(letterFromValue || (match && match[1]) || '').toUpperCase();
                const text = clean((match && match[2]) || label);
                return { key, label, text, rawValue };
              });
              const selectedValue = select.value || '';
              const selectedOption = options.find((option) => option.rawValue === selectedValue);
              units.push({
                id,
                type: 'fill',
                prompt: clean(select.nextElementSibling?.innerText || title),
                options,
                selected: selectedOption ? selectedOption.key : null,
                blockIndex,
                optionIndex: selectIndex,
              });
            }
          } else if (optionButtons.length > 0) {
            const id = cardLabels[cursor] || heading || String(units.length + 1);
            cursor += 1;
            const options = optionButtons.map((button, optionIndex) => {
              const keyElement = button.querySelector(':scope > span');
              const textElement = button.querySelector(':scope > em');
              const key = clean(keyElement?.innerText || String.fromCharCode(65 + optionIndex)).toUpperCase();
              const label = clean(button.innerText);
              const text = clean(textElement?.innerText || label.slice(key.length));
              return {
                key,
                label,
                text,
                selected: button.classList.contains('checked')
                  || button.classList.contains('selected')
                  || button.getAttribute('aria-checked') === 'true'
                  || button.getAttribute('aria-pressed') === 'true',
              };
            });
            const boolean = options.length === 2
              && options.every((option) => ['true', 'false'].includes(option.text.toLowerCase()));
            units.push({
              id,
              type: boolean ? 'true_false' : 'choice',
              prompt: title || clean(block.innerText).slice(0, 1000),
              options: options.map(({ selected, ...option }) => option),
              selected: (options.find((option) => option.selected) || {}).key || null,
              blockIndex,
              optionIndex: 0,
            });
          }
        }
        const answerCardText = clean(document.querySelector('.answer-card')?.innerText || '');
        const match = answerCardText.match(/答题卡\s*\((\d+)\s*\/\s*(\d+)\)/);
        const answeredFromDom = cardButtons.filter((button) => button.classList.contains('done')).length;
        const totalFromDom = cardButtons.length || units.length;
        const timerElement = [...document.querySelectorAll('.answer-card .card-head span')].find((element) => /计时/.test(element.innerText));
        const timerText = clean(timerElement?.innerText || '');
        const timerMatch = timerText.match(/(\d{1,3})\s*[:：]\s*(\d{2})/) || answerCardText.match(/计时\s*(\d{1,3})\s*[:：]\s*(\d{2})/);
        const timerSeconds = timerMatch ? Number(timerMatch[1]) * 60 + Number(timerMatch[2]) : null;
        const submitButton = document.querySelector('.submit-btn');
        const hint = clean(document.querySelector('.read-hint')?.innerText || '');
        const timer = timerSeconds === null ? timerText : `${String(Math.floor(timerSeconds / 60)).padStart(2, '0')}:${String(timerSeconds % 60).padStart(2, '0')}`;
        const passage = String(article?.innerText || '')
          .replace(/\r\n/g, '\n')
          .replace(/[ \t]+\n/g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        return {
          kind: 'reading',
          url,
          title: clean(h1?.innerText || ''),
          resourceId: params.get('resources_id') || params.get('resource_id'),
          logId: params.get('log_id'),
          passage,
          instructions,
          units,
          timerSeconds,
          timer,
          total: match ? Number(match[2]) : totalFromDom,
          answered: match ? Number(match[1]) : answeredFromDom,
          hint: hint || null,
          submitDisabled: submitButton ? submitButton.disabled : true,
        };
      }
      const items = [...document.querySelectorAll('.resource-item')].map((element, index) => {
        const name = clean(element.querySelector('.item-name')?.innerText || '');
        const statusElement = element.querySelector('.item-status');
        const statusText = clean(statusElement?.innerText || '');
        const completed = !!statusElement && (statusElement.classList.contains('done') || statusText.includes('已完成'));
        return { index: index + 1, title: name, completed, status: completed ? '已完成' : '未完成' };
      });
      if (items.length > 0) {
        return {
          kind: 'list',
          url,
          title: document.title,
          items,
        };
      }
      const subjectCards = [...document.querySelectorAll('.subject-card')];
      if (subjectCards.length > 0) {
        const subjects = subjectCards.map((element) => {
          const name = clean(element.querySelector('h3')?.innerText || '');
          const meta = clean(element.querySelector('p')?.innerText || '');
          const count = meta.match(/共\s*(\d+)\s*个资源包/);
          return { name, resourceCount: count ? Number(count[1]) : null };
        }).filter((subject) => subject.name);
        if (subjects.length > 0) {
          return {
            kind: 'subjects',
            url,
            title: document.title,
            subjects,
          };
        }
      }
      return {
        kind: 'other',
        url,
        title: document.title,
        excerpt: clean(bodyText).slice(0, 1500),
      };
    });
  }

  async screenshotCaptcha() {
    await fs.mkdir(this.dataDir, { recursive: true });
    try {
      await this.page.screenshot({ path: this.captchaPath, type: 'png', fullPage: false });
      return this.captchaPath;
    } catch {
      return null;
    }
  }

  async waitForKind(kinds, timeoutMs = 25000, intervalMs = 500) {
    const deadline = Date.now() + timeoutMs;
    let state = await this.extract();
    while (!kinds.includes(state.kind) && Date.now() < deadline) {
      await sleep(intervalMs);
      state = await this.extract();
    }
    return state;
  }

  async describe({ full = true } = {}) {
    const state = await this.extract();
    if (state.kind === 'login') {
      return {
        ok: false,
        status: 'login_required',
        message: '慧学外语登录已失效。请调用 action="login" 在独立浏览器窗口完成统一身份认证后重试。',
        url: state.url,
      };
    }
    if (state.kind === 'captcha') {
      const captchaImagePath = await this.screenshotCaptcha();
      return {
        ok: false,
        status: 'captcha_required',
        message: '页面要求输入 4 位验证码。请用 read_image 查看 captchaImagePath 中的数字，再调用 action="captcha" 并传入 code。',
        captchaImagePath,
        url: state.url,
      };
    }
    if (state.kind === 'reading') {
      if (!full) return { ok: true, status: 'reading', ...readingSummary(state) };
      return {
        ok: true,
        status: 'ready',
        ...readingSummary(state),
        passage: state.passage,
        instructions: state.instructions,
        ...publicQuestions(state.units),
      };
    }
    if (state.kind === 'list') {
      return {
        ok: true,
        status: 'list',
        topic: this.topic,
        total: state.items.length,
        completed: state.items.filter((item) => item.completed).length,
        unfinished: state.items.filter((item) => !item.completed).length,
        entries: state.items,
      };
    }
    if (state.kind === 'subjects') {
      return {
        ok: true,
        status: 'subjects',
        subjects: state.subjects,
        selectedTopic: this.topic,
        message: '请选择一个主题。调用 list 时传 subjectName；之后会记住该选择。',
      };
    }
    return {
      ok: false,
      status: 'unexpected_page',
      message: '当前页面既不是主题选择、篇目列表、阅读练习，也不是结果页。',
      url: state.url,
      title: state.title,
    };
  }

  async login() {
    await this.loadState();
    await this.launch(false);
    await this.page.goto(ENTRY_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await sleep(2000);
    const state = await this.extract();
    if (state.kind !== 'login') {
      return {
        ok: true,
        status: 'already_authenticated',
        message: '当前本地浏览器配置已经登录。',
        url: state.url || this.page.url(),
      };
    }
    return {
      ok: true,
      status: 'login_window_open',
      message: '已打开独立的 Edge 浏览器窗口。请在该窗口完成浙大统一身份认证（账号、密码或验证码只由你本人输入）。登录成功后，继续调用 elang_reading 即可；会话只保存在本机 DSH 专用浏览器配置中。',
      url: this.page.url(),
    };
  }

  async leavingReadingGuard(discard) {
    if (discard === true || !this.context || !this.page || this.page.isClosed()) return null;
    const current = await this.extract();
    if (current.kind !== 'reading') return null;
    const answered = current.units.filter((unit) => unit.selected).length;
    const base = {
      ok: false,
      title: current.title,
      resourceId: current.resourceId,
      total: current.total,
      answered,
      selectedAnswers: current.units.filter((unit) => unit.selected).map((unit) => ({ id: unit.id, selected: unit.selected })),
    };
    if (answered > 0) {
      return {
        ...base,
        status: 'unsaved_answers',
        message: `当前阅读页已有 ${answered}/${current.total} 题的选择但尚未提交。为保护这些未提交答案，没有离开当前页；请先调用 submit。若确定放弃本次作答并离开，请显式传 discard:true。`,
      };
    }
    return {
      ...base,
      status: 'active_reading',
      message: `当前正在阅读「${current.title}」且尚未提交。离开会放弃本次练习；确认要离开并返回主题列表请显式传 discard:true。`,
    };
  }

  async discoverSubjects() {
    await this.page.goto(READ_INDEX_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    let state = await this.waitForKind(['subjects', 'captcha', 'login'], 30000);
    if (state.kind === 'other') {
      await sleep(1500);
      state = await this.extract();
    }
    if (state.kind === 'captcha') {
      const captchaImagePath = await this.screenshotCaptcha();
      return { ok: false, status: 'captcha_required', message: '主题列表要求验证码。', captchaImagePath };
    }
    if (state.kind === 'login') {
      return {
        ok: false,
        status: 'login_required',
        message: '慧学外语登录已失效。请调用 action="login" 完成统一身份认证。',
        url: state.url,
      };
    }
    if (state.kind !== 'subjects') return await this.describe();
    return {
      ok: true,
      status: 'subjects',
      subjects: state.subjects,
      selectedTopic: this.topic,
      message: '已读取当前账号可见的阅读主题。调用 list 时传 subjectName 选择一个主题。',
    };
  }

  async subjects(args = {}) {
    await this.loadState();
    await this.launch();
    const protectedReading = await this.leavingReadingGuard(args.discard);
    if (protectedReading) return protectedReading;
    return await this.discoverSubjects();
  }

  async selectSubjectByName(name) {
    const wanted = clean(name).toLowerCase();
    let pageState = await this.extract();
    if (pageState.kind !== 'subjects') {
      const discovered = await this.discoverSubjects();
      if (!discovered.ok || discovered.status !== 'subjects') return discovered;
      pageState = await this.extract();
    }
    if (pageState.kind !== 'subjects') return await this.describe();
    const exact = pageState.subjects.filter((subject) => subject.name.toLowerCase() === wanted);
    const partial = pageState.subjects.filter((subject) => subject.name.toLowerCase().includes(wanted));
    const matches = exact.length > 0 ? exact : partial;
    if (matches.length !== 1) {
      return {
        ok: false,
        status: matches.length > 1 ? 'ambiguous_subject' : 'subject_not_found',
        message: matches.length > 1 ? '有多个主题包含该名称，请提供完整主题名。' : '当前账号可见的阅读主题中没有找到该名称。',
        subjects: pageState.subjects,
      };
    }
    const chosenName = matches[0].name;
    const clicked = await this.page.evaluate((targetName) => {
      const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
      const card = [...document.querySelectorAll('.subject-card')]
        .find((element) => normalize(element.querySelector('h3')?.innerText) === targetName);
      if (!card) return false;
      card.click();
      return true;
    }, chosenName);
    if (!clicked) {
      return { ok: false, status: 'subject_not_clickable', message: '无法点击所选主题，请稍后重试。', subjects: pageState.subjects };
    }
    await this.page.waitForFunction(
      () => location.hash.includes('/pc/read/learn') && document.querySelectorAll('.resource-item').length > 0,
      null,
      { timeout: 30000 },
    ).catch(() => {});
    const state = await this.waitForKind(['list', 'captcha', 'login'], 30000);
    if (state.kind === 'captcha') {
      const captchaImagePath = await this.screenshotCaptcha();
      return { ok: false, status: 'captcha_required', message: '篇目列表要求验证码。', captchaImagePath };
    }
    if (state.kind === 'login') {
      return {
        ok: false,
        status: 'login_required',
        message: '慧学外语登录已失效。请调用 action="login" 完成统一身份认证。',
        url: state.url,
      };
    }
    if (state.kind !== 'list') {
      const described = await this.describe();
      if (described.status === 'subjects') {
        return {
          ok: false,
          status: 'subject_navigation_failed',
          message: '点击主题后页面仍停留在主题列表，未切换主题；原主题与已保存状态均未改变。请稍后重试。',
          subjects: described.subjects,
        };
      }
      return described;
    }
    const selected = parseTopicFromUrl(state.url);
    if (!selected) {
      return { ok: false, status: 'topic_unresolved', message: '已进入篇目列表，但未能从页面地址确认主题编号；请改用 subjectId 与 subjectName 同时指定。' };
    }
    this.setTopic({ id: selected.id, name: selected.name || chosenName });
    return { ok: true, status: 'list', state };
  }

  async list(topicArgs = {}) {
    await this.loadState();
    await this.launch();
    const protectedReading = await this.leavingReadingGuard(topicArgs.discard);
    if (protectedReading) return protectedReading;
    const providedId = topicArgs.subjectId !== undefined && topicArgs.subjectId !== null;
    const providedName = topicArgs.subjectName !== undefined && topicArgs.subjectName !== null;
    const hasId = providedId && clean(topicArgs.subjectId) !== '';
    const hasName = typeof topicArgs.subjectName === 'string' && clean(topicArgs.subjectName) !== '';
    if ((providedId || providedName) && !hasId && !hasName) {
      return { ok: false, status: 'invalid_topic', message: 'subjectId 和 subjectName 不能为空。请传页面显示的完整主题名 subjectName，让插件从站点主题列表中选择。' };
    }
    let state = null;
    let requestedTopic = null;
    if (hasId) {
      const current = this.topic || {};
      const nextId = clean(topicArgs.subjectId);
      const nextName = hasName ? clean(topicArgs.subjectName) : (current.id === nextId ? current.name : null);
      if (!nextName) {
        return {
          ok: false,
          status: 'invalid_topic',
          message: '首次用 subjectId 指定主题时，请同时提供主题名称 subjectName；也可以只传 subjectName，让插件从站点主题列表中选择。',
        };
      }
      requestedTopic = { id: nextId, name: nextName };
    } else if (hasName) {
      const selected = await this.selectSubjectByName(topicArgs.subjectName);
      if (!selected.ok || selected.status !== 'list') return selected;
      state = selected.state;
    } else if (!this.topic) {
      const discovered = await this.discoverSubjects();
      if (!discovered.ok || discovered.status !== 'subjects') return discovered;
      return {
        ok: true,
        status: 'choose_topic',
        subjects: discovered.subjects,
        message: '尚未选择阅读主题。请让用户从 subjects 中选择一个主题，然后调用 list 并传 subjectName（例如 {"action":"list","subjectName":"商业与经济"}）。选择会保存在本机专用于此账号的数据目录中。',
      };
    }
    if (!state) {
      const destination = requestedTopic ? this.topicUrl(requestedTopic) : this.topicUrl();
      await this.page.goto(destination, { waitUntil: 'domcontentloaded', timeout: 45000 });
      state = await this.waitForKind(['list', 'captcha', 'login'], 30000);
      if (state.kind === 'other') {
        await sleep(1500);
        state = await this.extract();
      }
      if (state.kind === 'captcha') {
        const captchaImagePath = await this.screenshotCaptcha();
        return { ok: false, status: 'captcha_required', message: '篇目列表要求验证码。', captchaImagePath };
      }
      if (state.kind === 'login') {
        return {
          ok: false,
          status: 'login_required',
          message: '慧学外语登录已失效。请调用 action="login" 完成统一身份认证。',
          url: state.url,
        };
      }
      if (state.kind !== 'list') return await this.describe();
      const adopted = this.adoptTopicFromUrl(state.url);
      if (!adopted && requestedTopic) this.setTopic(requestedTopic);
      if (!this.topic) {
        return { ok: false, status: 'topic_unresolved', message: '已读取篇目列表，但未能确认或保存当前主题；请改用 subjectId 与 subjectName 同时指定。', entries: state.items };
      }
    }
    await this.saveState();
    return {
      ok: true,
      status: 'list',
      topic: this.topic,
      total: state.items.length,
      completed: state.items.filter((item) => item.completed).length,
      unfinished: state.items.filter((item) => !item.completed).length,
      entries: state.items,
    };
  }

  async open(args = {}) {
    await this.loadState();
    await this.launch();
    let state = await this.extract();
    if (state.kind === 'reading') {
      const protectedReading = await this.leavingReadingGuard(args.discard);
      if (protectedReading) return protectedReading;
    }
    if (state.kind !== 'list') {
      const listed = await this.list({ discard: args.discard === true });
      if (!listed.ok || listed.status !== 'list') return listed;
      state = await this.extract();
    }
    if (state.kind !== 'list') return await this.describe();
    const entries = state.items;
    let target;
    if (args.title) {
      const wanted = clean(args.title).toLowerCase();
      const exact = entries.filter((entry) => entry.title.toLowerCase() === wanted);
      const partial = entries.filter((entry) => entry.title.toLowerCase().includes(wanted));
      if (exact.length === 1) target = exact[0];
      else if (exact.length === 0 && partial.length === 1) target = partial[0];
      if (!target) {
        return {
          ok: false,
          status: partial.length > 1 ? 'ambiguous_title' : 'title_not_found',
          message: partial.length > 1 ? '多个篇目包含该标题，请提供更完整的标题。' : '当前主题中没有找到该篇目。',
          entries,
        };
      }
    } else if (args.index !== undefined) {
      const index = Number(args.index);
      target = entries.find((entry) => entry.index === index);
      if (!target) {
        return { ok: false, status: 'index_out_of_range', message: `index 必须是 1 到 ${entries.length} 之间的列表序号。`, entries };
      }
    } else {
      target = entries.find((entry) => !entry.completed);
    }
    if (!target) {
      return {
        ok: true,
        status: 'all_completed',
        message: '当前主题下所有篇目都已完成。',
        topic: this.topic,
        entries,
      };
    }
    if (target.completed && args.retake !== true) {
      return {
        ok: true,
        status: 'already_completed',
        message: '该篇目已经显示“已完成”；为避免重复作答或覆盖已有成绩，没有打开它。若确需请求重做，请在指定 title/index 的同时显式传 retake:true；站点是否允许重做由其决定。',
        entry: target,
      };
    }
    const clicked = await this.page.evaluate((position) => {
      const item = document.querySelectorAll('.resource-item')[position];
      if (!item) return false;
      item.click();
      return true;
    }, target.index - 1);
    if (!clicked) return { ok: false, status: 'item_not_clickable', message: '无法点击篇目条目。', entry: target };
    await this.page.waitForFunction(
      () => location.hash.includes('/pc/read/praxis') || /请输入验证码/.test(document.body.innerText),
      null,
      { timeout: 25000 },
    ).catch(() => {});
    await sleep(1800);
    const loaded = await this.waitForKind(['reading', 'captcha', 'login'], 30000);
    if (loaded.kind === 'other') await sleep(2500);
    const result = await this.describe();
    if (result.ok && result.status === 'ready') result.openedEntry = target;
    return result;
  }

  async captcha(code) {
    await this.launch();
    const value = clean(code);
    if (!value) return { ok: false, status: 'invalid_code', message: '请提供验证码截图中的数字。' };
    const inputs = this.page.locator('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):visible');
    const count = await inputs.count();
    if (count === 0) return await this.describe();
    await inputs.first().fill(value);
    const button = this.page.locator('button:visible').filter({ hasText: /^\s*提交\s*$/ }).first();
    if (await button.count() === 0) return { ok: false, status: 'captcha_submit_not_found', message: '未找到验证码表单的“提交”按钮。' };
    await button.click();
    const state = await this.waitForKind(['list', 'subjects', 'reading', 'captcha', 'login'], 30000);
    if (state.kind === 'list' && this.adoptTopicFromUrl(state.url)) {
      // A captcha can interrupt the first entry into a newly selected topic.
      // Recover and persist that topic from the URL once the list actually loads.
      await this.saveState();
    }
    return await this.describe();
  }

  async _wheelPanel(selector, direction, options = {}) {
    const locator = this.page.locator(selector).first();
    await locator.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    const box = await locator.boundingBox();
    if (!box) throw new Error(`找不到可滚动的区域：${selector}`);
    const x = Math.max(1, Math.round(box.x + box.width / 2));
    const y = Math.max(1, Math.round(box.y + Math.min(box.height - 8, Math.max(24, box.height * 0.4))));
    await this.page.mouse.move(x, y);
    const delta = options.delta || 380;
    const steps = options.steps || 14;
    const pause = options.pause || 240;
    let metrics = { top: null, max: null };
    for (let step = 0; step < steps; step += 1) {
      await this.page.mouse.wheel(0, direction * delta);
      await sleep(pause, options.signal);
      metrics = await locator.evaluate((element) => ({
        top: element.scrollTop,
        max: Math.max(0, element.scrollHeight - element.clientHeight),
      }));
      if (direction > 0 ? metrics.top >= metrics.max - 2 : metrics.top <= 2) break;
    }
    if (direction > 0 && metrics.top < metrics.max - 2) {
      metrics = await locator.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        element.dispatchEvent(new Event('scroll', { bubbles: true }));
        return { top: element.scrollTop, max: Math.max(0, element.scrollHeight - element.clientHeight) };
      });
    } else if (direction < 0 && metrics.top > 2) {
      metrics = await locator.evaluate((element) => {
        element.scrollTop = 0;
        element.dispatchEvent(new Event('scroll', { bubbles: true }));
        return { top: element.scrollTop, max: Math.max(0, element.scrollHeight - element.clientHeight) };
      });
    }
    return metrics;
  }

  async prepare(options = {}) {
    await this.launch();
    let state = await this.extract();
    if (state.kind !== 'reading') return await this.describe();
    const articleScroll = await this._wheelPanel('.article-reader', 1, { delta: 180, steps: 30, pause: 180, signal: options.signal });
    await sleep(800, options.signal);
    state = await this.extract();
    if (state.kind !== 'reading') return await this.describe();
    if (state.hint && state.hint.includes('请先将原文阅读到底部')) {
      // Some pages need a second, slower pass to let the bottom sentinel fire.
      await this._wheelPanel('.article-reader', -1, { delta: 250, steps: 3, pause: 220, signal: options.signal });
      await this._wheelPanel('.article-reader', 1, { delta: 120, steps: 8, pause: 260, signal: options.signal });
      await sleep(800, options.signal);
    }
    const questionUp = await this._wheelPanel('.question-panel', -1, { delta: 1600, steps: 4, pause: 260, signal: options.signal });
    await sleep(350, options.signal);
    const questionDown = await this._wheelPanel('.question-panel', 1, { delta: 125, steps: 80, pause: 300, signal: options.signal });
    await sleep(1400, options.signal);
    state = await this.extract();
    if (state.kind !== 'reading') return await this.describe();
    let questionSweeps = 0;
    let questionPasses = 1;
    // Intersection-based progress can skip a short question during a fast wheel
    // burst. If progress is incomplete, visit each question's end sentinel more
    // slowly and then finish with a bottom pass before deciding it is not ready.
    const needsMoreQuestionViews = () => /请先将原文阅读到底部|剩余\s*\d+\s*题/.test(state.hint || '');
    while (needsMoreQuestionViews() && questionPasses < 3) {
      await this._wheelPanel('.question-panel', -1, { delta: 3000, steps: 3, pause: 280, signal: options.signal });
      await sleep(250, options.signal);
      const ends = this.page.locator('.question-block .read-check-end');
      const endCount = await ends.count();
      for (let i = 0; i < endCount && needsMoreQuestionViews(); i += 1) {
        await ends.nth(i).evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await sleep(520, options.signal);
        questionSweeps += 1;
        state = await this.extract();
        if (state.kind !== 'reading') return await this.describe();
      }
      if (needsMoreQuestionViews()) {
        await this._wheelPanel('.question-panel', 1, { delta: 160, steps: 30, pause: 260, signal: options.signal });
        await sleep(1200, options.signal);
        state = await this.extract();
      }
      questionPasses += 1;
    }
    if (state.kind !== 'reading') return await this.describe();
    // Only explicit signals count as readiness: either the page shows its
    // "ready to submit" prompt, or the server-side submit button is actually
    // enabled and the timer is readable. Missing text or an unreadable timer
    // must never be treated as permission to submit.
    const explicitReadyHint = /请在认真阅读答题后提交/.test(state.hint || '');
    const serverEnabled = state.submitDisabled === false && state.timerSeconds !== null;
    const viewingComplete = explicitReadyHint || serverEnabled;
    const timeKnown = state.timerSeconds !== null;
    const timeReady = timeKnown && state.timerSeconds >= MIN_SUBMIT_SECONDS;
    const fullyReady = viewingComplete && timeReady && state.submitDisabled === false;
    let status;
    let message;
    if (!viewingComplete) {
      status = 'not_ready';
      message = '尚未确认原文和每道题都已查看到底部；请查看 hint 与 scroll 诊断。';
    } else if (!timeKnown) {
      status = 'timer_unreadable';
      message = '阅读检查已完成，但无法读取计时，不能确认是否达到 2:00。';
    } else if (!timeReady) {
      status = 'waiting_for_timer';
      message = `阅读检查已完成；计时还需等待约 ${Math.max(0, MIN_SUBMIT_SECONDS - state.timerSeconds)} 秒。`;
    } else if (!fullyReady) {
      status = 'not_ready';
      message = '阅读检查与计时已满足，但提交按钮仍处于禁用状态；请稍后重试 prepare。';
    } else {
      status = 'ready_to_submit';
      message = '阅读检查、计时和提交按钮均已就绪，可以提交。';
    }
    const result = {
      ok: fullyReady,
      status,
      viewingComplete,
      timeReady,
      ...readingSummary(state),
      scroll: { article: articleScroll, questionUp, questionDown, questionPasses, questionSweeps },
      message,
    };
    return result;
  }

  async answer(answers, options = {}) {
    await this.launch();
    let state = await this.extract();
    if (state.kind === 'login') return await this.describe();
    if (state.kind === 'captcha') return await this.describe();
    if (state.kind !== 'reading') return await this.describe();
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
      return { ok: false, status: 'invalid_answers', message: 'answers 必须是以题号为键、选项字母或文本为值的对象。' };
    }
    if (Object.keys(answers).length === 0) {
      return { ok: false, status: 'invalid_answers', message: 'answers 为空，没有写入任何答案。请提供至少一个题号与答案。' };
    }
    const plan = [];
    const errors = [];
    for (const [rawId, rawValue] of Object.entries(answers)) {
      const id = clean(rawId).replace(/^题\s*/, '');
      const unit = state.units.find((candidate) => candidate.id === id || candidate.id.toLowerCase() === id.toLowerCase());
      if (!unit) {
        errors.push(`不存在的题号 ${rawId}`);
        continue;
      }
      if (typeof rawValue !== 'string') {
        errors.push(`${id} 的答案必须是字符串`);
        continue;
      }
      const option = resolveOption(unit, rawValue);
      if (!option) {
        errors.push(`${id} 无法匹配选项 ${JSON.stringify(rawValue)}；可选：${unit.options.map((item) => `${item.key}=${item.text}`).join(' / ')}`);
        continue;
      }
      plan.push({ unit, option });
    }
    if (errors.length > 0) {
      return { ok: false, status: 'invalid_answers', message: '答案未提交到页面，请修正后重试。', errors };
    }
    for (const { unit, option } of plan) {
      const block = this.page.locator('.question-block').nth(unit.blockIndex);
      if (unit.type === 'fill') {
        const value = unit.options.find((candidate) => candidate.key === option.key).rawValue;
        await block.locator('select').nth(unit.optionIndex).selectOption(value, { timeout: 10000 });
      } else {
        if (unit.selected === option.key) continue;
        const optionPosition = unit.options.findIndex((candidate) => candidate.key === option.key);
        await block.locator('.option-list .option-row').nth(optionPosition).click({ timeout: 10000 });
      }
      await sleep(90, options.signal);
    }
    await sleep(500, options.signal);
    state = await this.extract();
    if (state.kind !== 'reading') return await this.describe();
    const intended = new Map(plan.map(({ unit, option }) => [unit.id, option.key]));
    const unconfirmed = [];
    for (const [id, key] of intended) {
      const unit = state.units.find((candidate) => candidate.id === id);
      if (!unit || unit.selected !== key) unconfirmed.push(id);
    }
    return {
      ok: unconfirmed.length === 0,
      status: unconfirmed.length === 0 ? 'answers_recorded' : 'selection_unconfirmed',
      message: unconfirmed.length === 0 ? '所选答案已写入页面；尚未提交。' : '部分选项未确认，请检查状态后重试。',
      ...readingSummary(state),
      unconfirmed,
      recordedAnswers: Object.fromEntries(plan.map(({ unit, option }) => [unit.id, option.key])),
    };
  }

  async readResult() {
    return await this.page.evaluate(() => {
      const text = document.body ? document.body.innerText : '';
      const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
      const count = text.match(/共\s*(\d+)\s*题\s*[，,]\s*答对\s*(\d+)\s*题/);
      const accuracy = text.match(/正确率\s*[：:]\s*([0-9]+(?:\.[0-9]+)?)\s*%/);
      const date = text.match(/交卷时间\s*[：:]\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/);
      const params = new URLSearchParams(location.hash.split('?')[1] || '');
      const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
      const resultAt = lines.indexOf('阅读结果');
      const title = clean(document.querySelector('h1')?.innerText || lines[resultAt + 1] || '');
      if (!/\/pc\/read\/detail/.test(location.hash) && !count) return { kind: 'not_result', url: location.href };
      return {
        kind: 'result',
        url: location.href,
        title,
        resourceId: params.get('resource_id') || params.get('resources_id'),
        total: count ? Number(count[1]) : null,
        correct: count ? Number(count[2]) : null,
        accuracy: accuracy ? Number(accuracy[1]) : null,
        submittedAt: date ? date[1] : null,
        scoreText: count ? `${count[2]}/${count[1]}` : null,
      };
    });
  }

  async submit(options = {}, exec = {}) {
    const signal = exec.signal || options.signal;
    await this.launch();
    let state = await this.extract();
    if (state.kind !== 'reading') return await this.describe();
    const missing = state.units.filter((unit) => !unit.selected).map((unit) => unit.id);
    if (missing.length > 0) {
      return {
        ok: false,
        status: 'incomplete',
        message: '还有题目未作答，没有提交。',
        ...readingSummary(state),
        missing,
      };
    }
    let prepared = await this.prepare({ signal });
    if (!prepared.ok && prepared.status !== 'waiting_for_timer') {
      return { ok: false, status: 'not_ready', message: prepared.message || '提交按钮尚未解锁。', ...prepared };
    }
    state = await this.extract();
    if (state.kind !== 'reading') return await this.describe();
    if (state.timerSeconds === null) {
      return { ok: false, status: 'timer_unreadable', message: '无法读取计时，未点击提交。', ...readingSummary(state) };
    }
    const waitSeconds = MIN_SUBMIT_SECONDS - state.timerSeconds;
    if (waitSeconds > 0) {
      if (options.wait === false) {
        return {
          ok: true,
          status: 'waiting',
          waitSeconds,
          message: `计时未满 2:00，还需等待约 ${waitSeconds} 秒。`,
          ...readingSummary(state),
        };
      }
      await sleep((waitSeconds + 2) * 1000, signal);
      state = await this.extract();
      if (state.kind !== 'reading') return await this.describe();
      if (state.timerSeconds < MIN_SUBMIT_SECONDS) {
        await sleep((MIN_SUBMIT_SECONDS - state.timerSeconds + 1) * 1000, signal);
        state = await this.extract();
      }
    }
    if (state.submitDisabled) {
      prepared = await this.prepare({ signal });
      state = await this.extract();
      if (state.kind !== 'reading' || state.submitDisabled) {
        return { ok: false, status: 'not_ready', message: '提交按钮仍未解锁，未提交。', ...prepared };
      }
    }
    await this.page.locator('.submit-btn').click({ timeout: 10000 });
    const confirm = this.page.locator('.submit-confirm-btn');
    try {
      await confirm.waitFor({ state: 'visible', timeout: 8000 });
    } catch {
      return { ok: false, status: 'confirm_dialog_missing', message: '已点“提交”但没有看到确认按钮，未重复点击。请调用 status 检查页面。' };
    }
    await confirm.click({ timeout: 10000 });
    await this.page.waitForURL(/#\/pc\/read\/detail/, { timeout: 35000 }).catch(() => {});
    let result = { kind: 'pending' };
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(700, signal);
      result = await this.readResult();
      if (result.kind === 'result' && result.total !== null) break;
    }
    if (result.kind !== 'result') {
      return {
        ok: false,
        status: 'submission_unverified',
        message: '点击确认后尚未进入可识别的结果页。请不要重复提交，先调用 status 查看当前页面。',
        currentUrl: this.page.url(),
      };
    }
    this.lastResult = { ...result, recordedAt: new Date().toISOString() };
    await this.saveState();
    let listing = null;
    const listTarget = this.listUrl || (this.topic ? this.topicUrl() : null);
    if (listTarget) {
      try {
        await this.page.goto(listTarget, { waitUntil: 'domcontentloaded', timeout: 45000 });
        const after = await this.waitForKind(['list', 'captcha', 'login'], 30000);
        if (after.kind === 'list') {
          listing = {
            total: after.items.length,
            completed: after.items.filter((item) => item.completed).length,
            unfinished: after.items.filter((item) => !item.completed).length,
            nextUnfinished: after.items.find((item) => !item.completed) || null,
            allCompleted: after.items.every((item) => item.completed),
          };
        }
      } catch (error) {
        listing = { error: String(error && error.message || error) };
      }
    } else {
      listing = { error: 'topic_not_selected' };
    }
    return {
      ok: true,
      status: 'submitted',
      message: '已提交并核验到结果页。',
      result: {
        title: result.title,
        resourceId: result.resourceId,
        total: result.total,
        correct: result.correct,
        accuracy: result.accuracy,
        submittedAt: result.submittedAt,
        scoreText: result.scoreText,
        url: result.url,
      },
      topic: this.topic,
      listing,
    };
  }

  async status() {
    await this.loadState();
    if (!this.context || !this.page || this.page.isClosed()) {
      return {
        ok: true,
        status: 'idle',
        topic: this.topic,
        lastResult: this.lastResult,
        message: '插件浏览器尚未启动；调用 list 或 open 即可开始。',
      };
    }
    const state = await this.extract();
    if (state.kind === 'reading') {
      return { ok: true, status: 'reading', topic: this.topic, ...readingSummary(state) };
    }
    if (state.kind === 'list') return await this.describe();
    if (state.kind === 'captcha') return await this.describe();
    if (state.kind === 'login') return await this.describe();
    if (/\/pc\/read\/detail/.test(state.url || '')) {
      return { ok: true, status: 'result', topic: this.topic, result: await this.readResult() };
    }
    return await this.describe();
  }
}

export const _internal = { clean, word, resolveOption, readingSummary, publicQuestions, parseTopicFromUrl, defaultDataDir };
