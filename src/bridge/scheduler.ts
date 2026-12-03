import { unlink } from "node:fs/promises";
import type { ServerEvent } from "../server/events.ts";
import type { PlaceLookup } from "../discord/place.ts";
import type { SerialQueue } from "../discord/queue.ts";
import type { TemplateVars } from "../discord/template-vars.ts";
import type { Logger } from "../logger.ts";
import type { Api } from "../server/api.ts";
import { DEFAULT_REQUEST_TIMEOUT_MS } from "../server/http.ts";
import type { SchedulerDefinition, Settings } from "../settings/load.ts";
import { resolveConversation } from "../settings/resolve.ts";
import {
  newRunId as defaultNewRunId,
  schedulerConversationId,
} from "../settings/schedulerId.ts";
import { replaceTemplateVariables } from "../settings/template.ts";
import { conversationConfig, errorReason } from "./send.ts";
import type { ConversationConfig, Notify, Sender } from "./send.ts";

export type SchedulerBridgeOptions = {
  api: Api;
  idPrefix: string;
  guildId: string;
  // 発火のたびに引く。reload で差し替えた設定を、次の発火から効かせるため。
  schedulers: () => Settings["schedulers"];
  conversations: () => Settings["conversations"];
  sender: Sender;
  // 既存の会話への注入の失敗を channel へ通知する。省くと通知しない。
  notify?: Notify;
  lookupPlace(channelId: string): Promise<PlaceLookup>;
  // 同じ一時的な会話に対する処理 (発火の流れと、idle の後の DELETE) を届いた順に 1 つずつ走らせる。
  queue: Pick<SerialQueue, "push">;
  // 会話 ID が定期実行の一時的な会話かを返す。
  isSchedulerConversation(id: string): boolean;
  // 既定は node:fs/promises の unlink。
  removeFile?(path: string): Promise<void>;
  // 一時的な会話の実行 ID。既定は crypto.randomUUID()。
  newRunId?(): string;
  logger: Logger;
  // system prompt のテンプレート変数。一時的な会話は forGuild、既存の会話への注入は forPlace を使う。
  templateVars: TemplateVars;
  // DELETE の打ち切り時間 (ミリ秒)。
  requestTimeoutMs?: number;
};

export type SchedulerBridge = {
  // 同期で返す。処理は裏で行い、例外は投げない。
  onEvent(event: ServerEvent): void;
};

type Trigger = "manual" | "schedule";

// 発火を受けて会話へ入力を送る。
// 定義に conversation が無ければ一時的な会話 (`<接頭辞>:sched:<runId>:<名前>`) を実行ごとに作って送り、
// 有るなら既存の会話へ入力を足す。
export function createSchedulerBridge(
  options: SchedulerBridgeOptions,
): SchedulerBridge {
  const {
    api,
    idPrefix,
    guildId,
    schedulers,
    conversations,
    sender,
    lookupPlace,
    queue,
    isSchedulerConversation,
    logger,
    templateVars,
  } = options;
  // server が持つ定期実行の ID。
  const schedulerId = (name: string): string => `${idPrefix}:${name}`;
  const removeFile = options.removeFile ?? ((path: string) => unlink(path));
  const newRunId = options.newRunId ?? defaultNewRunId;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  // 一時的な会話の ID は実行ごとに一意なので、同じ名前の実行が重なりうる。
  // server には並行数の上限が無い。発火の間隔より長くかかる定義では、実行が積み上がる。
  // 会話は conversation.idle を受けた時点で DELETE する。
  // 取りこぼした idle の会話 (切断中・client の再起動・DELETE の失敗) は、server に残る。
  // server には保持期限も会話の一覧の API も無い。

  // DELETE して成功 (204・404) なら true。それ以外と例外は error のログを出して false。
  const deleteConversation = async (id: string): Promise<boolean> => {
    try {
      const res = await api.conversations[":id"].$delete(
        { param: { id } },
        { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
      );
      if (res.status === 204 || res.status === 404) {
        return true;
      }
      logger.error("一時的な会話の削除に失敗した。", {
        "todaimori.conversation.id": id,
        "http.response.status_code": res.status,
      });
    } catch (error) {
      logger.error("一時的な会話の削除に失敗した。", {
        "todaimori.conversation.id": id,
        err: error,
      });
    }
    return false;
  };

  // 裏の処理を走らせる。例外は外へ出さない。
  const background = (label: string, task: () => Promise<void>): void => {
    task().catch((error: unknown) => {
      logger.error(label, { err: error });
    });
  };

  const removeOnceFile = (definition: SchedulerDefinition): void => {
    background("定期実行の定義ファイルの削除に失敗した。", async () => {
      try {
        await removeFile(definition.path);
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === "ENOENT") {
          return;
        }
        logger.error(
          "once の定義ファイルを削除できなかった。ファイルが残るので、次の読み直しで登録し直される。",
          {
            "todaimori.scheduler.id": schedulerId(definition.name),
            "file.path": definition.path,
            err: error,
          },
        );
      }
    });
  };

  const pickConfig = (
    definition: SchedulerDefinition,
    vars: Record<string, string>,
  ): ConversationConfig | undefined => {
    const general = schedulers().general;
    const model = definition.model ?? general?.model;
    const effort = definition.effort ?? general?.effort;
    if (model === undefined || effort === undefined) {
      return undefined;
    }
    const config: ConversationConfig = { model, effort };
    if (general !== null && general.body !== "") {
      config.systemPrompt = replaceTemplateVariables(general.body, vars);
    }
    return config;
  };

  // 実行が始まらなかった一時的な会話の後始末。PUT が通っていたかもしれない会話を消す。
  // PUT が通ったかどうかを問わずに DELETE する。会話が無ければ 404 で成功になる。
  // DELETE が失敗しても error のログを出すだけで、やり直さない。
  const abandon = async (id: string): Promise<void> => {
    await deleteConversation(id);
  };

  // 一時的な会話への発火。ID は新しく作ったものなので、既存の会話とは衝突しない。
  const runTemporary = async (
    id: string,
    definition: SchedulerDefinition,
    text: string,
    trigger: Trigger,
  ): Promise<void> => {
    // 一時的な会話は送り先の channel を持たないので、guild の変数だけを渡す。
    const config = pickConfig(definition, await templateVars.forGuild());
    if (config === undefined) {
      logger.error("定期実行の model または effort を決められなかった。", {
        "todaimori.scheduler.id": schedulerId(definition.name),
        "todaimori.conversation.id": id,
        "todaimori.scheduler.trigger": trigger,
      });
      await abandon(id);
      return;
    }
    const result = await sender.send({
      id,
      config,
      text,
      context: {
        "todaimori.scheduler.id": schedulerId(definition.name),
        "todaimori.scheduler.trigger": trigger,
      },
    });
    if (!result.ok) {
      // 実行が始まらないので idle は来ない。
      await abandon(id);
      return;
    }
  };

  // 既存の会話への入力。server が実行中の入力を待たせるので、飛ばす判定はしない。
  const runInjection = async (
    id: string,
    channelId: string,
    definition: SchedulerDefinition,
    text: string,
    trigger: Trigger,
  ): Promise<void> => {
    const attributes = {
      "todaimori.scheduler.id": schedulerId(definition.name),
      "todaimori.conversation.id": id,
      "todaimori.scheduler.trigger": trigger,
    };
    let lookup: PlaceLookup;
    try {
      lookup = await lookupPlace(channelId);
    } catch (error) {
      // 存在しない channel は null ではなく reject になる。
      logger.error("定期実行の送り先の channel を取得できなかった。", {
        ...attributes,
        err: error,
      });
      return;
    }
    if (lookup.kind === "missing") {
      logger.error(
        "定期実行の送り先の channel を取得できなかった。",
        attributes,
      );
      return;
    }
    if (lookup.kind === "unsendable") {
      logger.error("定期実行の送り先の channel に投稿できない。", attributes);
      return;
    }
    if (lookup.guildId !== guildId) {
      logger.error("定期実行の送り先が対象のギルドにない。", {
        "todaimori.scheduler.id": schedulerId(definition.name),
        "todaimori.conversation.id": id,
        "todaimori.scheduler.trigger": trigger,
        "todaimori.discord.guild.id": lookup.guildId,
      });
      return;
    }
    // 通知は送り先の channel に投稿できると分かった後の失敗に限る。
    const notifyFailure = (stage: "send" | "process", cause: string): void => {
      try {
        options.notify?.(id, {
          kind: "scheduler-failure",
          name: definition.name,
          stage,
          cause,
        });
      } catch (error) {
        logger.warn("失敗の通知に失敗した。", { ...attributes, err: error });
      }
    };
    try {
      // trigger は見ない。定期実行側の model・effort と schedulers/general.md も使わない。
      const resolved = resolveConversation(conversations(), lookup.place);
      const result = await sender.send({
        id,
        config: conversationConfig(
          resolved,
          await templateVars.forPlace(lookup.place),
        ),
        text,
        context: {
          "todaimori.scheduler.id": schedulerId(definition.name),
          "todaimori.scheduler.trigger": trigger,
        },
      });
      if (!result.ok) {
        notifyFailure("send", result.reason);
      }
    } catch (error) {
      logger.error("定期実行の処理に失敗した。", {
        ...attributes,
        err: error,
      });
      notifyFailure("process", errorReason(error));
    }
  };

  const onIdle = (id: string): void => {
    if (!isSchedulerConversation(id)) {
      return;
    }
    // idle を受けた時点で消す。旧形式の ID の残骸も、idle が来れば消す。
    queue.push(id, async () => {
      await deleteConversation(id);
    });
  };

  const onTriggered = (
    event: Extract<ServerEvent, { type: "scheduler.triggered" }>,
  ): void => {
    const { scheduler, trigger } = event;
    const head = `${idPrefix}:`;
    if (!scheduler.id.startsWith(head)) {
      logger.debug("ほかの client の定期実行を無視した。", {
        "todaimori.scheduler.id": scheduler.id,
        "todaimori.scheduler.trigger": trigger,
      });
      return;
    }
    const name = scheduler.id.slice(head.length);
    const definition = schedulers().definitions.get(name);
    if (definition === undefined) {
      logger.warn("定義に無い定期実行の発火を無視した。", {
        "todaimori.scheduler.id": schedulerId(name),
        "todaimori.scheduler.trigger": trigger,
      });
      return;
    }

    // server は schedule の発火の時点で once の定義を消している。md も揃えて消す。
    // 消す条件は、イベントと手元の定義の once が両方 true のとき。送信の失敗でも消す。
    // manual では server に定義が残るので消さない。
    // server と手元で once が食い違うときは、server の定義が残るので消さない。
    if (trigger === "schedule") {
      if (scheduler.once && definition.once) {
        removeOnceFile(definition);
      } else if (scheduler.once !== definition.once) {
        logger.warn(
          "once が server と手元の定義で食い違うので、定義ファイルを消さなかった。",
          {
            "todaimori.scheduler.id": schedulerId(name),
            "todaimori.scheduler.trigger": trigger,
            "todaimori.scheduler.once": String(scheduler.once),
            "todaimori.scheduler.local_once": String(definition.once),
          },
        );
      }
    }

    logger.debug("定期実行の入力を受け取った。", {
      "todaimori.scheduler.id": schedulerId(name),
      "todaimori.scheduler.trigger": trigger,
      "todaimori.message.text": scheduler.input,
    });

    const { conversation } = definition;
    if (conversation === undefined) {
      // 同じ名前の実行が終わっていなくても飛ばさない。同じ名前の実行は並行して走りうるが、ID が実行ごとに一意なので、それぞれ別の会話になる。
      const id = schedulerConversationId(idPrefix, newRunId(), name);
      logger.info("定期実行の入力を送る。", {
        "todaimori.scheduler.id": schedulerId(name),
        "todaimori.conversation.id": id,
        "todaimori.scheduler.trigger": trigger,
        "todaimori.message.text_length": scheduler.input.length,
      });
      queue.push(id, async () => {
        try {
          await runTemporary(id, definition, scheduler.input, trigger);
        } catch (error) {
          logger.error("定期実行の処理に失敗した。", {
            "todaimori.scheduler.id": schedulerId(name),
            "todaimori.conversation.id": id,
            err: error,
          });
          await abandon(id);
        }
      });
      return;
    }

    const id = `${idPrefix}:${conversation}`;
    logger.info("定期実行の入力を既存の会話へ送る。", {
      "todaimori.scheduler.id": schedulerId(name),
      "todaimori.conversation.id": id,
      "todaimori.scheduler.trigger": trigger,
      "todaimori.message.text_length": scheduler.input.length,
    });
    background("定期実行の処理に失敗した。", () =>
      runInjection(id, conversation, definition, scheduler.input, trigger),
    );
  };

  return {
    onEvent(event) {
      try {
        if (event.type === "conversation.idle") {
          onIdle(event.conversation.id);
        } else if (event.type === "scheduler.triggered") {
          onTriggered(event);
        }
      } catch (error) {
        logger.error("定期実行のイベントの処理に失敗した。", {
          err: error,
          "todaimori.event.type": event.type,
        });
      }
    },
  };
}
