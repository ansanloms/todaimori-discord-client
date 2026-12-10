import { defaultChat, defaultStt, defaultVoicevox } from "./load.ts";
import type {
  ChatSettings,
  ConversationSettings,
  ExternalConversationSettings,
  GeneralConversationSettings,
  PermissionMode,
  Settings,
  SttSettings,
  VoicevoxSettings,
} from "./load.ts";

// discord.js の ChannelType.GuildVoice の値。settings/ は discord.js を import できないので数値で持ち、src/discord/place.test.ts が一致を確かめる。
export const GUILD_VOICE = 2;

export type Place =
  | { kind: "channel"; channelId: string; voice: boolean }
  | { kind: "thread"; threadId: string; parentId: string | null };

// thread かどうかと、thread の親、VC かどうかを channel から決める。発言と slash command で共有する規則である。
// channel が null・undefined (cache に無い) なら VC でない channel として扱う。
export function placeOf(
  channelId: string,
  channel:
    | { isThread(): boolean; parentId?: string | null; type: number }
    | null
    | undefined,
): Place {
  if (channel?.isThread()) {
    return {
      kind: "thread",
      threadId: channelId,
      parentId: channel.parentId ?? null,
    };
  }
  return {
    kind: "channel",
    channelId,
    voice: channel?.type === GUILD_VOICE,
  };
}

// 会話の送り先の ID。thread なら threadId、そうでなければ channelId。
export function placeTargetId(place: Place): string {
  return place.kind === "thread" ? place.threadId : place.channelId;
}

// thread の中で打った場合、channelId は thread の ID になる。
// thread は親 channel とは別の会話として扱うので、threadId を会話 ID に使う。
export function conversationId(idPrefix: string, place: Place): string {
  return `${idPrefix}:${placeTargetId(place)}`;
}

// server の scheduler の ID。会話の ID (<prefix>:<channelId>) と同じ接頭辞の形に揃える。
export function schedulerId(idPrefix: string, name: string): string {
  return `${idPrefix}:${name}`;
}

export type ResolvedConversation = {
  model: string;
  effort: string;
  trigger: "all" | "mention";
  // 返信の先頭に発話者への mention を付けるか。
  mention: boolean;
  // 個別ファイルが在れば individual、無ければ general。ログにだけ使い、server へは送らない。
  source: "general" | "individual";
  systemPrompt?: string;
  permissionMode?: PermissionMode;
};

// 場所に対応する個別ファイルを引く。thread は親の channel の thread 用ファイルだけを見る。
export function findOwn(
  conversations: Settings["conversations"],
  place: Place,
): ConversationSettings | undefined {
  if (place.kind === "channel") {
    return conversations.channels.get(place.channelId);
  }
  return place.parentId === null
    ? undefined
    : conversations.threads.get(place.parentId);
}

type MergedLayers = Pick<
  ResolvedConversation,
  "model" | "effort" | "systemPrompt" | "permissionMode"
>;

// general・上乗せの層・個別ファイルの model・effort・systemPrompt・permissionMode を合わせる。値は後ろの層を優先する。
function mergeLayers(
  general: GeneralConversationSettings,
  vc: ConversationSettings | null,
  own: ConversationSettings | undefined,
): MergedLayers {
  const resolved: MergedLayers = {
    model: own?.model ?? vc?.model ?? general.model,
    effort: own?.effort ?? vc?.effort ?? general.effort,
  };
  // body は読み込み時に trim 済みである。空でないものだけを空行でつなぐ。
  // general: false で外れるのは general.md の本文だけで、vc.md の本文は残る。
  const includeGeneral = own?.general ?? vc?.general ?? true;
  const systemPrompt = [
    includeGeneral ? general.body : "",
    vc?.body ?? "",
    own?.body ?? "",
  ]
    .filter((body) => body !== "")
    .join("\n\n");
  if (systemPrompt !== "") {
    resolved.systemPrompt = systemPrompt;
  }
  const permissionMode =
    own?.permissionMode ?? vc?.permissionMode ?? general.permissionMode;
  if (permissionMode !== undefined) {
    resolved.permissionMode = permissionMode;
  }
  return resolved;
}

// general・vc (VC の会話だけ)・個別ファイルを合わせた設定を返す。値は後ろの層を優先する。
export function resolveConversation(
  conversations: Settings["conversations"],
  place: Place,
): ResolvedConversation {
  const { general } = conversations;
  const vc = place.kind === "channel" && place.voice ? conversations.vc : null;
  const own = findOwn(conversations, place);

  return {
    ...mergeLayers(general, vc, own),
    trigger: own?.trigger ?? vc?.trigger ?? general.trigger ?? "mention",
    mention: own?.mention ?? vc?.mention ?? general.mention ?? true,
    source: own === undefined ? "general" : "individual",
  };
}

// general と external の個別ファイルを合わせた PUT 用の設定を返す。trigger・mention・source は Discord の発言の設定なので返さない。
export function resolveExternal(
  conversations: Settings["conversations"],
  own: ExternalConversationSettings,
): MergedLayers {
  return mergeLayers(conversations.general, null, own);
}

export type ResolvedVoice = {
  autoJoin: boolean;
  stt: SttSettings;
  voicevox: VoicevoxSettings;
  chat: ChatSettings;
};

// VC の音声の設定を、個別ファイル → vc.md → 既定の順に、項目単位で引いて返す。boilerplates は一覧ごと置き換える。
export function resolveVoice(
  conversations: Settings["conversations"],
  channelId: string,
): ResolvedVoice {
  const own = conversations.channels.get(channelId);
  const { vc } = conversations;
  const stt = defaultStt();
  const voicevox = defaultVoicevox();
  const chat = defaultChat();
  return {
    autoJoin: own?.autoJoin ?? vc?.autoJoin ?? false,
    stt: {
      language: own?.stt?.language ?? vc?.stt?.language ?? stt.language,
      segmentOverrunSec:
        own?.stt?.segmentOverrunSec ??
        vc?.stt?.segmentOverrunSec ??
        stt.segmentOverrunSec,
      boilerplates:
        own?.stt?.boilerplates ?? vc?.stt?.boilerplates ?? stt.boilerplates,
    },
    voicevox: {
      speaker:
        own?.voicevox?.speaker ?? vc?.voicevox?.speaker ?? voicevox.speaker,
      speedScale:
        own?.voicevox?.speedScale ??
        vc?.voicevox?.speedScale ??
        voicevox.speedScale,
      pitchScale:
        own?.voicevox?.pitchScale ??
        vc?.voicevox?.pitchScale ??
        voicevox.pitchScale,
      intonationScale:
        own?.voicevox?.intonationScale ??
        vc?.voicevox?.intonationScale ??
        voicevox.intonationScale,
    },
    chat: {
      transcript:
        own?.chat?.transcript ?? vc?.chat?.transcript ?? chat.transcript,
      response: own?.chat?.response ?? vc?.chat?.response ?? chat.response,
    },
  };
}

// general・vc・channels・threads のどれかが trigger: "all" を持つか。
export function usesTriggerAll(
  conversations: Settings["conversations"],
): boolean {
  return [
    conversations.general,
    ...(conversations.vc === null ? [] : [conversations.vc]),
    ...conversations.channels.values(),
    ...conversations.threads.values(),
  ].some((settings) => settings.trigger === "all");
}
