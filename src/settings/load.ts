import path from "node:path";
import { loadConversations, warnLegacyVoiceDir } from "./conversations.ts";
import { listOptionalDir, listRequiredDir } from "./files.ts";
import { loadSchedulers } from "./schedulers.ts";
import { loadTasks } from "./tasks.ts";
import type { Settings } from "./types.ts";

export { parseConversationFileName } from "./conversations.ts";
export { parseSchedulerFileName } from "./schedulers.ts";
export { parseTaskFileName } from "./tasks.ts";
export {
  defaultChat,
  defaultStt,
  defaultVoicevox,
  definitionSummaries,
  PERMISSION_MODES,
} from "./types.ts";
export type {
  ChatSettings,
  ConversationFileName,
  ConversationSettings,
  DefinitionSummary,
  GeneralConversationSettings,
  PermissionMode,
  SchedulerDefinition,
  SchedulerFileName,
  SchedulerGeneralSettings,
  Settings,
  SttSettings,
  TaskDefinition,
  TaskGeneralSettings,
  VoicevoxSettings,
} from "./types.ts";

// 設定ディレクトリ (conversations/・schedulers/・tasks/) の md を読み込んで検査する。
// 不備は全件集めて 1 つの Error にまとめて投げる。状態は持たない。
export async function loadSettings(
  configDir: string,
  idPrefix: string,
): Promise<Settings> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const conversationsDir = path.join(configDir, "conversations");
  const schedulersDir = path.join(configDir, "schedulers");
  const tasksDir = path.join(configDir, "tasks");

  const conversationEntries = await listRequiredDir(conversationsDir, errors);
  // schedulers/ と tasks/ は存在しないときだけ無いものとして扱う。それ以外の失敗はエラーにする。
  const schedulerEntries = await listOptionalDir(schedulersDir, errors);
  const taskEntries = await listOptionalDir(tasksDir, errors);
  await warnLegacyVoiceDir(configDir, warnings);

  const { general, channels, threads, vc } = await loadConversations(
    conversationsDir,
    conversationEntries,
    errors,
    warnings,
  );
  const schedulers = await loadSchedulers(
    schedulersDir,
    schedulerEntries,
    idPrefix,
    errors,
  );
  const tasks = await loadTasks(tasksDir, taskEntries, idPrefix, errors);

  // model と effort が無ければ errors に積まれている。後ろの 2 つは型を絞るための検査である。
  if (
    errors.length > 0 ||
    general === null ||
    general.model === undefined ||
    general.effort === undefined
  ) {
    throw new Error(
      `設定ディレクトリ ${configDir} に不備がある。\n${errors.join("\n")}`,
    );
  }

  return {
    conversations: {
      general: { ...general, model: general.model, effort: general.effort },
      channels,
      threads,
      vc,
    },
    schedulers,
    tasks,
    warnings,
  };
}
