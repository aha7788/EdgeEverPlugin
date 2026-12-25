// 核心逻辑单元测试：node tests/test.mjs
import assert from "node:assert/strict";
import plugin, {
  DEFAULT_SETTINGS,
  appendCompletion,
  compareTaskItems,
  dedupeCompletion,
  getCompletionValue,
  localDateKey,
  normalizeTaskLine,
  stripCompletion,
  transformMarkdown,
} from "../main.js";

const S = { ...DEFAULT_SETTINGS };
const TODAY = "2026-12-25";

// 1. 基本排序：未完成在前、已取消居中、已完成按完成日期倒序（缺日期补当天并排最前）
{
  const md = [
    "# 待办",
    "",
    "- [x] 已完成旧任务 [completion:: 2026-12-20]",
    "- [ ] 未完成任务A",
    "- [x] 已完成无日期任务",
    "- [ ] 未完成任务B",
    "- [x] 已完成任务C [completion:: 2026-12-24]",
    "- [-] 已取消任务",
    "",
  ].join("\n");
  const result = transformMarkdown(md, S, TODAY);
  assert.equal(result.changed, true);
  assert.equal(result.taskCount, 6);
  assert.equal(result.markdown, [
    "# 待办",
    "",
    "- [ ] 未完成任务A",
    "- [ ] 未完成任务B",
    "- [-] 已取消任务",
    "- [x] 已完成无日期任务 [completion:: 2026-12-25]",
    "- [x] 已完成任务C [completion:: 2026-12-24]",
    "- [x] 已完成旧任务 [completion:: 2026-12-20]",
    "",
  ].join("\n"));
}

// 2. 幂等：第二次运行不应产生任何 edit
{
  const md = "- [x] a\n- [ ] b\n- [x] c [completion:: 2026-12-20]\n";
  const once = transformMarkdown(md, S, TODAY);
  const twice = transformMarkdown(once.markdown, S, TODAY);
  assert.equal(once.changed, true);
  assert.equal(twice.edits.length, 0);
}

// 3. 旧完成日期顺序：oldest 模式
{
  const md = "- [x] new [completion:: 2026-12-24]\n- [ ] open\n- [x] old [completion:: 2026-12-20]\n";
  const result = transformMarkdown(md, { ...S, doneOrder: "oldest" }, TODAY);
  assert.equal(result.markdown, "- [ ] open\n- [x] old [completion:: 2026-12-20]\n- [x] new [completion:: 2026-12-24]\n");
}

// 4. emoji 格式写入与解析
{
  assert.equal(
    transformMarkdown("- [ ] open\n- [x] done\n", { ...S, completionFormat: "emoji" }, TODAY).markdown,
    "- [ ] open\n- [x] done ✅ 2026-12-25\n",
  );
  assert.equal(getCompletionValue("x ✅ 2026-12-24"), "2026-12-24T00:00");
  assert.equal(getCompletionValue("x [completion:: 2026-12-24]"), "2026-12-24T00:00");
  assert.equal(getCompletionValue("x (completion:: 2026-12-24 10:30)"), "2026-12-24T10:30");
}

// 5. 取消勾选时移除完成日期
{
  const normalized = normalizeTaskLine("- [ ] reopened [completion:: 2026-12-20] tail", S, TODAY);
  assert.equal(normalized.line, "- [ ] reopened tail");
  assert.equal(stripCompletion("a [completion:: 2026-12-20] ✅ 2026-12-21"), "a");
}

// 6. 嵌套子任务随父项移动，同时子层级内部也会排序
{
  const md = [
    "- [ ] parent A",
    "  - [x] child A2",
    "  - [ ] child A1",
    "- [x] parent B [completion:: 2026-12-21]",
    "- [ ] parent C",
    "",
  ].join("\n");
  assert.equal(transformMarkdown(md, S, TODAY).markdown, [
    "- [ ] parent A",
    "  - [ ] child A1",
    "  - [x] child A2 [completion:: 2026-12-25]",
    "- [ ] parent C",
    "- [x] parent B [completion:: 2026-12-21]",
    "",
  ].join("\n"));
}

// 7. 代码块、内联代码、注释中的任务示例不被修改
{
  const md = [
    "```md",
    "- [x] inside fence",
    "- [ ] inside fence 2",
    "```",
    "<!-- - [x] hidden -->",
    "%% - [x] hidden %%",
    "- [ ] real open",
    "- [x] real done",
    "",
  ].join("\n");
  const result = transformMarkdown(md, S, TODAY);
  assert.match(result.markdown, /```md\n- \[x\] inside fence\n- \[ \] inside fence 2\n```/);
  assert.match(result.markdown, /<!-- - \[x\] hidden -->/);
  assert.match(result.markdown, /%% - \[x\] hidden %%/);
  assert.match(result.markdown, /- \[ \] real open\n- \[x\] real done \[completion:: 2026-12-25\]/);
}

// 8. 空白/非任务内容分隔的列表不跨段重排
{
  const md = [
    "- [ ] group one open",
    "",
    "- [x] group two done",
    "",
  ].join("\n");
  const result = transformMarkdown(md, S, TODAY);
  assert.equal(result.markdown, "- [ ] group one open\n\n- [x] group two done [completion:: 2026-12-25]\n");
}

// 9. 有序列表任务只补完成日期，不重排（避免编号错乱）
{
  const md = "1. [x] done one\n2. [ ] open two\n";
  assert.equal(transformMarkdown(md, S, TODAY).markdown, "1. [x] done one [completion:: 2026-12-25]\n2. [ ] open two\n");
}

// 10. blockquote 任务只补日期
{
  const md = "> - [x] quoted done\n> - [ ] quoted open\n";
  assert.equal(transformMarkdown(md, S, TODAY).markdown, "> - [x] quoted done [completion:: 2026-12-25]\n> - [ ] quoted open\n");
}

// 11. 关闭自动补日期时仍排序但不写日期
{
  const md = "- [x] done\n- [ ] open\n";
  assert.equal(transformMarkdown(md, { ...S, autoFillCompletion: false }, TODAY).markdown, "- [ ] open\n- [x] done\n");
}

// 12. block link 保留在行尾
{
  assert.equal(
    appendCompletion("finish release ^abc123", "dataview", "2026-12-25"),
    "finish release [completion:: 2026-12-25] ^abc123",
  );
}

// 13. edits 可直接按宿主规则应用，得到与 markdown 相同结果
{
  const md = "- [x] b [completion:: 2026-12-20]\n- [ ] a\n- [x] c\n";
  const result = transformMarkdown(md, S, TODAY);
  const applied = [...result.edits]
    .sort((l, r) => l.from - r.from || l.to - r.to)
    .reduceRight((value, edit) => `${value.slice(0, edit.from)}${edit.insert}${value.slice(edit.to)}`, md);
  assert.equal(applied, result.markdown);
}

// 14. 编辑器转义后的完成日期（\[completion:: ...\]）必须能识别，不能再次追加
{
  const md = "- [x] done \\[completion:: 2026-12-25\\]\n- [ ] open\n";
  const result = transformMarkdown(md, S, TODAY);
  assert.equal(result.changed, true); // 只排序，不新增日期
  assert.equal(result.markdown, "- [ ] open\n- [x] done \\[completion:: 2026-12-25\\]\n");
  assert.equal(getCompletionValue("done \\[completion:: 2026-12-24\\]"), "2026-12-24T00:00");
  // 再次执行保持幂等
  assert.equal(transformMarkdown(result.markdown, S, TODAY).edits.length, 0);
}

// 15. 重复的完成日期只保留第一个（修复旧版本循环写入的数据）
{
  const md = "- [x] task \\[due:: 2026-12-18 22:00\\] \\[completion:: 2026-12-25\\] \\[completion:: 2026-12-25\\] \\[completion:: 2026-12-25\\] [completion:: 2026-12-25]\n- [ ] open\n";
  const result = transformMarkdown(md, S, TODAY);
  assert.equal(
    result.markdown,
    "- [ ] open\n- [x] task \\[due:: 2026-12-18 22:00\\] \\[completion:: 2026-12-25\\]\n",
  );
  assert.equal(transformMarkdown(result.markdown, S, TODAY).edits.length, 0);
  // 保留第一个完成日期（即使日期较早）
  assert.equal(
    transformMarkdown("- [x] t [completion:: 2026-12-21] [completion:: 2026-12-25]\n", S, TODAY).markdown,
    "- [x] t [completion:: 2026-12-21]\n",
  );
  // emoji 重复同样清理
  assert.equal(dedupeCompletion("done ✅ 2026-12-20 ✅ 2026-12-25"), "done ✅ 2026-12-20");
  // 取消勾选时转义的完成日期也要被移除
  assert.equal(stripCompletion("reopened \\[completion:: 2026-12-25\\]"), "reopened");
  assert.equal(normalizeTaskLine("- [ ] reopened \\[completion:: 2026-12-25\\]", S, TODAY).line, "- [ ] reopened");
}

// 16. 宿主生命周期：勾选状态变化后自动整理（防抖）、普通编辑不触发、幂等无循环、不接触 schedules
{
  const store = new Map([["auto-fill-completion", true], ["completion-format", "dataview"], ["done-order", "newest"]]);
  const live = { noteId: "n1", contentMarkdown: "- [ ] task A\n- [x] task B \\[completion:: 2026-12-24\\]\n- [ ] task C\n" };
  const commands = new Map();
  const handlers = new Map();
  let editCalls = 0;
  const context = {
    settings: { get: async (key) => (store.has(key) ? store.get(key) : null) },
    commands: {
      register: (command) => {
        commands.set(command.id, command);
        return () => commands.delete(command.id);
      },
    },
    events: {
      on: (event, handler) => {
        handlers.set(event, handler);
        return () => handlers.delete(event);
      },
    },
    schedules: new Proxy({}, { get: () => { throw new Error("plugin must not use schedules"); } }),
    editor: {
      getDocument: async () => live,
      editMarkdown: async (edits) => {
        editCalls += 1;
        live.contentMarkdown = edits.reduceRight(
          (value, edit) => `${value.slice(0, edit.from)}${edit.insert}${value.slice(edit.to)}`,
          live.contentMarkdown,
        );
      },
    },
    notes: { queryContent: async () => ({ notes: [], totalCount: 0, nextOffset: null }) },
    ui: { showNotice: () => {} },
  };
  const deactivate = plugin.activate(context);
  assert.equal(typeof deactivate, "function");
  assert.equal(handlers.has("note.updated"), true);
  assert.deepEqual([...commands.keys()].sort(), ["sort-all-notes", "sort-current-note"]);

  const emitUpdated = (markdown) => {
    live.contentMarkdown = markdown;
    handlers.get("note.updated")({ note: { id: "n1", kind: "text", contentMarkdown: markdown } });
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // 模拟点击勾选 task A：状态序列变化 → 防抖后补日期并排序
  emitUpdated("- [x] task A\n- [x] task B \\[completion:: 2026-12-24\\]\n- [ ] task C\n");
  await wait(40);
  assert.equal(editCalls, 0, "debounced, not immediate");
  await wait(900);
  assert.equal(editCalls, 1);
  const today = localDateKey();
  assert.equal(
    live.contentMarkdown,
    `- [ ] task C\n- [x] task A [completion:: ${today}]\n- [x] task B \\[completion:: 2026-12-24\\]\n`,
  );

  // 编辑器保存整理结果（状态序列不变）→ 不再触发，避免循环
  emitUpdated(live.contentMarkdown);
  await wait(900);
  assert.equal(editCalls, 1);

  // 普通文字编辑（状态序列不变）不触发
  emitUpdated(`- [ ] task C\n- [x] task A [completion:: ${today}]\n- [x] task B \\[completion:: 2026-12-24\\] 补充说明\n`);
  await wait(900);
  assert.equal(editCalls, 1);

  // 取消勾选 task B → 自动移除完成日期并重排
  emitUpdated(`- [ ] task C\n- [x] task A [completion:: ${today}]\n- [ ] task B \\[completion:: 2026-12-24\\] 补充说明\n`);
  await wait(900);
  assert.equal(editCalls, 2);
  assert.equal(
    live.contentMarkdown,
    `- [ ] task C\n- [ ] task B 补充说明\n- [x] task A [completion:: ${today}]\n`,
  );

  // 手动命令仍可用且幂等
  await commands.get("sort-current-note").run();
  assert.equal(editCalls, 2);
  await commands.get("sort-all-notes").run();
  assert.equal(editCalls, 2);

  // 停用后挂起定时器被清理
  emitUpdated("- [x] pending\n- [ ] open\n");
  deactivate();
  await wait(900);
  assert.equal(editCalls, 2);
  assert.equal(commands.size, 0);
  assert.equal(handlers.size, 0);
}

console.log("All tests passed.");
