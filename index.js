import { ElangReading } from './lib/elang.js';

export const name = 'elang-reading';
export const inject = ['tools', 'skills'];

const DESCRIPTION = [
  '在 DeepSeek Harness 内，通过插件自带的独立无头浏览器操作浙江大学慧学外语（elang.zju.edu.cn）的「书海遨游」阅读练习。',
  '可以读取当前账号可见的阅读主题、列出篇目、打开未完成篇目、返回原文与题目、写入答案、滚动解锁并等待计时达到 2 分钟后提交，再核验得分。',
  '首次使用先调用 list（不带主题）：若返回 choose_topic，请让用户从 subjects 中选择主题，再调用 list 并传 subjectName（例如 {"action":"list","subjectName":"商业与经济"}）；之后会记住选择。也可直接调用 subjects 单独查看主题。',
  '打开篇目用 open，默认只打开当前主题第一篇未完成篇目；也可传 title 或 index。用 answer 写入答案后调用 submit。',
  'answer 的格式是以题号为键、选项字母或选项文本为值的对象，例如 {"1":"A","2":"B","7-1":"D"}。判断题通常 A=True、B=False；下拉填空题的共享选项在 fillOptionBanks 中，question.optionBank 是它的下标。',
  '若当前阅读页还有未提交的选择，list/open/subjects 默认返回 unsaved_answers 保护答案；只有用户明确同意放弃并传 discard:true 才会离开当前页。已完成篇目默认不重开，指定篇目并传 retake:true 才请求重做。',
  'submit 会先核对是否全部作答，再滚动原文与题目区解锁；若计时不足 2:00 会在调用内等待，所以一次 submit 可能耗时两三分钟。',
  '若状态为 captcha_required，用 read_image 查看 captchaImagePath，再调用 action="captcha" 传入 code。若登录已失效，用 action="login" 打开独立浏览器窗口，由用户本人完成统一身份认证。',
].join('\n');

const SKILL = `# 慧学外语阅读练习助手（DSH 原生版）

面向 https://elang.zju.edu.cn 的「书海遨游」阅读练习，由 DSH 插件 \`elang-reading\` 直接提供。插件使用独立的本地浏览器配置；每位使用者只登录并操作自己的账号。

## 何时使用

用户要求使用「慧学外语阅读练习助手」「zju-elang-reading」，或要求读取、完成慧学外语「书海遨游」的阅读篇目时使用。用户没有指定主题时，先列出主题并询问，不替用户猜测；用户说“完成 N 篇”时完成 N 篇即停止，不自行扩大范围。

## 工具与主题选择

使用 \`elang_reading\`：

1. **选择主题**：先调用 \`{"action":"list"}\`。首次使用若返回 \`choose_topic\`，把 \`subjects\` 中的主题名称展示给用户，由用户选择；收到选择后调用 \`{"action":"list","subjectName":"<完整主题名>"}\`。主题会记在本机专用数据目录中，之后直接 \`list\` 即可。也可以先用 \`{"action":"subjects"}\` 单独查看主题。
2. **查看篇目**：\`{"action":"list"}\` 返回当前主题的篇目、完成状态、完成数和未完成数。
3. **打开篇目**：\`{"action":"open"}\` 打开第一篇未完成篇目；也可传 \`title\`（完整或唯一片段）或 \`index\`（list 返回的列表序号）。返回原文 \`passage\`、\`instructions\`、\`questions\` 与 \`fillOptionBanks\`。
4. **作答**：自己阅读 \`passage\` 和 \`questions\` 后得出答案。判断题和普通选择题的选项在各题的 \`options\`；下拉填空题带 \`optionBank\`，指向顶层 \`fillOptionBanks\` 的公共选项组。调用 \`{"action":"answer","answers":{"1":"A","2":"B","7-1":"D"}}\`：键是题号 \`id\`，值可为选项字母或选项文本。工具会回读页面确认；不要提交自己没有依据的猜测。
5. **核验与提交**：\`{"action":"submit"}\` 检查无漏题，自动把原文滚到底、把题目区先上滚再下滚；不足 2:00 时在调用内等待，然后点击提交与确定，核验结果页并返回篇目名、得分、正确率、交卷日期及剩余未完成情况。无需另外调用 \`prepare\`，除非需要诊断提交为何未就绪。
6. **继续**：需要下一篇时再次 \`open\`。达到用户指定数量、当前主题全部完成，或用户要求停止时结束。

## 结果契约

每篇汇报：篇目名、\`resource_id\`、题量、答对数、正确率、交卷日期、是否提交成功。最终汇总已完成篇目，并明确说明列表中是否仍有未完成篇目、或是否已达到用户指定数量。

## 登录、验证码与失败处理

- 若 list/open/subjects 返回 \`login_required\`，调用 \`{"action":"login"}\`。这会在本机打开一个独立的可见 Edge/Chrome 窗口；账号、密码、短信验证码等必须由用户本人输入。请用户确认登录完成后，再调用 list。
- 若返回 \`captcha_required\`，用 \`read_image\` 查看 \`captchaImagePath\` 中图片的字符，再调用 \`{"action":"captcha","code":"...","discard":false}\`。连续两次无法识别时停下请用户手动处理；不要绕过验证。
- \`answer\` 返回 \`invalid_answers\` 时按 \`errors\` 修正，不要猜选项序号；返回 \`selection_unconfirmed\` 或 \`submit\` 返回 \`not_ready\` 时，先 \`status\` 或 \`prepare\` 核对页面，再决定下一步。
- \`prepare\` 的 \`ok\` 只有在“阅读检查完成、计时已知且不少于 2:00、提交按钮已启用”时才是 true。提示缺失、计时未知或按钮禁用都不是就绪。
- \`submit\` 返回 \`waiting\` 只会在显式传 \`wait:false\` 时出现；正常默认会自己等待。若返回 \`submission_unverified\`，不要重复提交，先 \`status\` 查看当前页面。
- 在已作答但未提交的阅读页上，\`list\`/\`open\`/\`subjects\` 返回 \`unsaved_answers\`（未作答则可能是 \`active_reading\`），不会静默离开；只有用户明确同意放弃当前作答时才传 \`discard:true\`。
- 已完成篇目不会默认重开；只有用户明确要求重做、并提供 \`title\` 或 \`index\` 时，才传 \`retake:true\`；站点是否允许重做由其决定。
- 不适用于听力、口语、写作类练习，也不处理需要用户本人身份确认的环节。页面结构、提交规则或计时规则可能被站点更新，遇到 \`unexpected_page\`/\`not_ready\` 应停下说明，不绕过站点限制。
`;

const ANSWER_SCHEMA = {
  type: 'object',
  description: '题号到答案的映射，例如 {"1":"A","2":"B","7-1":"D"}。值可为选项字母或选项文本。',
  additionalProperties: true,
};

const PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['status', 'subjects', 'list', 'open', 'answer', 'prepare', 'submit', 'captcha', 'login'],
      description: '要执行的操作。首次使用通常先调用 list；需要单独查看主题时用 subjects。',
    },
    subjectId: {
      type: 'string',
      description: '仅 list 使用：站点的主题编号。通常不必传；若要直接指定编号，请同时传 subjectName。',
    },
    subjectName: {
      type: 'string',
      description: '仅 list 使用：完整主题名称，例如“商业与经济”。只传 subjectName 时，插件会从当前账号可见的主题列表中选择并记住它。',
    },
    title: {
      type: 'string',
      description: '仅 open 使用：当前主题中的篇目标题（完整标题或唯一片段）；完整标题包含字母、空格和标点。',
    },
    index: {
      type: 'integer',
      description: '仅 open 使用：list 返回的列表序号，从 1 开始。',
    },
    answers: {
      ...ANSWER_SCHEMA,
      description: '仅 answer 使用。键为题目 id（如 "1"、"7-1"），值为选项 key（"A"…）或选项文本。判断题可用 True/False 或 A/B。',
    },
    code: {
      type: 'string',
      description: '仅 captcha 使用：验证码图片中的字符。',
    },
    wait: {
      type: 'boolean',
      description: '仅 submit 使用，默认 true：计时不足 2:00 时在调用内等待。传 false 则返回还需等待的秒数。',
    },
    discard: {
      type: 'boolean',
      description: '仅 list/open/subjects 使用，默认 false：当前阅读页未提交时先返回 unsaved_answers/active_reading 保护状态；只有明确传 true 才放弃当前页并离开。',
    },
    retake: {
      type: 'boolean',
      description: '仅 open 且指定 title/index 时可选，默认 false：明确允许打开列表中标记为已完成的篇目以请求重做；是否允许由站点决定。',
    },
  },
  required: ['action'],
  additionalProperties: false,
};

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    status: { type: 'string' },
    message: { type: 'string' },
  },
  additionalProperties: true,
};

const GUIDANCE = [
  '【慧学外语阅读练习助手】DSH 插件已提供 `elang_reading`，直接通过独立无头浏览器操作慧学外语「书海遨游」。',
  '首次使用：list（不带主题）→ 若 choose_topic，让用户从 subjects 选主题 → list({subjectName:"完整主题名"})。之后会记住主题。',
  '每篇流程：open → 阅读返回的 passage/questions（填空题看 fillOptionBanks）→ answer({"题号":"选项字母"}) → submit。用户说“完成 N 篇”就完成 N 篇为止。',
  '遇到 login_required 调 login，由用户本人在独立窗口登录；遇到 captcha_required 用 read_image 看 captchaImagePath 后传给 captcha。',
  '已作答未提交时不要用 list/open/subjects 离开；若返回 unsaved_answers，先 submit，除非用户明确同意放弃才可传 discard:true。',
].join('\n');

export function apply(ctx, config = {}) {
  const assistant = new ElangReading(config);
  ctx.effect(() => () => assistant.closeBrowser());

  ctx.tools.register({
    name: 'elang_reading',
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: OUTPUT_SCHEMA,
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
      },
    },
    timeoutMs: 420000,
    guidance: {
      section: 'tool:elang_reading',
      order: 'TOOLS_SDK',
      text: GUIDANCE,
    },
    isConcurrencySafe() {
      return false;
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: `慧学外语阅读 · ${args.action}`,
        kind: 'other',
        rawInput: args,
      };
    },
    async execute(args, exec) {
      const action = args && args.action;
      try {
        return await assistant.run(async () => {
          switch (action) {
            case 'status':
              return await assistant.status();
            case 'subjects':
              return await assistant.subjects({ discard: args.discard === true });
            case 'list':
              return await assistant.list({ subjectId: args.subjectId, subjectName: args.subjectName, discard: args.discard === true });
            case 'open':
              return await assistant.open({ title: args.title, index: args.index, discard: args.discard === true, retake: args.retake === true });
            case 'answer':
              return await assistant.answer(args.answers, { signal: exec.signal });
            case 'prepare':
              return await assistant.prepare({ signal: exec.signal });
            case 'submit':
              return await assistant.submit({ wait: args.wait !== false }, exec);
            case 'captcha':
              return await assistant.captcha(args.code);
            case 'login':
              return await assistant.login();
            default:
              return { ok: false, status: 'invalid_action', message: `不支持的 action：${String(action)}` };
          }
        });
      } catch (error) {
        return {
          ok: false,
          status: error && error.name === 'AbortError' ? 'cancelled' : 'error',
          message: String(error && error.message || error),
          errorName: error && error.name || 'Error',
        };
      }
    },
  });

  ctx.skills.register({
    name: 'zju-elang-reading',
    description: '在 DSH 内辅助完成浙江大学慧学外语「书海遨游」阅读练习：选择主题、读取篇目与原文、写入答案、解锁并提交、核验得分。',
    whenToUse: '当用户要求使用“慧学外语阅读练习助手”或 zju-elang-reading，或要求读取、完成慧学外语书海遨游阅读篇目时。',
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'runtime',
    provider: 'dsh-elang-reading',
    content: SKILL,
  });
}
