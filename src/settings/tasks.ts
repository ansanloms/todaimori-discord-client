import path from "node:path";
import { messageOf } from "../error-message.ts";
import { Checker } from "./checker.ts";
import { GENERAL_FILE_NAME, readMarkdown } from "./files.ts";
import type { Entry, Parsed } from "./files.ts";
import { checkModelEffortResolved, copyModelOptions } from "./modelOptions.ts";
import { parseNamedFileName } from "./namedFileName.ts";
import { RUN_ID_LENGTH } from "./schedulerId.ts";
import { taskConversationId } from "./taskId.ts";
import type {
  SchedulerFileName,
  Settings,
  TaskDefinition,
  TaskGeneralSettings,
} from "./types.ts";

// task の会話 ID に入る場所の ID の最大の桁数。Discord の ID は 10 進で最大 20 桁である。
const MAX_PLACE_ID_LENGTH = 20;

const TASK_GENERAL_KEYS = ["model", "effort", "permissionMode"] as const;
const TASK_KEYS = [...TASK_GENERAL_KEYS, "description"] as const;

// tasks/ のファイル名を解釈する。名前は最後の "." 以降で、不正なら投げる。
export function parseTaskFileName(
  fileName: string,
  idPrefix: string,
): SchedulerFileName {
  // 実行時の会話の ID は "<prefix>:task:<runId>:<場所の ID>:<名前>" になる。場所の ID は最大の桁数で見積もる。
  return parseNamedFileName(fileName, (name) =>
    taskConversationId(
      idPrefix,
      "0".repeat(RUN_ID_LENGTH),
      "0".repeat(MAX_PLACE_ID_LENGTH),
      name,
    ),
  );
}

export async function loadTasks(
  tasksDir: string,
  entries: Entry[],
  idPrefix: string,
  errors: string[],
): Promise<Settings["tasks"]> {
  let general: TaskGeneralSettings | null = null;
  const definitions = new Map<string, TaskDefinition>();

  for (const { fileName, filePath } of entries) {
    let parsedName: SchedulerFileName;
    try {
      parsedName = parseTaskFileName(fileName, idPrefix);
    } catch (error) {
      errors.push(`${filePath}: ${messageOf(error)}`);
      continue;
    }

    let parsed: Parsed;
    try {
      parsed = await readMarkdown(filePath);
    } catch (error) {
      errors.push(`${filePath}: ${messageOf(error)}`);
      continue;
    }

    // description は名前を持つ定義だけに書ける。
    const checker = new Checker(
      filePath,
      parsed.frontmatter,
      parsedName.kind === "general" ? TASK_GENERAL_KEYS : TASK_KEYS,
    );
    const model = checker.string("model");
    const effort = checker.string("effort");
    const permissionMode = checker.permissionMode();
    // general.md の description は未知のキーの誤りだけにするので、検査しない。
    const description =
      parsedName.kind === "general" ? undefined : checker.description();
    errors.push(...checker.problems);

    if (parsedName.kind === "general") {
      const settings: TaskGeneralSettings = {
        path: filePath,
        body: parsed.body,
      };
      copyModelOptions(settings, { model, effort, permissionMode });
      general = settings;
      continue;
    }

    if (parsed.body === "") {
      errors.push(`${filePath}: 本文が空である。本文は task の入力になる。`);
    }
    const existing = definitions.get(parsedName.name);
    if (existing) {
      errors.push(
        `task ${parsedName.name} を指すファイルが重複している: ${existing.path}, ${filePath}`,
      );
      continue;
    }
    const definition: TaskDefinition = {
      name: parsedName.name,
      path: filePath,
      body: parsed.body,
    };
    copyModelOptions(definition, { model, effort, permissionMode });
    if (description !== undefined) {
      definition.description = description;
    }
    definitions.set(parsedName.name, definition);
  }

  // task は一時的な会話を作るので、model と effort が要る。
  for (const settings of definitions.values()) {
    const filePath = settings.path;
    checkModelEffortResolved(
      errors,
      filePath,
      settings,
      general,
      path.join(tasksDir, GENERAL_FILE_NAME),
    );
  }

  return { general, definitions };
}
