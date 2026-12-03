import { prepareFiles } from "./files.ts";
import type { DroppedAttachment } from "./files.ts";
import {
  type ConversationConfig,
  conversationConfig,
  errorReason,
} from "./send.ts";
import type { Notify, Sender } from "./send.ts";
import type {
  IncomingAttachment,
  IncomingMessage,
} from "../discord/messages.ts";
import type { Logger } from "../logger.ts";
import type { Api } from "../server/api.ts";
import { DEFAULT_REQUEST_TIMEOUT_MS, readDetail } from "../server/http.ts";
import { conversationId, resolveConversation } from "../settings/resolve.ts";
import type { Place, ResolvedConversation } from "../settings/resolve.ts";
import type { Settings } from "../settings/load.ts";

export type InputBridgeOptions = {
  api: Api;
  idPrefix: string;
  // 発言のたびに引く。reload で差し替えた設定を、次の発言から効かせるため。
  conversations: () => Settings["conversations"];
  logger: Logger;
  // bridge 自身が直接送る要求 (stop の POST、reset の DELETE、添付の取得) 1 回ごとの打ち切り時間 (ミリ秒)。
  // 会話の PUT と入力の POST の打ち切りは、渡した sender 自身の設定で決まり、この値は効かない。
  requestTimeoutMs?: number;
  // 添付の取得に使う。省くと globalThis.fetch。
  fetch?: typeof fetch;
  // 会話の PUT と入力の POST を担い、その直列キューを持つ。呼び出し側が作って渡す。定期実行と同じ sender を渡せば、キューを共有する。
  sender: Sender;
  // 失敗を channel へ通知する。省くと通知しない。
  notify?: Notify;
  // 返信の宛先にする発話者を会話ごとに覚える。省くと覚えない。
  speakers?: {
    enqueue(conversationId: string, userId: string | undefined): number;
    cancel(conversationId: string, token: number): void;
    clear(conversationId: string): void;
  };
  // system prompt のテンプレート変数を会話の場所から作る。投げない。
  templateVars: (place: Place) => Promise<Record<string, string>>;
};

// 送れなかったときの通知の見出し。
const SEND_FAILURE_HEADING = "server へ送れなかった。";
// 送信より前、または送信の外で落ちたときの通知の見出し。
const PROCESS_FAILURE_HEADING = "発言の処理に失敗した。";

// 本文が空で添付だけの発言に補う本文。server は空の text を受け付けない。
const ATTACHMENT_ONLY_TEXT = "(本文なし。添付ファイルだけの発言。)";

// 本文に、送れなかった添付の注記を足す。本文が空なら定型文を本文にする。
function composeText(text: string, dropped: DroppedAttachment[]): string {
  let result = text === "" ? ATTACHMENT_ONLY_TEXT : text;
  if (dropped.length > 0) {
    const lines = dropped.map(
      (d) => `- ${d.name} (${d.contentType ?? "種別不明"}): ${d.reason}`,
    );
    result += `\n\n[次の添付ファイルは送れなかった]\n${lines.join("\n")}`;
  }
  return result;
}

export type ResetOutcome =
  // existed: DELETE が 204 なら true、404 なら false。
  | { kind: "done"; existed: boolean }
  // status が無いのは通信の失敗・打ち切り。
  | { kind: "delete-failed"; status?: number }
  | { kind: "recreate-failed"; existed: boolean; status?: number };

export type InputBridge = {
  send(message: IncomingMessage): Promise<void>;
  // reject しない。
  reset(place: Place): Promise<ResetOutcome>;
  // 実行を止める。status を返す。通信の失敗・打ち切りは reject する。直列キューを通さない。
  stop(id: string): Promise<number>;
};

// 発言を会話への入力として server へ送る。会話の作り直し (reset) も同じ直列キューに通す。stop は通さない。
export function createInputBridge(options: InputBridgeOptions): InputBridge {
  const { api, idPrefix, conversations, logger } = options;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const fetchFn = options.fetch ?? globalThis.fetch;

  // 送信と reset は 1 本の直列キューに通す。PUT と POST が発言の間で入れ違うと、server に届く順が発言の順と変わる。
  // 直列キューは、呼び出し側から必須で渡される sender のもの。定期実行と同じ sender なら、その待ち行列に載る。
  const sender = options.sender;
  const { enqueue, putConversation } = sender;

  // 通知の失敗で送信の流れを止めない。
  const notify = (id: string, notice: Parameters<Notify>[1]): void => {
    try {
      options.notify?.(id, notice);
    } catch (error) {
      logger.warn("失敗の通知に失敗した。", {
        "todaimori.conversation.id": id,
        err: error,
      });
    }
  };

  // 実行を止める要求。reset の前の停止と stop が共有する。
  const postStop = (id: string) =>
    api.conversations[":id"].stop.$post(
      { param: { id } },
      { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
    );

  const deliver = async (
    id: string,
    resolved: ResolvedConversation,
    place: Place,
    rawText: string,
    attachments: IncomingAttachment[],
    messageId: string,
    decision: Pick<ResolvedConversation, "trigger" | "source">,
    speakerId: string | undefined,
  ): Promise<boolean> => {
    try {
      // 変数の取得もキューの中で行う。enqueue の前に待つと、後の発言が先に積まれて順序が入れ替わる。
      const config = conversationConfig(
        resolved,
        await options.templateVars(place),
      );
      // 添付の取得と縮小もキューの中で行う。重い発言を、後の発言が追い越さないようにする。
      const { files, dropped } = await prepareFiles(attachments, {
        fetch: fetchFn,
        timeoutMs: requestTimeoutMs,
      });
      for (const d of dropped) {
        logger.warn("添付を送れなかった。", {
          "todaimori.conversation.id": id,
          "todaimori.discord.message.id": messageId,
          "todaimori.discord.attachment.content_type": d.contentType,
          "todaimori.discord.attachment.size": d.size,
          "todaimori.discord.attachment.drop_reason": d.reason,
        });
      }
      if (dropped.length > 0) {
        notify(id, { kind: "dropped", files: dropped });
      }
      const text = composeText(rawText, dropped);

      // 本文と system_prompt は debug でだけ載せる。
      logger.debug("入力を送る。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
        "todaimori.conversation.trigger": decision.trigger,
        "todaimori.conversation.settings_source": decision.source,
        "todaimori.message.text": text,
        "todaimori.conversation.system_prompt": config.systemPrompt,
      });
      logger.info("入力を送る。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
        "todaimori.conversation.trigger": decision.trigger,
        "todaimori.conversation.settings_source": decision.source,
        "todaimori.message.text_length": text.length,
        "todaimori.discord.attachment.sent_count": files.length,
        "todaimori.discord.attachment.dropped_count": dropped.length,
      });

      // 返信の宛先は、server へ送る直前にここで積む。宛先なしも積む (server の run と 1 対 1 に保つ)。
      // 積む順を server への送信順に揃えるため、キューの外 (send の時点) では積まない。
      // 積んだ後に、同じ直列キューの外へ処理を譲る await を挟まない (sender.deliver の先頭は同じキューの中の PUT)。
      const token = options.speakers?.enqueue(id, speakerId);
      let result: Awaited<ReturnType<typeof sender.deliver>>;
      try {
        result = await sender.deliver({
          id,
          config,
          text,
          files,
          context: { "todaimori.discord.message.id": messageId },
        });
      } catch (error) {
        // 送れなかった入力は run にならないので、積んだ宛先を取り除く。
        if (token !== undefined) {
          options.speakers?.cancel(id, token);
        }
        throw error;
      }
      if (!result.ok) {
        if (token !== undefined) {
          options.speakers?.cancel(id, token);
        }
        notify(id, {
          kind: "failure",
          heading: SEND_FAILURE_HEADING,
          cause: result.reason,
        });
      }
      return result.ok;
    } catch (error) {
      logger.error("発言の処理に失敗した。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
        err: error,
      });
      notify(id, {
        kind: "failure",
        heading: PROCESS_FAILURE_HEADING,
        cause: errorReason(error),
      });
      return false;
    }
  };

  const send = async (message: IncomingMessage): Promise<void> => {
    const { place, messageId, text, mentioned, attachments } = message;
    const resolved = resolveConversation(conversations(), place);
    const id = conversationId(idPrefix, place);
    if (resolved.trigger === "mention" && !mentioned) {
      logger.debug("mention が無いので送らなかった。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
        "todaimori.conversation.trigger": resolved.trigger,
        "todaimori.conversation.settings_source": resolved.source,
        "todaimori.message.text_length": text.length,
      });
      return;
    }

    if (text === "" && attachments.length === 0) {
      logger.info("本文が空なので送らなかった。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
        "todaimori.conversation.trigger": resolved.trigger,
        "todaimori.conversation.settings_source": resolved.source,
      });
      return;
    }

    const decision = {
      trigger: resolved.trigger,
      source: resolved.source,
    };
    // 返信の宛先は、人間の発言で mention が有効なときだけ発言者にする。積むのは server へ送る直前 (deliver)。
    const speakerId =
      !message.authorIsBot && resolved.mention ? message.authorId : undefined;
    await enqueue(() =>
      deliver(
        id,
        resolved,
        place,
        text,
        attachments,
        messageId,
        decision,
        speakerId,
      ),
    );
  };

  // 実行を止め、会話を消して、いまの設定で作り直す。thread は親 channel の thread 用の設定で作る。
  const reset = async (place: Place): Promise<ResetOutcome> => {
    const id = conversationId(idPrefix, place);
    const resolved = resolveConversation(conversations(), place);
    return enqueue(async (): Promise<ResetOutcome> => {
      // 変数の取得もキューの中で行い、発言との順序を保つ。
      // 取れなければ、停止も削除もせずに失敗として返す (会話は変わらない)。
      let config: ConversationConfig;
      try {
        config = conversationConfig(
          resolved,
          await options.templateVars(place),
        );
      } catch (error) {
        logger.error("テンプレート変数の取得に失敗した。", {
          "todaimori.conversation.id": id,
          err: error,
        });
        return { kind: "delete-failed" };
      }
      // reset より前に server へ送った入力は、reset の DELETE で server が捨てる。宛先も空にする。
      // キューの中で、server への要求の直前に消す。キューで待つ入力はまだ宛先を積んでおらず、reset より後に送る入力は送る時に積む。
      options.speakers?.clear(id);
      // 実行を止めると server が conversation.idle を流し、入力中の表示と状態が片付く。
      // stop の結果は reset の成否に数えず、失敗しても DELETE へ進む。
      try {
        const stopped = await postStop(id);
        if (stopped.status !== 204 && stopped.status !== 404) {
          logger.warn("reset の前の停止に失敗した。", {
            "todaimori.conversation.id": id,
            "http.response.status_code": stopped.status,
            "todaimori.failure.detail": await readDetail(stopped),
          });
        }
      } catch (error) {
        logger.warn("reset の前の停止に失敗した。", {
          "todaimori.conversation.id": id,
          err: error,
        });
      }

      let existed: boolean;
      try {
        const deleted = await api.conversations[":id"].$delete(
          { param: { id } },
          { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
        );
        if (deleted.status !== 204 && deleted.status !== 404) {
          logger.error("会話の削除に失敗した。", {
            "todaimori.conversation.id": id,
            "http.response.status_code": deleted.status,
            "todaimori.failure.detail": await readDetail(deleted),
          });
          return { kind: "delete-failed", status: deleted.status };
        }
        existed = deleted.status === 204;
      } catch (error) {
        logger.error("会話の削除に失敗した。", {
          "todaimori.conversation.id": id,
          err: error,
        });
        return { kind: "delete-failed" };
      }

      try {
        const put = await putConversation(id, config);
        if (put.status !== 200 && put.status !== 201) {
          logger.error("会話の作り直しに失敗した。", {
            "todaimori.conversation.id": id,
            "http.response.status_code": put.status,
            "todaimori.failure.detail": await readDetail(put),
          });
          return { kind: "recreate-failed", existed, status: put.status };
        }
        logger.info("会話を作り直した。", {
          "todaimori.conversation.id": id,
        });
        return { kind: "done", existed };
      } catch (error) {
        logger.error("会話の作り直しに失敗した。", {
          "todaimori.conversation.id": id,
          err: error,
        });
        return { kind: "recreate-failed", existed };
      }
    });
  };

  // 実行を止める。直列キューを通さず、送信を追い越して届く。
  // server は stop で待っている入力をすべて捨てるので、宛先も同期のうちに空にする。
  // キューで待つ入力はまだ宛先を積んでおらず (送る直前に積む)、stop の後に送る入力は自分の宛先を積む。
  const stop = async (id: string): Promise<number> => {
    options.speakers?.clear(id);
    return (await postStop(id)).status;
  };

  return { send, reset, stop };
}
