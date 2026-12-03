import { spawn } from "node:child_process";

export type CommandOptions = {
  // `sh -c` に渡すコマンド。
  command: string;
  cwd: string;
  // 時間切れまでのミリ秒。
  timeoutMs: number;
  // 取り込む stdout の文字数の上限。超えた分は捨てる。
  maxStdout: number;
};

export type CommandResult =
  // 終了した。シグナルで終わったときは code が null で signal が入る。
  | {
      kind: "exit";
      code: number | null;
      signal: string | null;
      stdout: string;
      stderrTail: string;
      // stdout が maxStdout を超えて、捨てた分がある。
      truncated: boolean;
    }
  // stopCommands で止めた (client の終了)。
  | { kind: "stopped" }
  // 時間切れでプロセスグループごと止めた。
  | { kind: "timeout"; stderrTail: string }
  // 起動できなかった (cwd が無い・sh が無い等)。
  | { kind: "spawn-error"; message: string };

// 失敗の通知に載せる stderr の末尾の文字数。
const STDERR_TAIL_LENGTH = 4000;

// 実行中の command を止める関数。stopCommands がすべて呼ぶ。
// 範囲は process 全体で、この process で runCommand が起動したすべての command が入る (bridge ごとではない)。
const running = new Set<() => void>();

// 一度でも stopCommands が呼ばれたら立つ。以後の runCommand は起動せず stopped を返す。
// 検査中・待ち行列に居て、止める時点でまだ起動していない command が、終了の後に起動しないための掛け金。戻さない。
let stopped = false;

// 実行中の command をすべて、プロセスグループごと SIGKILL して止める。結果は "stopped" になる。
// 以後に起動を求められた command も起動せず stopped にする。
// 子は detached なので、client への終了のシグナルは届かない。終了の前に呼ぶ。
export function stopCommands(): void {
  stopped = true;
  for (const stop of running) {
    stop();
  }
}

// text の先頭から max 文字以内で、surrogate pair を割らずに切る。
function sliceSafe(text: string, max: number): string {
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

// 本文をシェルコマンドとして実行して結果を返す。reject しない。
// 子プロセスは新しいプロセスグループの先頭にして、時間切れでは孫まで SIGKILL する。
// 環境変数は絞らずに継承する。
export function runCommand(options: CommandOptions): Promise<CommandResult> {
  const { command, cwd, timeoutMs, maxStdout } = options;
  if (stopped) {
    return Promise.resolve({ kind: "stopped" });
  }
  return new Promise<CommandResult>((resolve) => {
    let settled = false;
    // settle が timer を参照するので、先に宣言する。
    const timers: NodeJS.Timeout[] = [];
    const settle = (result: CommandResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      running.delete(stop);
      for (const timer of timers) {
        clearTimeout(timer);
      }
      resolve(result);
    };

    // settle が参照するので、先に宣言する。起動できなければ登録されない。
    let stop: () => void = () => {};
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("sh", ["-c", command], {
        cwd,
        env: process.env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      settle({
        kind: "spawn-error",
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    let stdout = "";
    let truncated = false;
    let stderrTail = "";
    // 文字の途中で切れないよう、文字列として受ける。
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      // 上限を超えた分は捨てる。pipe は読み続けて、子を詰まらせない。
      if (truncated) {
        return;
      }
      const room = maxStdout - stdout.length;
      if (chunk.length > room) {
        truncated = true;
      }
      if (room > 0) {
        stdout += sliceSafe(chunk, room);
      }
    });
    child.stderr?.on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_LENGTH);
    });

    // 起動の失敗 (cwd が無い・sh が無いは ENOENT) は error で届く。
    child.on("error", (error) => {
      settle({ kind: "spawn-error", message: error.message });
    });
    // stdio が閉じるのを待つ。孫が pipe を持ち続ける間は届かないので、時間切れの kill が要る。
    child.on("close", (code, signal) => {
      settle({
        kind: "exit",
        code,
        signal,
        stdout,
        stderrTail,
        truncated,
      });
    });

    // 先に確定させる。kill の後に届く close を結果にしない。
    const kill = (result: CommandResult): void => {
      settle(result);
      killGroup(child.pid);
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    stop = () => kill({ kind: "stopped" });
    running.add(stop);
    const timer = setTimeout(() => {
      kill({ kind: "timeout", stderrTail });
    }, timeoutMs);
    timers.push(timer);
  });
}

// pid をグループの先頭とするプロセスグループへ SIGKILL を送る。既に居なければ何もしない。
function killGroup(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // グループが既に無い (ESRCH)。
  }
}
