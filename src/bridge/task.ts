import type { ServerEvent } from "../server/events.ts";
import type { PlaceLookup } from "../discord/place.ts";
import type { SerialQueue } from "../discord/queue.ts";
import type { TemplateVars } from "../discord/template-vars.ts";
import type { Logger } from "../logger.ts";
import type { Api } from "../server/api.ts";
import { DEFAULT_REQUEST_TIMEOUT_MS } from "../server/http.ts";
import { definitionSummaries } from "../settings/load.ts";
import type { DefinitionSummary, Settings } from "../settings/load.ts";
import type { Place } from "../settings/resolve.ts";
import { newRunId as defaultNewRunId } from "../settings/schedulerId.ts";
import { replaceTemplateVariables } from "../settings/template.ts";
import {
  isTaskConversationId,
  taskConversationId,
} from "../settings/taskId.ts";
import { errorReason } from "./send.ts";
import type { ConversationConfig, Sender } from "./send.ts";
import { checkPlace, createDeleteConversation } from "./temporary.ts";

export type TaskBridgeOptions = {
  api: Api;
  idPrefix: string;
  guildId: string;
  // 実行のたびに引く。ファイル監視の読み直しで差し替えた設定を、次の実行から効かせるため。
  tasks: () => Settings["tasks"];
  sender: Sender;
  lookupPlace(channelId: string): Promise<PlaceLookup>;
  // 同じ会話 ID に対する処理 (送信、失敗時の DELETE、idle の後の DELETE) を届いた順に 1 つずつ走らせる。
  queue: Pick<SerialQueue, "push">;
  logger: Logger;
  // 定義の本文と general.md の本文のテンプレート変数。打った場所の forPlace を使う。
  templateVars: TemplateVars;
  // 一時的な会話の実行 ID。既定は crypto.randomUUID()。
  newRunId?(): string;
  // DELETE の打ち切り時間 (ミリ秒)。
  requestTimeoutMs?: number;
};

// 実行の結果。unknown は定義が無い、place は打った場所へ送れない、config は model と effort を決められない、
// send は送信の失敗である。place・config・send は原因の文を持つ。
export type TaskRunResult =
  | { kind: "ok" }
  | { kind: "unknown" }
  | { kind: "place"; reason: string }
  | { kind: "config"; reason: string }
  | { kind: "send"; reason: string };

export type TaskBridge = {
  // 打った場所を届け先にした一時的な会話へ、名前の task の入力を送る。送信の成否まで待つ。例外は投げない。
  run(name: string, place: Place): Promise<TaskRunResult>;
  // 定義の名前と説明を、名前の辞書順で返す。
  list(): DefinitionSummary[];
  // 同期で返す。処理は裏で行い、例外は投げない。
  onEvent(event: ServerEvent): void;
};

// task の定義から一時的な会話 (`<接頭辞>:task:<runId>:<場所の ID>:<名前>`) を実行ごとに作って入力を送る。
// 同じ場所・同じ名前の実行が重なっても止めない。ID が実行ごとに一意なので、それぞれ別の会話になる。
// 会話は conversation.idle を受けた時点で DELETE する。取りこぼした idle の会話は server に残る。
export function createTaskBridge(options: TaskBridgeOptions): TaskBridge {
  const {
    api,
    idPrefix,
    guildId,
    tasks,
    sender,
    lookupPlace,
    queue,
    logger,
    templateVars,
  } = options;
  const newRunId = options.newRunId ?? defaultNewRunId;
  const deleteConversation = createDeleteConversation({
    api,
    logger,
    requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
  });

  const run = async (name: string, place: Place): Promise<TaskRunResult> => {
    const current = tasks();
    const definition = current.definitions.get(name);
    if (definition === undefined) {
      return { kind: "unknown" };
    }

    const placeId = place.kind === "thread" ? place.threadId : place.channelId;
    const attributes = {
      "todaimori.task.name": name,
      "todaimori.discord.channel.id": placeId,
    };
    const check = await checkPlace(lookupPlace, guildId, placeId);
    if (check.kind === "error") {
      logger.error("task の送り先を取得できなかった。", {
        ...attributes,
        err: check.error,
      });
      return { kind: "place", reason: errorReason(check.error) };
    }
    if (check.kind === "missing") {
      logger.error("task の送り先を取得できなかった。", attributes);
      return { kind: "place", reason: "場所を取得できなかった。" };
    }
    if (check.kind === "unsendable") {
      logger.error("task の送り先に投稿できない。", attributes);
      return { kind: "place", reason: "場所に投稿できない。" };
    }
    if (check.kind === "guild-mismatch") {
      logger.error("task の送り先が対象のギルドにない。", {
        ...attributes,
        "todaimori.discord.guild.id": check.guildId,
      });
      return { kind: "place", reason: "対象のギルドの場所ではない。" };
    }

    const { general } = current;
    const model = definition.model ?? general?.model;
    const effort = definition.effort ?? general?.effort;
    if (model === undefined || effort === undefined) {
      logger.error("task の model または effort を決められなかった。", {
        ...attributes,
      });
      return { kind: "config", reason: "model または effort を決められない。" };
    }
    const permissionMode = definition.permissionMode ?? general?.permissionMode;

    // 実行ごとに新しい ID を作る。既存の会話とは衝突しない。
    const id = taskConversationId(idPrefix, newRunId(), placeId, name);
    // 送信と失敗時の DELETE を、idle の後の DELETE と同じ会話 ID の queue に通す。
    // queue は task の例外を握るので、結果は task の中で組んで外へ渡す。
    const execute = async (): Promise<TaskRunResult> => {
      try {
        const vars = await templateVars.forPlace(check.place);
        const config: ConversationConfig = { model, effort };
        if (general !== null && general.body !== "") {
          config.systemPrompt = replaceTemplateVariables(general.body, vars);
        }
        if (permissionMode !== undefined) {
          config.permissionMode = permissionMode;
        }
        const text = replaceTemplateVariables(definition.body, vars);
        logger.info("task の入力を送る。", {
          ...attributes,
          "todaimori.conversation.id": id,
          "todaimori.message.text_length": text.length,
        });
        const result = await sender.send({
          id,
          config,
          text,
          context: { "todaimori.task.name": name },
        });
        if (result.ok) {
          return { kind: "ok" };
        }
        // 実行が始まらないので idle は来ない。PUT が通っていたかもしれない会話を消す。
        await deleteConversation(id);
        return { kind: "send", reason: result.reason };
      } catch (error) {
        logger.error("task の処理に失敗した。", {
          ...attributes,
          "todaimori.conversation.id": id,
          err: error,
        });
        await deleteConversation(id);
        return { kind: "send", reason: errorReason(error) };
      }
    };
    return new Promise<TaskRunResult>((resolve) => {
      const accepted = queue.push(id, async () => {
        resolve(await execute());
      });
      if (!accepted) {
        logger.error("task を受け付けられなかった。", {
          ...attributes,
          "todaimori.conversation.id": id,
        });
        resolve({ kind: "send", reason: "終了処理中のため送れない。" });
      }
    });
  };

  const onIdle = (id: string): void => {
    if (!isTaskConversationId(idPrefix, id)) {
      return;
    }
    // idle を受けた時点で消す。
    queue.push(id, async () => {
      await deleteConversation(id);
    });
  };

  return {
    run,
    list: () => definitionSummaries(tasks().definitions),
    onEvent(event) {
      try {
        if (event.type === "conversation.idle") {
          onIdle(event.conversation.id);
        }
      } catch (error) {
        logger.error("task のイベントの処理に失敗した。", {
          err: error,
          "todaimori.event.type": event.type,
        });
      }
    },
  };
}
