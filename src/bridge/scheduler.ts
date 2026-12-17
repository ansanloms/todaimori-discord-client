import { unlink } from "node:fs/promises";
import type { ServerEvent } from "../server/events.ts";
import type { PlaceLookup } from "../discord/place.ts";
import type { Place } from "../settings/resolve.ts";
import type { SerialQueue } from "../discord/queue.ts";
import type { TemplateVars } from "../discord/template-vars.ts";
import type { Logger } from "../logger.ts";
import type { Api } from "../server/api.ts";
import { DEFAULT_REQUEST_TIMEOUT_MS } from "../server/http.ts";
import type { SchedulerDefinition, Settings } from "../settings/load.ts";
import { resolveConversation, schedulerId } from "../settings/resolve.ts";
import {
  newRunId as defaultNewRunId,
  schedulerConversationId,
} from "../settings/schedulerId.ts";
import { conversationConfig, errorReason } from "./send.ts";
import {
  checkPlace,
  createDeleteConversation,
  resolveTemporaryConfig,
} from "./temporary.ts";
import type { Notify, SendRequest, SendResult, Sender } from "./send.ts";

export type SchedulerBridgeOptions = {
  api: Api;
  idPrefix: string;
  guildId: string;
  // 発火のたびに引く。ファイル監視の読み直しで差し替えた設定を、次の発火から効かせるため。
  schedulers: () => Settings["schedulers"];
  conversations: () => Settings["conversations"];
  sender: Sender;
  // 定期実行の応答の宛先にするユーザを会話ごとに覚える。省くと mention を付けない。
  speakers?: {
    register(conversationId: string, userId: string): string;
    cancel(correlationId: string): void;
  };
  // channel を持つ定期実行の失敗を、その channel へ通知する。省くと通知しない。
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
  // system prompt のテンプレート変数。channel を持たない一時的な会話は forGuild、
  // channel を持つ一時的な会話と既存の会話への注入は forPlace を使う。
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
// mode が ephemeral なら一時的な会話 (`<接頭辞>:sched:<runId>:<channel>:<名前>`) を実行ごとに作って送り、
// conversation なら channel の既存の会話へ入力を足す。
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
  // ログに出す、定期実行と会話を特定する attribute。
  const attributesOf = (
    id: string,
    name: string,
    trigger: Trigger,
  ): Record<string, string> => ({
    "todaimori.scheduler.id": schedulerId(idPrefix, name),
    "todaimori.conversation.id": id,
    "todaimori.scheduler.trigger": trigger,
  });
  const removeFile = options.removeFile ?? ((path: string) => unlink(path));
  const newRunId = options.newRunId ?? defaultNewRunId;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  // 一時的な会話の ID は実行ごとに一意なので、同じ名前の実行が重なりうる。
  // server には並行数の上限が無い。発火の間隔より長くかかる定義では、実行が積み上がる。
  // 会話は conversation.idle を受けた時点で DELETE する。
  // 取りこぼした idle の会話 (切断中・client の再起動・DELETE の失敗) は、server に残る。
  // server には保持期限も会話の一覧の API も無い。

  const deleteConversation = createDeleteConversation({
    api,
    logger,
    requestTimeoutMs,
  });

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
            "todaimori.scheduler.id": schedulerId(idPrefix, definition.name),
            "file.path": definition.path,
            err: error,
          },
        );
      }
    });
  };

  // 送り先の channel を検査する。通れば場所を返す。通らなければ error のログを出して undefined を返す。
  const validatePlace = async (
    id: string,
    channelId: string,
    definition: SchedulerDefinition,
    trigger: Trigger,
  ): Promise<Place | undefined> => {
    const attributes = attributesOf(id, definition.name, trigger);
    const check = await checkPlace(lookupPlace, guildId, channelId);
    if (check.kind === "ok") {
      return check.place;
    }
    if (check.kind === "error") {
      // 存在しない channel は null ではなく reject になる。
      logger.error("定期実行の送り先の channel を取得できなかった。", {
        ...attributes,
        err: check.error,
      });
    } else if (check.kind === "missing") {
      logger.error(
        "定期実行の送り先の channel を取得できなかった。",
        attributes,
      );
    } else if (check.kind === "unsendable") {
      logger.error("定期実行の送り先の channel に投稿できない。", attributes);
    } else {
      logger.error("定期実行の送り先が対象のギルドにない。", {
        ...attributes,
        "todaimori.discord.guild.id": check.guildId,
      });
    }
    return undefined;
  };

  // 宛先のユーザ ID があれば登録して correlationId を付けて送る。
  // 送信が失敗したとき、cancelOnFailure が true なら理由を問わず登録を取り除く。
  // false なら server が拒否したと確定したときだけ取り除く。通信の失敗では、server が受理しているかもしれず、宛先が無いと mention が付かない。
  const sendTo = async (
    request: SendRequest,
    userId: string | undefined,
    cancelOnFailure: boolean,
  ): Promise<SendResult> => {
    const { speakers } = options;
    if (userId === undefined || speakers === undefined) {
      return sender.send(request);
    }
    const correlationId = speakers.register(request.id, userId);
    const result = await sender.send({ ...request, correlationId });
    if (!result.ok && (cancelOnFailure || result.rejected === true)) {
      speakers.cancel(correlationId);
    }
    return result;
  };

  // 失敗の通知を作る。通知は送り先の channel に投稿できると分かった後の失敗に限る。
  const failureNotifier = (
    id: string,
    definition: SchedulerDefinition,
    attributes: Record<string, string>,
  ): ((stage: "send" | "process", cause: string) => void) => {
    return (stage, cause) => {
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
  };

  // 一時的な会話への発火。ID は新しく作ったものなので、既存の会話とは衝突しない。
  // 定義に channel があれば、検査を通った場所の変数を使い、失敗を channel へ通知する。
  const runTemporary = async (
    id: string,
    definition: SchedulerDefinition,
    text: string,
    trigger: Trigger,
  ): Promise<void> => {
    const attributes = attributesOf(id, definition.name, trigger);
    let place: Place | undefined;
    if (definition.channel !== undefined) {
      place = await validatePlace(id, definition.channel, definition, trigger);
      if (place === undefined) {
        return;
      }
    }
    const notifyFailure =
      place === undefined
        ? undefined
        : failureNotifier(id, definition, attributes);
    try {
      // channel を持たない一時的な会話は guild の変数だけを渡す。
      const vars =
        place === undefined
          ? await templateVars.forGuild()
          : await templateVars.forPlace(place);
      const config = resolveTemporaryConfig(
        definition,
        schedulers().general,
      )?.(vars);
      if (config === undefined) {
        logger.error(
          "定期実行の model または effort を決められなかった。",
          attributes,
        );
        notifyFailure?.("process", "model または effort を決められなかった。");
        // 実行が始まらなかった一時的な会話の後始末。PUT が通っていたかもしれない会話を消す。
        // PUT が通ったかどうかを問わずに DELETE する。会話が無ければ 404 で成功になる。
        // DELETE が失敗しても error のログを出すだけで、やり直さない。
        await deleteConversation(id);
        return;
      }
      const result = await sendTo(
        {
          id,
          config,
          text,
          context: {
            "todaimori.scheduler.id": schedulerId(idPrefix, definition.name),
            "todaimori.scheduler.trigger": trigger,
          },
        },
        typeof definition.mention === "string" ? definition.mention : undefined,
        true,
      );
      if (!result.ok) {
        // 実行が始まらないので idle は来ない。
        notifyFailure?.("send", result.reason);
        await deleteConversation(id);
        return;
      }
    } catch (error) {
      notifyFailure?.("process", errorReason(error));
      throw error;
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
    const attributes = attributesOf(id, definition.name, trigger);
    const place = await validatePlace(id, channelId, definition, trigger);
    if (place === undefined) {
      return;
    }
    const notifyFailure = failureNotifier(id, definition, attributes);
    try {
      // trigger は見ない。定期実行側の model・effort・permissionMode と schedulers/general.md も使わない。
      // mention だけは定期実行側の値が優先し、無ければ会話の値を使う。
      const resolved = resolveConversation(conversations(), place);
      const mention = definition.mention ?? resolved.mention;
      const result = await sendTo(
        {
          id,
          config: conversationConfig(
            resolved,
            await templateVars.forPlace(place),
          ),
          text,
          synthetic: true,
          context: {
            "todaimori.scheduler.id": schedulerId(idPrefix, definition.name),
            "todaimori.scheduler.trigger": trigger,
          },
        },
        typeof mention === "string" ? mention : undefined,
        false,
      );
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
        "todaimori.scheduler.id": schedulerId(idPrefix, name),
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
            "todaimori.scheduler.id": schedulerId(idPrefix, name),
            "todaimori.scheduler.trigger": trigger,
            "todaimori.scheduler.once": String(scheduler.once),
            "todaimori.scheduler.local_once": String(definition.once),
          },
        );
      }
    }

    logger.debug("定期実行の入力を受け取った。", {
      "todaimori.scheduler.id": schedulerId(idPrefix, name),
      "todaimori.scheduler.trigger": trigger,
      "todaimori.message.text": scheduler.input,
    });

    const { channel } = definition;
    if (definition.mode === "ephemeral") {
      // 同じ名前の実行が終わっていなくても飛ばさない。
      // 同じ名前の実行は並行して走りうるが、ID が実行ごとに一意なので、それぞれ別の会話になる。
      const id = schedulerConversationId(idPrefix, newRunId(), channel, name);
      logger.info("定期実行の入力を送る。", {
        "todaimori.scheduler.id": schedulerId(idPrefix, name),
        "todaimori.conversation.id": id,
        "todaimori.scheduler.trigger": trigger,
        "todaimori.message.text_length": scheduler.input.length,
      });
      queue.push(id, async () => {
        try {
          await runTemporary(id, definition, scheduler.input, trigger);
        } catch (error) {
          logger.error("定期実行の処理に失敗した。", {
            "todaimori.scheduler.id": schedulerId(idPrefix, name),
            "todaimori.conversation.id": id,
            err: error,
          });
          await deleteConversation(id);
        }
      });
      return;
    }

    // mode が conversation の定義は load が channel を保証する。
    if (channel === undefined) {
      logger.error("mode が conversation の定義に channel が無い。", {
        "todaimori.scheduler.id": schedulerId(idPrefix, name),
        "todaimori.scheduler.trigger": trigger,
      });
      return;
    }
    const id = `${idPrefix}:${channel}`;
    logger.info("定期実行の入力を既存の会話へ送る。", {
      "todaimori.scheduler.id": schedulerId(idPrefix, name),
      "todaimori.conversation.id": id,
      "todaimori.scheduler.trigger": trigger,
      "todaimori.message.text_length": scheduler.input.length,
    });
    background("定期実行の処理に失敗した。", () =>
      runInjection(id, channel, definition, scheduler.input, trigger),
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
