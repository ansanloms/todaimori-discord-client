import path from "node:path";
import { messageOf } from "../error-message.ts";
import { Checker } from "./checker.ts";
import { GENERAL_FILE_NAME, readMarkdown } from "./files.ts";
import type { Entry, Parsed } from "./files.ts";
import { checkModelEffortResolved, copyModelOptions } from "./modelOptions.ts";
import { MAX_ID_LENGTH, parseNamedFileName } from "./namedFileName.ts";
import { RUN_ID_LENGTH, schedulerConversationId } from "./schedulerId.ts";
import type {
  PermissionMode,
  SchedulerDefinition,
  SchedulerFileName,
  SchedulerGeneralSettings,
  Settings,
} from "./types.ts";

const SCHEDULER_GENERAL_KEYS = ["model", "effort", "permissionMode"] as const;
// 旧キー conversation は mode と channel に分かれた。未知のキーとは別の文面で知らせる。
const OLD_SCHEDULER_KEY = "conversation";
const SCHEDULER_KEYS = [
  "schedule",
  "once",
  "mode",
  "channel",
  "mention",
  "model",
  "effort",
  "permissionMode",
  "description",
] as const;

// schedulers/ のファイル名を解釈する。名前は最後の "." 以降で、不正なら投げる。
export function parseSchedulerFileName(
  fileName: string,
  idPrefix: string,
): SchedulerFileName {
  // 発火時の一時的な会話の ID は "<prefix>:sched:<runId>:<channel>:<名前>" になる。runId の長さは固定である。
  // channel は frontmatter を読むまで分からないので、ここでは空として下限を見る。channel を含めた検査は frontmatter の解釈で行う。
  return parseNamedFileName(fileName, (name) =>
    schedulerConversationId(
      idPrefix,
      "0".repeat(RUN_ID_LENGTH),
      undefined,
      name,
    ),
  );
}

export async function loadSchedulers(
  schedulersDir: string,
  entries: Entry[],
  idPrefix: string,
  errors: string[],
): Promise<Settings["schedulers"]> {
  let general: SchedulerGeneralSettings | null = null;
  const definitions = new Map<string, SchedulerDefinition>();

  for (const { fileName, filePath } of entries) {
    let parsedName: SchedulerFileName;
    try {
      parsedName = parseSchedulerFileName(fileName, idPrefix);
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

    if (parsedName.kind === "general") {
      const checker = new Checker(
        filePath,
        parsed.frontmatter,
        SCHEDULER_GENERAL_KEYS,
      );
      const settings: SchedulerGeneralSettings = {
        path: filePath,
        body: parsed.body,
      };
      const model = checker.string("model");
      const effort = checker.string("effort");
      const permissionMode = checker.permissionMode();
      copyModelOptions(settings, { model, effort, permissionMode });
      errors.push(...checker.problems);
      general = settings;
      continue;
    }

    // 旧キーは未知のキーの文面に混ぜず、置き換え先を示して 1 件だけ報告する。
    const { [OLD_SCHEDULER_KEY]: oldKey, ...restFrontmatter } =
      parsed.frontmatter;
    const checker = new Checker(filePath, restFrontmatter, SCHEDULER_KEYS);
    if (oldKey !== undefined) {
      checker.fail(
        `conversation は使えない。mode: conversation と channel に置き換える。`,
      );
    }
    const schedule = checker.requiredString("schedule");
    const once = checker.once();
    const mode = checker.mode();
    const channel = checker.channel();
    const mention = checker.mention(
      "mention はユーザ ID (数字だけの文字列) か false である必要がある。",
    );
    if (mention === true) {
      checker.fail(
        "mention に true は書けない。定期実行には発言者がいない。ユーザ ID か false を書く。",
      );
    }
    if (
      mode === "ephemeral" &&
      channel === undefined &&
      !checker.has("channel") &&
      typeof mention === "string"
    ) {
      checker.fail(
        "mention にユーザ ID を書くには channel が要る。channel を省いた定期実行は投稿しない。",
      );
    }
    const description = checker.description();
    let model: string | undefined;
    let effort: string | undefined;
    let permissionMode: PermissionMode | undefined;
    if (mode !== "conversation") {
      model = checker.string("model");
      effort = checker.string("effort");
      permissionMode = checker.permissionMode();
    }
    if (mode === "conversation") {
      // 会話の設定は conversations/ から決まるので、定期実行側の model・effort・permissionMode は効かない。
      if (channel === undefined && !checker.has("channel")) {
        checker.fail("mode: conversation では channel が必須である。");
      }
      for (const key of ["model", "effort", "permissionMode"]) {
        if (checker.has(key)) {
          checker.fail(
            `mode: conversation では ${key} を書けない。会話の設定は conversations/ で決まる。`,
          );
        }
      }
    }
    errors.push(...checker.problems);
    if (parsed.body === "") {
      errors.push(
        `${filePath}: 本文が空である。本文は server への input になる。`,
      );
    }

    const existing = definitions.get(parsedName.name);
    if (existing) {
      errors.push(
        `定期実行 ${parsedName.name} を指すファイルが重複している: ${existing.path}, ${filePath}`,
      );
      continue;
    }
    if (mode === undefined) {
      // mode の誤りは報告済み。mode に依る検査は飛ばす。
      continue;
    }
    if (mode === "ephemeral" && channel !== undefined) {
      const id = schedulerConversationId(
        idPrefix,
        "0".repeat(RUN_ID_LENGTH),
        channel,
        parsedName.name,
      );
      if (id.length > MAX_ID_LENGTH) {
        errors.push(
          `${filePath}: 名前と channel から作る ID ${id} が ${MAX_ID_LENGTH} 文字を超える。`,
        );
        continue;
      }
    }
    const definition: SchedulerDefinition = {
      name: parsedName.name,
      path: filePath,
      schedule: schedule ?? "",
      once,
      mode,
      body: parsed.body,
    };
    if (channel !== undefined) {
      definition.channel = channel;
    }
    if (typeof mention === "string" || mention === false) {
      definition.mention = mention;
    }
    if (description !== undefined) {
      definition.description = description;
    }
    copyModelOptions(definition, { model, effort, permissionMode });
    definitions.set(parsedName.name, definition);
  }

  // ephemeral の定期実行は一時的な会話を作るので、model と effort が要る。
  for (const settings of definitions.values()) {
    const filePath = settings.path;
    if (settings.mode !== "ephemeral") {
      continue;
    }
    checkModelEffortResolved(
      errors,
      filePath,
      settings,
      general,
      path.join(schedulersDir, GENERAL_FILE_NAME),
    );
  }

  return { general, definitions };
}
