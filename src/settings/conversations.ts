import { stat } from "node:fs/promises";
import path from "node:path";
import { messageOf } from "../error-message.ts";
import { Checker } from "./checker.ts";
import { DISCORD_ID_PATTERN } from "./discordId.ts";
import { EXTENSION, GENERAL_FILE_NAME, readMarkdown } from "./files.ts";
import type { Entry, Parsed } from "./files.ts";
import { copyModelOptions } from "./modelOptions.ts";
import type { ConversationFileName, ConversationSettings } from "./types.ts";

const THREAD_SUFFIX = ".thread";
const VC_FILE_NAME = "vc.md";

const CONVERSATION_KEYS = [
  "model",
  "effort",
  "permissionMode",
  "trigger",
  "mention",
  "general",
] as const;
// vc.md と個別ファイルだけが書ける音声のキー。
const VOICE_KEYS = ["autoJoin", "stt", "voicevox", "chat"] as const;

// conversations/ のファイル名を解釈する。label は読み捨て、最後の "." 以降を ID とする。
export function parseConversationFileName(
  fileName: string,
): ConversationFileName {
  if (fileName === GENERAL_FILE_NAME) {
    return { kind: "general" };
  }
  if (fileName === VC_FILE_NAME) {
    return { kind: "vc" };
  }

  let rest = fileName.slice(0, -EXTENSION.length);
  let kind: "channel" | "thread" = "channel";
  if (rest.endsWith(THREAD_SUFFIX) && rest.length > THREAD_SUFFIX.length) {
    rest = rest.slice(0, -THREAD_SUFFIX.length);
    kind = "thread";
  }

  const channelId = rest.slice(rest.lastIndexOf(".") + 1);
  if (!DISCORD_ID_PATTERN.test(channelId)) {
    return {
      kind: "skip",
      reason: `ファイル名 ${fileName} の ID "${channelId}" が数字だけではないので読み飛ばす。`,
    };
  }
  return { kind, channelId };
}

export async function warnLegacyVoiceDir(
  configDir: string,
  warnings: string[],
): Promise<void> {
  const legacyVoiceDir = path.join(configDir, "voices");

  // voices/ は読まない。残っていたら知らせる。
  try {
    if ((await stat(legacyVoiceDir)).isDirectory()) {
      warnings.push(
        `${legacyVoiceDir}: voices/ は読まない。音声の設定は conversations/ の vc.md と個別ファイルに移す。`,
      );
    }
  } catch {
    // 読めないなら無いものとして扱う。
  }
}

// entries が null なのは conversations/ を読めなかったときである。
export async function loadConversations(
  conversationsDir: string,
  entries: Entry[] | null,
  errors: string[],
  warnings: string[],
): Promise<{
  general: ConversationSettings | null;
  channels: Map<string, ConversationSettings>;
  threads: Map<string, ConversationSettings>;
  vc: ConversationSettings | null;
}> {
  let generalFound = false;
  let general: ConversationSettings | null = null;
  let vc: ConversationSettings | null = null;
  const channels = new Map<string, ConversationSettings>();
  const threads = new Map<string, ConversationSettings>();

  for (const { fileName, filePath } of entries ?? []) {
    const parsedName = parseConversationFileName(fileName);
    if (parsedName.kind === "skip") {
      warnings.push(`${filePath}: ${parsedName.reason}`);
      continue;
    }

    if (parsedName.kind === "general") {
      generalFound = true;
    }

    let parsed: Parsed;
    try {
      parsed = await readMarkdown(filePath);
    } catch (error) {
      errors.push(`${filePath}: ${messageOf(error)}`);
      continue;
    }

    // 音声のキーは vc.md と個別ファイルだけが書ける。general.md と thread のファイルでは未知のキーになる。
    const takesVoice =
      parsedName.kind === "vc" || parsedName.kind === "channel";
    const checker = new Checker(
      filePath,
      parsed.frontmatter,
      takesVoice ? [...CONVERSATION_KEYS, ...VOICE_KEYS] : CONVERSATION_KEYS,
    );
    const settings: ConversationSettings = {
      path: filePath,
      body: parsed.body,
    };
    const model = checker.string("model");
    const effort = checker.string("effort");
    const permissionMode = checker.permissionMode();
    const trigger = checker.trigger();
    const mention = checker.mention();
    // general.md ではキー自体が書けないので、値の型は見ずキーの有無だけを見る。
    const generalFlag =
      parsedName.kind === "general" ? undefined : checker.general();
    copyModelOptions(settings, { model, effort, permissionMode });
    if (trigger !== undefined) {
      settings.trigger = trigger;
    }
    if (mention !== undefined) {
      settings.mention = mention;
    }
    if (takesVoice) {
      const autoJoin = checker.autoJoin();
      const stt = checker.stt();
      const voicevox = checker.voicevox();
      const chat = checker.chat();
      if (autoJoin !== undefined) {
        settings.autoJoin = autoJoin;
      }
      if (stt !== undefined) {
        settings.stt = stt;
      }
      if (voicevox !== undefined) {
        settings.voicevox = voicevox;
      }
      if (chat !== undefined) {
        settings.chat = chat;
      }
    }
    errors.push(...checker.problems);
    if (parsedName.kind === "general") {
      if (parsed.frontmatter.general !== undefined) {
        errors.push(`${filePath}: general は general.md には書けない。`);
      }
    } else if (generalFlag !== undefined) {
      settings.general = generalFlag;
    }

    if (parsedName.kind === "general") {
      general = settings;
      continue;
    }
    if (parsedName.kind === "vc") {
      vc = settings;
      continue;
    }
    const target = parsedName.kind === "thread" ? threads : channels;
    const label = parsedName.kind === "thread" ? "スレッド" : "チャンネル";
    const existing = target.get(parsedName.channelId);
    if (existing) {
      errors.push(
        `${label} ${parsedName.channelId} を指すファイルが重複している: ${existing.path}, ${filePath}`,
      );
      continue;
    }
    target.set(parsedName.channelId, settings);
  }

  const generalPath = path.join(conversationsDir, GENERAL_FILE_NAME);
  if (!generalFound) {
    // ディレクトリを読めなかったときは、その旨を既に報告している。
    if (entries !== null) {
      errors.push(`${generalPath}: 必須のファイルが無い。`);
    }
  } else if (general !== null) {
    if (general.model === undefined) {
      errors.push(`${generalPath}: model は必須である。`);
    }
    if (general.effort === undefined) {
      errors.push(`${generalPath}: effort は必須である。`);
    }
  }

  return { general, channels, threads, vc };
}
