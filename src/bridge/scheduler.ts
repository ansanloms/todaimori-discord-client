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
import { resolveConversation } from "../settings/resolve.ts";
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
  isBusy(conversationId: string): boolean;
  sender: Sender;
  // channel を持つ定期実行の失敗を、その channel へ通知する。省くと通知しない。
  notify?: Notify;
  lookupPlace(channelId: string): Promise<PlaceLookup>;
  // 同じ一時的な会話に対する処理 (発火の流れと、idle の後の DELETE) を届いた順に 1 つずつ走らせる。
  queue: Pick<SerialQueue, "push">;
  // 会話 ID が定期実行の一時的な会話かを返す。
  isSchedulerConversation(id: string): boolean;
  // 既定は node:fs/promises の unlink。
  removeFile?(path: string): Promise<void>;
  logger: Logger;
  // system prompt のテンプレート変数。channel を持たない一時的な会話は forGuild、
  // channel を持つ一時的な会話と既存の会話への注入は forPlace を使う。
  templateVars: TemplateVars;
  // DELETE の打ち切り時間 (ミリ秒)。
  requestTimeoutMs?: number;
};

export type SchedulerBridge = {
  // 接続が成立するたびに呼ぶ。
  onOpen(): void;
  // 同期で返す。処理は裏で行い、例外は投げない。
  onEvent(event: ServerEvent): void;
};

type Trigger = "manual" | "schedule";

// 発火を受けて会話へ入力を送る。
// mode が ephemeral なら一時的な会話 (`<接頭辞>:sched:<名前>`) を作り直して送り、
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
    isBusy,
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
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  // 手元で持つ一時的な会話の実行の印。印が無ければ、実行中かどうかは isBusy が決める。
  // server は入力の送信から conversation.running を流すまでの順序を定めない。
  // isBusy だけだと、その間に来た次の発火が DELETE を呼び、始まった実行を消す。
  // - starting: 発火を受けて着手した。server はこの実行をまだ知らない。
  // - accepted: sender.send が ok を返した。server が実行を知っていて、conversation.idle まで続く。
  const phases = new Map<string, "starting" | "accepted">();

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

  // 実行が始まらなかった一時的な会話の後始末。印を消し、PUT が通っていたかもしれない会話を消す。
  // PUT が通ったかどうかを問わずに DELETE する。会話が無ければ 404 で成功になる。
  // DELETE が失敗しても error のログを出すだけで、やり直さない。
  const abandon = async (id: string): Promise<void> => {
    phases.delete(id);
    await deleteConversation(id);
  };

  // 送り先の channel を検査する。通れば場所を返す。通らなければ error のログを出して undefined を返す。
  const validatePlace = async (
    id: string,
    channelId: string,
    definition: SchedulerDefinition,
    trigger: Trigger,
  ): Promise<Place | undefined> => {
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
      return undefined;
    }
    if (lookup.kind === "missing") {
      logger.error(
        "定期実行の送り先の channel を取得できなかった。",
        attributes,
      );
      return undefined;
    }
    if (lookup.kind === "unsendable") {
      logger.error("定期実行の送り先の channel に投稿できない。", attributes);
      return undefined;
    }
    if (lookup.guildId !== guildId) {
      logger.error("定期実行の送り先が対象のギルドにない。", {
        ...attributes,
        "todaimori.discord.guild.id": lookup.guildId,
      });
      return undefined;
    }
    return lookup.place;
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

  // 一時的な会話への発火。着手の印 (starting) は呼び出し側が同期で付けてある。
  // 定義に channel があれば、検査を通った場所の変数を使い、失敗を channel へ通知する。
  const runTemporary = async (
    id: string,
    definition: SchedulerDefinition,
    text: string,
    trigger: Trigger,
  ): Promise<void> => {
    const attributes = {
      "todaimori.scheduler.id": schedulerId(definition.name),
      "todaimori.conversation.id": id,
      "todaimori.scheduler.trigger": trigger,
    };
    let place: Place | undefined;
    if (definition.channel !== undefined) {
      place = await validatePlace(id, definition.channel, definition, trigger);
      if (place === undefined) {
        phases.delete(id);
        return;
      }
    }
    const notifyFailure =
      place === undefined
        ? undefined
        : failureNotifier(id, definition, attributes);
    try {
      if (!(await deleteConversation(id))) {
        notifyFailure?.("process", "前回の会話を消せなかった。");
        phases.delete(id);
        return;
      }
      // channel を持たない一時的な会話は guild の変数だけを渡す。
      const config = pickConfig(
        definition,
        place === undefined
          ? await templateVars.forGuild()
          : await templateVars.forPlace(place),
      );
      if (config === undefined) {
        logger.error("定期実行の model または effort を決められなかった。", {
          "todaimori.scheduler.id": schedulerId(definition.name),
          "todaimori.conversation.id": id,
          "todaimori.scheduler.trigger": trigger,
        });
        notifyFailure?.("process", "model または effort を決められなかった。");
        phases.delete(id);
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
        notifyFailure?.("send", result.reason);
        await abandon(id);
        return;
      }
      // conversation.idle が send の完了より先に届くと、印は既に無い。作り直さない。
      if (phases.get(id) === "starting") {
        phases.set(id, "accepted");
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
    const attributes = {
      "todaimori.scheduler.id": schedulerId(definition.name),
      "todaimori.conversation.id": id,
      "todaimori.scheduler.trigger": trigger,
    };
    const place = await validatePlace(id, channelId, definition, trigger);
    if (place === undefined) {
      return;
    }
    const notifyFailure = failureNotifier(id, definition, attributes);
    try {
      // trigger は見ない。定期実行側の model・effort と schedulers/general.md も使わない。
      const resolved = resolveConversation(conversations(), place);
      const result = await sender.send({
        id,
        config: conversationConfig(
          resolved,
          await templateVars.forPlace(place),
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
    phases.delete(id);
    // 印に無い ID でも消す。再接続をまたいだ実行の後始末になる。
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
    // 消す条件は、イベントと手元の定義の once が両方 true のとき。送信の失敗や、実行中で飛ばす場合でも消す。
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

    const { channel } = definition;
    if (definition.mode === "ephemeral") {
      const id = `${idPrefix}:sched:${name}`;
      if (phases.has(id) || isBusy(id)) {
        logger.warn("前の実行が終わっていないので、定期実行を飛ばした。", {
          "todaimori.scheduler.id": schedulerId(name),
          "todaimori.conversation.id": id,
          "todaimori.scheduler.trigger": trigger,
        });
        return;
      }
      logger.info("定期実行の入力を送る。", {
        "todaimori.scheduler.id": schedulerId(name),
        "todaimori.conversation.id": id,
        "todaimori.scheduler.trigger": trigger,
        "todaimori.message.text_length": scheduler.input.length,
      });
      // 既知の制約: 再接続の直後、再現の conversation.running が届く前に発火が来ると、
      // 実行中の一時的な会話を消して作り直す。再現の終わりを示す印が無く、待つ時点を決められない。
      phases.set(id, "starting");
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

    // mode が conversation の定義は load が channel を保証する。
    if (channel === undefined) {
      logger.error("mode が conversation の定義に channel が無い。", {
        "todaimori.scheduler.id": schedulerId(name),
        "todaimori.scheduler.trigger": trigger,
      });
      return;
    }
    const id = `${idPrefix}:${channel}`;
    logger.info("定期実行の入力を既存の会話へ送る。", {
      "todaimori.scheduler.id": schedulerId(name),
      "todaimori.conversation.id": id,
      "todaimori.scheduler.trigger": trigger,
      "todaimori.message.text_length": scheduler.input.length,
    });
    background("定期実行の処理に失敗した。", () =>
      runInjection(id, channel, definition, scheduler.input, trigger),
    );
  };

  return {
    onOpen() {
      // accepted の印だけを消す。切断中の conversation.idle は再送されない。残すと以後の発火をすべて飛ばし続ける。
      // 再接続の後は、再現の conversation.running を受けた isBusy が判定を担う。
      // starting は残す。server がまだ知らない実行は再現の conversation.running に現れず、
      // 消すと次の発火を止めるものが無くなり、始まった実行を DELETE で消す。
      // 既知の制約: server が POST を受理してから 202 を読むまでの間に、実行の完了と再接続の両方が起きると、
      // accepted の印が次の再接続まで残る。この間隔は 202 の応答 1 回分で、実行の完了より短い。
      for (const [id, phase] of phases) {
        if (phase === "accepted") {
          phases.delete(id);
        }
      }
    },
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
