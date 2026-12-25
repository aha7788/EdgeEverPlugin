// EdgeEver Task Auto Sorter — v1.0.0
// 单文件 ESM（无 import），适用于 EdgeEver 插件 API v2。
// 功能：
//   1. 勾选完成（[x]）时自动补完成日期，取消勾选时移除完成日期；
//   2. 同一连续任务列表内：未完成在前（保持原顺序）→ 已取消 → 已完成（按完成日期排序）；
//   3. 低功耗：默认只在笔记保存事件后防抖处理“这一篇”笔记；不做轮询；定时全库整理默认关闭。

export const DEFAULT_SETTINGS = {
  autoSort: true,
  autoFillCompletion: true,
  completionFormat: "dataview", // dataview | emoji
  doneOrder: "newest", // newest | oldest
  debounceMs: 2000,
  scheduleEnabled: false,
  scheduleCron: "0 9 * * *",
};

export const SCHEDULE_KEY = "workspace-sort";
export const COMMAND_SORT_CURRENT = "sort-current-note";
export const COMMAND_SORT_ALL = "sort-all-notes";

// 与官方 EdgeEver Tasks 插件兼容的任务行识别（支持缩进、引用块、有序/无序列表）
export const TASK_LINE_PATTERN = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([ xX/\-])\](\s*)(.*)$/u;
const TASK_HINT_PATTERN = /\[[ xX/\-]\]/u;
const UNORDERED_PREFIX_PATTERN = /[-*+]\s+\[$/u;

const DATE_TIME_TOKEN = "\\d{4}-\\d{2}-\\d{2}(?:[ T]\\d{2}:\\d{2})?";
const COMPLETION_DATAVIEW_RE = new RegExp(`[\\[(]\\s*completion::\\s*(${DATE_TIME_TOKEN})\\s*[\\])]`, "iu");
const COMPLETION_EMOJI_RE = new RegExp(`✅\\s*(${DATE_TIME_TOKEN})`, "u");
const BLOCK_LINK_RE = /(\s+\^[A-Za-z0-9-]+\s*)$/u;

export const localDateKey = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const normalizeCompletionKey = (raw) => {
  const value = raw.trim().replace(" ", "T");
  return value.length === 10 ? `${value}T00:00` : value;
};

export const getCompletionValue = (body) => {
  const dataview = body.match(COMPLETION_DATAVIEW_RE);
  if (dataview) return normalizeCompletionKey(dataview[1]);
  const emoji = body.match(COMPLETION_EMOJI_RE);
  if (emoji) return normalizeCompletionKey(emoji[1]);
  return "";
};

const hasCompletion = (body) => COMPLETION_DATAVIEW_RE.test(body) || COMPLETION_EMOJI_RE.test(body);

export const appendCompletion = (body, format, dateKey) => {
  const token = format === "emoji" ? `✅ ${dateKey}` : `[completion:: ${dateKey}]`;
  const trimmed = body.replace(/[ \t]+$/u, "");
  const link = trimmed.match(BLOCK_LINK_RE);
  if (link) {
    const core = trimmed.slice(0, trimmed.length - link[1].length).replace(/[ \t]+$/u, "");
    return `${core} ${token} ${link[1].trim()}`;
  }
  return trimmed ? `${trimmed} ${token}` : token;
};

export const stripCompletion = (body) => body
  .replace(/\s*[\[(]\s*completion::\s*\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?\s*[\])]/giu, "")
  .replace(/\s*✅\s*\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?/gu, "")
  .replace(/[ \t]+$/u, "");

export const normalizeTaskLine = (line, settings, today) => {
  const match = line.match(TASK_LINE_PATTERN);
  if (!match) return { line, changed: false, status: "", body: "" };
  const prefix = match[1];
  const status = match[2];
  const spacer = match[3];
  const body = match[4];
  if (!settings.autoFillCompletion) return { line, changed: false, status, body };
  const done = status === "x" || status === "X";
  const dated = hasCompletion(body);
  let nextBody = body;
  if (done && !dated) nextBody = appendCompletion(body, settings.completionFormat, today);
  else if (!done && dated) nextBody = stripCompletion(body);
  const changed = nextBody !== body;
  return {
    line: changed ? `${prefix}${status}]${spacer}${nextBody}` : line,
    changed,
    status,
    body: nextBody,
  };
};

const taskCategory = (status) => {
  if (status === "x" || status === "X") return 2; // 已完成
  if (status === "-") return 1; // 已取消
  return 0; // 未完成（[ ] 或 [/]）
};

export const compareTaskItems = (left, right, settings) => {
  const leftCategory = taskCategory(left.status);
  const rightCategory = taskCategory(right.status);
  if (leftCategory !== rightCategory) return leftCategory - rightCategory;
  if (leftCategory === 2) {
    const leftKey = getCompletionValue(left.body);
    const rightKey = getCompletionValue(right.body);
    if (leftKey !== rightKey) {
      if (!leftKey) return 1;
      if (!rightKey) return -1;
      return settings.doneOrder === "oldest"
        ? leftKey.localeCompare(rightKey)
        : rightKey.localeCompare(leftKey);
    }
  }
  return left.originalIndex - right.originalIndex;
};

const indentWidth = (line) => {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 4;
    else break;
  }
  return width;
};

// 跳过 YAML frontmatter、围栏代码块、HTML 注释与 Obsidian %% 注释，避免误改代码示例。
const computeSkipMask = (lines) => {
  const skip = new Array(lines.length).fill(false);
  let startIndex = 0;
  if (lines.length > 0 && /^---\s*$/u.test(lines[0])) {
    skip[0] = true;
    startIndex = lines.length;
    for (let index = 1; index < lines.length; index += 1) {
      skip[index] = true;
      if (/^(?:---|\.\.\.)\s*$/u.test(lines[index])) {
        startIndex = index + 1;
        break;
      }
    }
  }
  let fence = null;
  let htmlComment = false;
  let percentComment = false;
  for (let index = startIndex; index < lines.length; index += 1) {
    const line = lines[index];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/u);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (fence === marker) fence = null;
      else if (fence === null) fence = marker;
      skip[index] = true;
      continue;
    }
    if (fence !== null) {
      skip[index] = true;
      continue;
    }
    const htmlOpen = line.includes("<!--");
    const htmlClose = line.includes("-->");
    const percentTokens = (line.match(/%%/gu) ?? []).length;
    let lineSkip = htmlComment || percentComment;
    if (htmlOpen && htmlClose) lineSkip = true;
    else if (htmlOpen) {
      htmlComment = true;
      lineSkip = true;
    } else if (htmlComment && htmlClose) {
      htmlComment = false;
      lineSkip = true;
    }
    if (percentTokens >= 2) lineSkip = true;
    else if (percentTokens === 1) {
      percentComment = !percentComment;
      lineSkip = true;
    }
    skip[index] = lineSkip;
  }
  return skip;
};

/**
 * 对 Markdown 文本计算排序/补日期后的结果与最小范围 edits（UTF-16 半开区间）。
 * 纯函数、无副作用，便于单元测试。
 */
export const transformMarkdown = (markdown, settings = DEFAULT_SETTINGS, today = localDateKey()) => {
  if (typeof markdown !== "string" || !markdown || !TASK_HINT_PATTERN.test(markdown)) {
    return { markdown, edits: [], changed: false, taskCount: 0 };
  }
  const rawLines = markdown.split("\n");
  const lines = rawLines.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  const starts = new Array(rawLines.length);
  {
    let pos = 0;
    for (let index = 0; index < rawLines.length; index += 1) {
      starts[index] = pos;
      pos += rawLines[index].length + 1;
    }
  }
  const skip = computeSkipMask(lines);
  const edits = [];
  const pushLineEdit = (index, text) => {
    edits.push({ from: starts[index], to: starts[index] + rawLines[index].length, insert: text });
  };
  const pushRangeEdit = (fromIndex, toIndex, text) => {
    edits.push({ from: starts[fromIndex], to: starts[toIndex] + rawLines[toIndex].length, insert: text });
  };

  let taskCount = 0;
  let index = 0;
  const total = lines.length;
  while (index < total) {
    if (skip[index]) {
      index += 1;
      continue;
    }
    const line = lines[index];
    const match = line.match(TASK_LINE_PATTERN);
    if (!match) {
      index += 1;
      continue;
    }
    taskCount += 1;

    const baseIndent = indentWidth(line);
    const isBlockquote = /^\s*>/u.test(line);
    const canReorderStart = !isBlockquote && UNORDERED_PREFIX_PATTERN.test(match[1]);
    if (!canReorderStart) {
      const normalized = normalizeTaskLine(line, settings, today);
      if (normalized.changed) pushLineEdit(index, normalized.line);
      index += 1;
      continue;
    }

    // 收集同一缩进层级的连续任务列表项；更深缩进的行作为子内容跟随其父项一起移动
    const items = [];
    let cursor = index;
    while (cursor < total && !skip[cursor]) {
      const current = lines[cursor];
      if (!current.trim()) break;
      const currentMatch = current.match(TASK_LINE_PATTERN);
      if (!currentMatch || indentWidth(current) !== baseIndent) break;
      const normalized = normalizeTaskLine(current, settings, today);
      const item = {
        lineIndex: cursor,
        lines: [normalized.line],
        status: normalized.status,
        body: normalized.body,
        changed: normalized.changed,
        orderedMarker: !UNORDERED_PREFIX_PATTERN.test(currentMatch[1]) || /^\s*>/u.test(current),
        originalIndex: items.length,
      };
      cursor += 1;
      const continuationLines = [];
      while (cursor < total && !skip[cursor]) {
        const continuation = lines[cursor];
        if (!continuation.trim()) break;
        if (indentWidth(continuation) > baseIndent) {
          continuationLines.push(continuation);
          cursor += 1;
        } else {
          break;
        }
      }
      if (continuationLines.length > 0) {
        const continuationText = continuationLines.join("\n");
        if (TASK_HINT_PATTERN.test(continuationText)) {
          // 递归整理子层级里的任务块（子任务、嵌套列表）
          const nested = transformMarkdown(continuationText, settings, today);
          item.lines.push(...(nested.changed ? nested.markdown.split("\n") : continuationLines));
        } else {
          item.lines.push(...continuationLines);
        }
      }
      items.push(item);
    }

    const sortable = items.length >= 2 && items.every((item) => !item.orderedMarker);
    let blockChanged = items.some((item) => item.changed);
    let ordered = items;
    if (sortable) {
      ordered = items.slice().sort((left, right) => compareTaskItems(left, right, settings));
      if (ordered.some((item, position) => item !== items[position])) blockChanged = true;
    }

    if (blockChanged) {
      if (sortable) {
        const insert = ordered.map((item) => item.lines.join("\n")).join("\n");
        pushRangeEdit(index, cursor - 1, insert);
      } else {
        for (const item of items) {
          if (item.changed) pushLineEdit(item.lineIndex, item.lines[0]);
        }
      }
    }
    taskCount += items.length - 1;
    index = cursor;
  }

  if (edits.length === 0) return { markdown, edits, changed: false, taskCount };
  edits.sort((left, right) => left.from - right.from || left.to - right.to);
  const updated = edits.reduceRight(
    (value, edit) => `${value.slice(0, edit.from)}${edit.insert}${value.slice(edit.to)}`,
    markdown,
  );
  return { markdown: updated, edits, changed: updated !== markdown, taskCount };
};

const readSettingValue = async (context, key, fallback) => {
  try {
    const value = await context.settings.get(key);
    return value === null || value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
};

export const readSettings = async (context) => {
  const [autoSort, autoFillCompletion, completionFormat, doneOrder, debounceMs, scheduleEnabled, scheduleCron] = await Promise.all([
    readSettingValue(context, "auto-sort", DEFAULT_SETTINGS.autoSort),
    readSettingValue(context, "auto-fill-completion", DEFAULT_SETTINGS.autoFillCompletion),
    readSettingValue(context, "completion-format", DEFAULT_SETTINGS.completionFormat),
    readSettingValue(context, "done-order", DEFAULT_SETTINGS.doneOrder),
    readSettingValue(context, "debounce-ms", DEFAULT_SETTINGS.debounceMs),
    readSettingValue(context, "schedule-enabled", DEFAULT_SETTINGS.scheduleEnabled),
    readSettingValue(context, "schedule-cron", DEFAULT_SETTINGS.scheduleCron),
  ]);
  const numericDebounce = Number(debounceMs);
  return {
    autoSort: Boolean(autoSort),
    autoFillCompletion: Boolean(autoFillCompletion),
    completionFormat: completionFormat === "emoji" ? "emoji" : "dataview",
    doneOrder: doneOrder === "oldest" ? "oldest" : "newest",
    debounceMs: Number.isFinite(numericDebounce)
      ? Math.min(30000, Math.max(500, numericDebounce))
      : DEFAULT_SETTINGS.debounceMs,
    scheduleEnabled: Boolean(scheduleEnabled),
    scheduleCron: typeof scheduleCron === "string" && scheduleCron.trim()
      ? scheduleCron.trim()
      : DEFAULT_SETTINGS.scheduleCron,
  };
};

const getLiveDocument = async (context) => {
  try {
    if (typeof context.editor?.getDocument !== "function") return null;
    return await context.editor.getDocument();
  } catch {
    return null;
  }
};

const isConflictError = (error) => {
  if (!error) return false;
  if (typeof error === "object" && error.code === "NOTE_CONFLICT") return true;
  return error instanceof Error && /NOTE_CONFLICT|changed after the plugin read/i.test(error.message);
};

// 优先写入当前打开的实时编辑器（保留未保存草稿）；否则走带乐观锁的持久化写回。
const applyTransformToNote = async (context, note, settings, today) => {
  const live = await getLiveDocument(context);
  if (live && live.noteId === note.id) {
    const result = transformMarkdown(live.contentMarkdown ?? "", settings, today);
    if (!result.edits.length) return { changed: false, affected: 0 };
    await context.editor.editMarkdown(result.edits);
    return { changed: true, affected: result.taskCount };
  }
  let current = note;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = transformMarkdown(current.contentMarkdown ?? "", settings, today);
    if (!result.edits.length) return { changed: false, affected: 0 };
    try {
      await context.notes.editMarkdown(current.id, {
        expectedRevision: current.revision,
        expectedContentHash: current.contentHash,
        edits: result.edits,
      });
      return { changed: true, affected: result.taskCount };
    } catch (error) {
      if (!isConflictError(error) || attempt === 1) throw error;
      current = await context.notes.get(note.id);
    }
  }
  return { changed: false, affected: 0 };
};

const syncSchedule = async (context, settings) => {
  if (!context.schedules || typeof context.schedules.upsert !== "function") return;
  try {
    if (settings.scheduleEnabled) {
      await context.schedules.upsert({
        key: SCHEDULE_KEY,
        name: "整理全部笔记待办",
        commandId: COMMAND_SORT_ALL,
        cronExpression: settings.scheduleCron,
        missedRunPolicy: "skip",
        isEnabled: true,
      });
    } else if (typeof context.schedules.remove === "function") {
      let existing = [];
      if (typeof context.schedules.list === "function") {
        try {
          existing = await context.schedules.list();
        } catch {
          existing = [];
        }
      }
      if (existing.some((schedule) => schedule.key === SCHEDULE_KEY)) {
        await context.schedules.remove(SCHEDULE_KEY);
      }
    }
  } catch (error) {
    // Web 端或旧版宿主可能没有定时能力：静默降级，不影响手动命令与自动整理
    console.warn("[task-sorter] schedule sync skipped:", error?.message ?? error);
  }
};

export default {
  activate(context) {
    let settings = { ...DEFAULT_SETTINGS };
    let disposed = false;
    const pendingTimers = new Map();
    const disposers = [];
    let markReady;
    const ready = new Promise((resolve) => {
      markReady = resolve;
    });

    const notify = (message) => {
      try {
        context.ui?.showNotice?.(message);
      } catch {
        // ignore notice failures
      }
    };

    const sortCurrentNote = async () => {
      const live = await getLiveDocument(context);
      if (!live || !live.noteId) {
        notify("请先打开一篇 Markdown 笔记");
        return;
      }
      settings = await readSettings(context);
      const result = transformMarkdown(live.contentMarkdown ?? "", settings, localDateKey());
      if (!result.edits.length) {
        notify("当前笔记无需整理");
        return;
      }
      await context.editor.editMarkdown(result.edits);
      notify(`已整理 ${result.taskCount} 个待办任务`);
    };

    const sortAllNotes = async () => {
      settings = await readSettings(context);
      const today = localDateKey();
      const run = async () => {
        let offset = 0;
        let scanned = 0;
        let changedNotes = 0;
        let affectedTasks = 0;
        let failed = 0;
        do {
          const page = await context.notes.queryContent({
            hasTaskItems: true,
            sort: "updated-desc",
            limit: 100,
            offset,
          });
          for (const note of page.notes) {
            if (note.kind && note.kind !== "text") continue;
            scanned += 1;
            try {
              const applied = await applyTransformToNote(context, note, settings, today);
              if (applied.changed) {
                changedNotes += 1;
                affectedTasks += applied.affected;
              }
            } catch {
              failed += 1;
            }
            // 分批让出主线程，避免一次性扫描造成卡顿
            if (scanned % 5 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
          }
          if (page.nextOffset === null || page.nextOffset === undefined) break;
          offset = page.nextOffset;
        } while (!disposed);
        return { scanned, changedNotes, affectedTasks, failed };
      };
      const summary = typeof context.ui?.withProgress === "function"
        ? await context.ui.withProgress(
          { title: "整理全部笔记待办", message: "扫描含待办任务的笔记…" },
          run,
        )
        : await run();
      if (!disposed) {
        notify(
          `已扫描 ${summary.scanned} 篇，整理 ${summary.changedNotes} 篇（${summary.affectedTasks} 个任务）`
          + (summary.failed ? `，${summary.failed} 篇失败` : ""),
        );
      }
      return summary;
    };

    const processNoteById = async (noteId) => {
      if (disposed) return;
      settings = await readSettings(context);
      if (!settings.autoSort) return;
      const live = await getLiveDocument(context);
      if (live && live.noteId === noteId) {
        const result = transformMarkdown(live.contentMarkdown ?? "", settings, localDateKey());
        if (result.edits.length) await context.editor.editMarkdown(result.edits);
        return;
      }
      const note = await context.notes.get(noteId);
      if (!note || (note.kind && note.kind !== "text")) return;
      await applyTransformToNote(context, note, settings, localDateKey());
    };

    // 事件驱动 + 防抖：同一篇笔记短时间多次保存只整理一次；无待办线索的笔记直接跳过。
    const scheduleNoteSort = (note) => {
      if (disposed || !settings.autoSort || !note || !note.id) return;
      if (!TASK_HINT_PATTERN.test(note.contentMarkdown ?? "")) return;
      const existing = pendingTimers.get(note.id);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        pendingTimers.delete(note.id);
        void processNoteById(note.id).catch((error) => {
          if (!disposed) console.warn("[task-sorter] auto sort skipped:", error?.message ?? error);
        });
      }, settings.debounceMs);
      pendingTimers.set(note.id, timer);
    };

    if (context.commands && typeof context.commands.register === "function") {
      disposers.push(context.commands.register({
        id: COMMAND_SORT_CURRENT,
        title: "整理当前笔记待办",
        run: sortCurrentNote,
      }));
      disposers.push(context.commands.register({
        id: COMMAND_SORT_ALL,
        title: "整理全部笔记待办",
        run: sortAllNotes,
      }));
    }

    if (context.events && typeof context.events.on === "function") {
      disposers.push(context.events.on("note.updated", ({ note }) => {
        void ready.then(() => scheduleNoteSort(note));
      }));
      disposers.push(context.events.on("settings.changed", ({ key }) => {
        void (async () => {
          settings = await readSettings(context);
          if (!settings.autoSort) {
            for (const timer of pendingTimers.values()) clearTimeout(timer);
            pendingTimers.clear();
          }
          if (!key || key === "schedule-enabled" || key === "schedule-cron") {
            await syncSchedule(context, settings);
          }
        })();
      }));
    }

    // 初始化设置与定时任务（不扫描笔记，零额外启动开销）
    void (async () => {
      settings = await readSettings(context);
      markReady();
      if (!disposed) await syncSchedule(context, settings);
    })();

    return () => {
      disposed = true;
      for (const timer of pendingTimers.values()) clearTimeout(timer);
      pendingTimers.clear();
      for (const dispose of disposers.splice(0).reverse()) {
        try {
          dispose();
        } catch {
          // ignore disposer failures
        }
      }
    };
  },
};
