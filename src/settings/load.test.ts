import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "bun:test";
import {
  definitionSummaries,
  loadSettings,
  PERMISSION_MODES,
  parseConversationFileName,
  parseSchedulerFileName,
  parseTaskFileName,
} from "./load.ts";

test("conversations の general.md は general になる", () => {
  expect(parseConversationFileName("general.md")).toStrictEqual({
    kind: "general",
  });
});

test("conversations の vc.md は vc になる", () => {
  expect(parseConversationFileName("vc.md")).toStrictEqual({ kind: "vc" });
});

test("conversations のファイル名が ID だけなら channel になる", () => {
  expect(parseConversationFileName("123.md")).toStrictEqual({
    kind: "channel",
    channelId: "123",
  });
});

test("conversations のファイル名の label は読み捨てる", () => {
  expect(parseConversationFileName("雑談.123.md")).toStrictEqual({
    kind: "channel",
    channelId: "123",
  });
});

test("conversations の label が複数の区切りを持っても最後を ID にする", () => {
  expect(parseConversationFileName("a.b.c.123.md")).toStrictEqual({
    kind: "channel",
    channelId: "123",
  });
});

test("conversations の .thread.md は thread になる", () => {
  expect(parseConversationFileName("123.thread.md")).toStrictEqual({
    kind: "thread",
    channelId: "123",
  });
  expect(parseConversationFileName("雑談.123.thread.md")).toStrictEqual({
    kind: "thread",
    channelId: "123",
  });
});

test("conversations の ID が数字だけでなければ skip になる", () => {
  for (const fileName of [
    "memo.md",
    "foo.general.md",
    "thread.md",
    "foo..md",
    "x.thread.md",
    "12a.md",
  ]) {
    const result = parseConversationFileName(fileName);

    expect(result.kind, fileName).toBe("skip");
    if (result.kind === "skip") {
      expect(result.reason.includes(fileName), fileName).toBe(true);
    }
  }
});

test("schedulers の general.md は general になる", () => {
  expect(parseSchedulerFileName("general.md", "discord")).toStrictEqual({
    kind: "general",
  });
});

test("schedulers のファイル名の最後の区切りを名前にする", () => {
  expect(parseSchedulerFileName("朝.morning.md", "discord")).toStrictEqual({
    kind: "definition",
    name: "morning",
  });
  expect(parseSchedulerFileName("daily.md", "discord")).toStrictEqual({
    kind: "definition",
    name: "daily",
  });
});

test("schedulers の .thread.md は特別扱いしない", () => {
  expect(parseSchedulerFileName("a.thread.md", "discord")).toStrictEqual({
    kind: "definition",
    name: "thread",
  });
});

test("schedulers の名前が general なら予約済みとしてエラーを投げる", () => {
  expect(() => parseSchedulerFileName("foo.general.md", "discord")).toThrow(
    /general/,
  );
});

test("schedulers の名前が不正ならエラーを投げる", () => {
  for (const fileName of ["foo..md", "a.-x.md", "a.b c.md", "a.日本.md"]) {
    expect(() => parseSchedulerFileName(fileName, "discord"), fileName).toThrow(
      /名前/,
    );
  }
});

test("schedulers の名前に : と _ と - は使える", () => {
  expect(parseSchedulerFileName("a:b_c-d.md", "discord")).toStrictEqual({
    kind: "definition",
    name: "a:b_c-d",
  });
});

test("schedulers の ID がちょうど 128 文字なら通り、129 文字ならエラーを投げる", () => {
  // "discord:sched:" は 14 文字、runId は 36 文字、その後ろの ":" は channel が空でも 2 文字。
  const ok = "a".repeat(128 - 14 - 36 - 2);
  expect(parseSchedulerFileName(`${ok}.md`, "discord")).toStrictEqual({
    kind: "definition",
    name: ok,
  });
  expect(() => parseSchedulerFileName(`${ok}a.md`, "discord")).toThrow(/128/);
});

// 一時ディレクトリに設定を置いて loadSettings を呼ぶ。
async function withConfigDir(
  files: Record<string, string>,
  run: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "todaimori-settings-"));
  try {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(dir, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content);
    }
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const GENERAL = "---\nmodel: m\neffort: e\n---\n共通";
const SCHED_GENERAL = "---\nmodel: sm\neffort: se\n---\n共通";

test("loadSettings は設定を読み込む", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/a.111.md": "---\ntrigger: all\n---\n本文A",
      "conversations/111.thread.md": "---\nmodel: tm\n---\n",
      "conversations/memo.md": "メモ",
      "conversations/.hidden.md": "---\nfoo: 1\n---\n",
      "conversations/notes.txt": "無視",
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/朝.morning.md":
        '---\nschedule: "0 9 * * *"\nonce: true\nmode: conversation\nchannel: "222"\n---\nおはよう',
      "schedulers/daily.md": "---\nschedule: '* * * * *'\n---\n実行",
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");

      expect(settings.conversations.general.model).toBe("m");
      expect(settings.conversations.general.body).toBe("共通");
      expect(settings.conversations.channels.get("111")?.trigger).toBe("all");
      expect(settings.conversations.channels.get("111")?.body).toBe("本文A");
      expect(settings.conversations.threads.get("111")?.model).toBe("tm");
      expect(settings.conversations.threads.get("111")?.body).toBe("");
      expect(settings.schedulers.general?.effort).toBe("se");

      const morning = settings.schedulers.definitions.get("morning");
      expect(morning?.schedule).toBe("0 9 * * *");
      expect(morning?.once).toBe(true);
      expect(morning?.mode).toBe("conversation");
      expect(morning?.channel).toBe("222");
      expect(morning?.path).toBe(path.join(dir, "schedulers/朝.morning.md"));

      const daily = settings.schedulers.definitions.get("daily");
      expect(daily?.once).toBe(false);
      expect(daily?.mode).toBe("ephemeral");
      expect(daily?.channel).toBe(undefined);

      expect(settings.warnings.length).toBe(1);
      expect(settings.warnings[0]?.includes("memo.md")).toBe(true);
    },
  );
});

test("loadSettings は定期実行の model と effort を定義に載せ、書かなければ載せない", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/own.md":
        "---\nschedule: s\nmodel: own-m\neffort: own-e\n---\n本文",
      "schedulers/plain.md": "---\nschedule: s\n---\n本文",
    },
    async (dir) => {
      const { definitions } = (await loadSettings(dir, "discord")).schedulers;

      expect(definitions.get("own")?.model).toBe("own-m");
      expect(definitions.get("own")?.effort).toBe("own-e");
      expect("model" in (definitions.get("plain") ?? {})).toBe(false);
      expect("effort" in (definitions.get("plain") ?? {})).toBe(false);
    },
  );
});

test("loadSettings は schedulers/ が無くても読み込める", async () => {
  await withConfigDir({ "conversations/general.md": GENERAL }, async (dir) => {
    const settings = await loadSettings(dir, "discord");

    expect(settings.schedulers.general).toBe(null);
    expect(settings.schedulers.definitions.size).toBe(0);
  });
});

test("loadSettings は conversations/ が無ければエラーを投げる", async () => {
  await withConfigDir(
    { "schedulers/general.md": SCHED_GENERAL },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /conversations/,
      );
    },
  );
});

test("loadSettings は general.md が無ければエラーを投げる", async () => {
  await withConfigDir({ "conversations/1.md": "本文" }, async (dir) => {
    await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
      /general\.md.*必須/,
    );
  });
});

test("loadSettings は general.md に model か effort が無ければエラーを投げる", async () => {
  await withConfigDir(
    { "conversations/general.md": "---\nmodel: m\n---\n" },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /effort/,
      );
    },
  );
});

test("loadSettings は同じ ID を指すファイルの重複を両方のパスつきで報告する", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/a.111.md": "",
      "conversations/b.111.md": "",
      // channel と thread は別の種類として数える。
      "conversations/111.thread.md": "",
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(error.message.includes("a.111.md")).toBe(true);
      expect(error.message.includes("b.111.md")).toBe(true);
      expect(!error.message.includes("111.thread.md")).toBe(true);
    },
  );
});

test("loadSettings は定期実行の名前の重複を報告する", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.x.md": "---\nschedule: s\n---\n本文",
      "schedulers/b.x.md": "---\nschedule: s\n---\n本文",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(/重複/);
    },
  );
});

test("loadSettings は vc.md を読み、無ければ null にする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/vc.md": "---\neffort: low\n---\n音声\n",
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");

      expect(settings.warnings.length).toBe(0);
      expect(settings.conversations.vc?.effort).toBe("low");
      expect(settings.conversations.vc?.model).toBe(undefined);
      expect(settings.conversations.vc?.body).toBe("音声");
    },
  );
  await withConfigDir({ "conversations/general.md": GENERAL }, async (dir) => {
    const settings = await loadSettings(dir, "discord");

    expect(settings.conversations.vc).toBe(null);
  });
});

test("loadSettings は vc.md の未知のキーをエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/vc.md": "---\nfoo: true\n---\n",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /vc\.md.*未知のキー foo/,
      );
    },
  );
});

test("loadSettings は未知のキーをエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": "---\nmodel: m\neffort: e\nfoo: 1\n---\n",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /general\.md.*foo/,
      );
    },
  );
});

test("loadSettings は schedulers/general.md で trigger を許さない", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": "---\nmodel: m\ntrigger: all\n---\n",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /trigger/,
      );
    },
  );
});

test("loadSettings は型違いをエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": "---\nmodel: 1\neffort: e\ntrigger: x\n---\n",
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.job.md": "---\nschedule: 5\nonce: yes-no\n---\n本文",
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(error.message).toMatch(/model/);
      expect(error.message).toMatch(/trigger/);
      expect(error.message).toMatch(/schedule/);
      expect(error.message).toMatch(/once/);
    },
  );
});

test("loadSettings は schedule が無ければエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.job.md": "本文",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /schedule/,
      );
    },
  );
});

test("loadSettings は引用符なしの 19 桁の channel をエラーにして引用符を促す", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.job.md":
        "---\nschedule: s\nmode: conversation\nchannel: 1234567890123456789\n---\n本文",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /channel.*引用符/,
      );
    },
  );
});

test("loadSettings は数字だけでない channel をエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.job.md":
        "---\nschedule: s\nmode: conversation\nchannel: abc\n---\n本文",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /channel/,
      );
    },
  );
});

test("loadSettings は model が決まらない定期実行をエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/a.job.md": "---\nschedule: s\n---\n本文",
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(error.message).toMatch(/model/);
      expect(error.message).toMatch(/effort/);
    },
  );
});

test("loadSettings は mode: conversation の定期実行に model を要求しない", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/a.job.md":
        '---\nschedule: s\nmode: conversation\nchannel: "1"\n---\n本文',
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");

      expect(settings.schedulers.definitions.size).toBe(1);
    },
  );
});

const rejectsWith = async (
  frontmatter: string,
  pattern: RegExp,
  extra: Record<string, string> = {},
) => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.job.md": `---\n${frontmatter}\n---\n本文`,
      ...extra,
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(pattern);
    },
  );
};

test("loadSettings は mode の不正な値をエラーにする", async () => {
  await rejectsWith("schedule: s\nmode: other", /mode は/);
});

test("loadSettings は mode を省くと ephemeral にする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.job.md": '---\nschedule: s\nchannel: "5"\n---\n本文',
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");
      const definition = settings.schedulers.definitions.get("job");

      expect(definition?.mode).toBe("ephemeral");
      expect(definition?.channel).toBe("5");
    },
  );
});

test("loadSettings は旧キー conversation を置き換え先を示してエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.job.md": '---\nschedule: s\nconversation: "1"\n---\n本文',
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(error.message).toMatch(/mode: conversation と channel/);
      expect(error.message).not.toMatch(/未知のキー/);
    },
  );
});

test("loadSettings は mode: conversation で channel が無ければエラーにする", async () => {
  await rejectsWith("schedule: s\nmode: conversation", /channel が必須/);
});

test("loadSettings は mode: conversation の model・effort をエラーにする", async () => {
  await rejectsWith(
    'schedule: s\nmode: conversation\nchannel: "1"\nmodel: x',
    /mode: conversation では model を書けない/,
  );
  await rejectsWith(
    'schedule: s\nmode: conversation\nchannel: "1"\neffort: x',
    /mode: conversation では effort を書けない/,
  );
});

test("loadSettings は schedulers/ の mention にユーザ ID と false を読み込む", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/e-id.md":
        '---\nschedule: s\nchannel: "5"\nmention: "123"\n---\n本文',
      "schedulers/e-off.md":
        '---\nschedule: s\nchannel: "5"\nmention: false\n---\n本文',
      "schedulers/c-id.md":
        '---\nschedule: s\nmode: conversation\nchannel: "5"\nmention: "123"\n---\n本文',
      "schedulers/c-off.md":
        '---\nschedule: s\nmode: conversation\nchannel: "5"\nmention: false\n---\n本文',
      "schedulers/none.md": '---\nschedule: s\nchannel: "5"\n---\n本文',
    },
    async (dir) => {
      const { definitions } = (await loadSettings(dir, "discord")).schedulers;

      expect(definitions.get("e-id")?.mention).toBe("123");
      expect(definitions.get("e-off")?.mention).toBe(false);
      expect(definitions.get("c-id")?.mention).toBe("123");
      expect(definitions.get("c-off")?.mention).toBe(false);
      expect(definitions.get("none")?.mention).toBe(undefined);
      expect(
        definitions.get("none") !== undefined &&
          "mention" in definitions.get("none")!,
      ).toBe(false);
    },
  );
});

test("loadSettings は channel の無い ephemeral の mention: false を通す", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.job.md": "---\nschedule: s\nmention: false\n---\n本文",
    },
    async (dir) => {
      const { definitions } = (await loadSettings(dir, "discord")).schedulers;
      expect(definitions.get("job")?.mention).toBe(false);
    },
  );
});

test("loadSettings は schedulers/ の mention: true をエラーにする", async () => {
  await rejectsWith(
    'schedule: s\nchannel: "5"\nmention: true',
    /mention に true は書けない/,
  );
  await rejectsWith(
    'schedule: s\nmode: conversation\nchannel: "5"\nmention: true',
    /mention に true は書けない/,
  );
});

test("loadSettings は channel の無い ephemeral に mention のユーザ ID を書くとエラーにする", async () => {
  await rejectsWith(
    'schedule: s\nmention: "123"',
    /mention にユーザ ID を書くには channel が要る/,
  );
});

test("loadSettings は schedulers/ の mention がユーザ ID でも false でもなければエラーにする", async () => {
  await rejectsWith(
    'schedule: s\nchannel: "5"\nmention: abc',
    /mention はユーザ ID \(数字だけの文字列\) か false である必要がある/,
  );
});

test("loadSettings は schedulers/ の mention が引用符なしの数値ならエラーにする", async () => {
  await rejectsWith(
    'schedule: s\nchannel: "5"\nmention: 123',
    /mention が数値になっている/,
  );
});

test("loadSettings は schedulers/general.md の mention を未知のキーとしてエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": '---\nmodel: m\nmention: "123"\n---\n',
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /mention/,
      );
    },
  );
});

test("loadSettings は ephemeral の定期実行でも数字だけでない channel をエラーにする", async () => {
  await rejectsWith("schedule: s\nchannel: abc", /channel は数字/);
});

test("loadSettings は channel を含めた ephemeral の ID が 128 文字を超えるとエラーにする", async () => {
  // channel が空なら 128 - 14 - 36 - 2 文字まで通る。channel "555" の 3 文字ぶん、名前の上限が縮む。
  const max = 128 - 14 - 36 - 2;
  const fits = "a".repeat(max - 3);
  const over = "a".repeat(max - 2);
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      [`schedulers/${fits}.md`]: "---\nschedule: s\nchannel: '555'\n---\n本文",
    },
    async (dir) => {
      const { definitions } = (await loadSettings(dir, "discord")).schedulers;
      expect(definitions.get(fits)?.channel).toBe("555");
    },
  );
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      [`schedulers/${over}.md`]: "---\nschedule: s\nchannel: '555'\n---\n本文",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(/128/);
    },
  );
  // conversation mode の ID は channel だけで決まるので、名前が長くても通る。
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      [`schedulers/${over}.md`]:
        "---\nschedule: s\nmode: conversation\nchannel: '555'\n---\n本文",
    },
    async (dir) => {
      const { definitions } = (await loadSettings(dir, "discord")).schedulers;
      expect(definitions.get(over)?.mode).toBe("conversation");
    },
  );
});

test("loadSettings は定期実行の本文が空ならエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.job.md": "---\nschedule: s\n---\n  \n",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(/本文/);
    },
  );
});

test("loadSettings は frontmatter の不備を報告する", async () => {
  await withConfigDir(
    {
      "conversations/general.md": "---\nmodel: m\n本文",
      "conversations/1.md": "---\nmodel: [a\n---\n",
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(error.message).toMatch(/general\.md/);
      expect(error.message).toMatch(/1\.md/);
    },
  );
});

test("loadSettings は複数のエラーを 1 つの Error にまとめる", async () => {
  await withConfigDir(
    {
      "conversations/general.md": "---\nmodel: m\n---\n",
      "conversations/1.md": "---\nfoo: 1\n---\n",
      "schedulers/foo.general.md": "本文",
      "schedulers/a.job.md": "---\nschedule: s\n---\n",
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      const lines = error.message.split("\n");
      expect(lines.some((l) => l.includes("effort"))).toBe(true);
      expect(lines.some((l) => l.includes("1.md") && l.includes("foo"))).toBe(
        true,
      );
      expect(lines.some((l) => l.includes("foo.general.md"))).toBe(true);
      expect(lines.some((l) => l.includes("a.job.md"))).toBe(true);
    },
  );
});

test("examples/config をそのまま読み込める", async () => {
  const dir = path.resolve(import.meta.dirname, "../../examples/config");

  const settings = await loadSettings(dir, "discord");

  expect(settings.warnings.length).toBe(0);
  expect(settings.conversations.channels.has("123456789012345678")).toBe(true);
  expect(settings.conversations.threads.has("123456789012345678")).toBe(true);
  expect(settings.conversations.vc?.effort).toBe("low");
  expect(settings.schedulers.definitions.get("morning")?.mode).toBe(
    "conversation",
  );
  const report = settings.schedulers.definitions.get("daily-weather");
  expect(report?.mode).toBe("ephemeral");
  expect(report?.channel).toBe("123456789012345678");
  expect(settings.tasks.definitions.has("review-pr")).toBe(true);
  expect(settings.conversations.vc?.autoJoin).toBe(true);
  expect(settings.conversations.vc?.stt?.language).toBe("ja");
});

test("会話の skill の例をそのまま読み込める", async () => {
  const skillDir = path.resolve(
    import.meta.dirname,
    "../../skills/todaimori-conversations",
  );
  const exampleNames = (await readdir(path.join(skillDir, "examples")))
    .filter((name) => name.endsWith(".md"))
    .sort();
  const files: Record<string, string> = {};
  for (const name of exampleNames) {
    files[`conversations/${name}`] = await readFile(
      path.join(skillDir, "examples", name),
      "utf8",
    );
  }

  await withConfigDir(files, async (dir) => {
    const settings = await loadSettings(dir, "discord");

    expect(settings.warnings.length).toBe(0);
    expect(settings.conversations.general.model).toBe("example-model");
    const channel = settings.conversations.channels.get("123456789012345678");
    expect(channel?.trigger).toBe("all");
    expect(channel?.mention).toBe(false);
    const thread = settings.conversations.threads.get("123456789012345679");
    expect(thread?.model).toBe("example-model-large");
    expect(thread?.effort).toBe("high");
    expect(settings.conversations.vc?.effort).toBe("low");
    expect(settings.conversations.vc?.mention).toBe(false);
    expect(settings.conversations.vc?.autoJoin).toBe(true);
    expect(settings.conversations.vc?.stt?.language).toBe("ja");
    expect(settings.conversations.vc?.stt?.boilerplates?.length).toBe(9);
    expect(settings.conversations.vc?.voicevox?.speaker).toBe(3);
    expect(settings.conversations.vc?.chat?.response).toBe(true);
    const room = settings.conversations.channels.get("123456789012345680");
    expect(room?.autoJoin).toBe(true);
    expect(room?.stt).toBe(undefined);
  });

  const skillText = await readFile(path.join(skillDir, "SKILL.md"), "utf8");
  expect(exampleNames.length).toBe(5);
  for (const name of exampleNames) {
    expect(
      skillText.includes(`](examples/${name})`),
      `SKILL.md に examples/${name} へのリンクが無い`,
    ).toBe(true);
  }
});

test("skill の例をそのまま読み込める", async () => {
  const skillDir = path.resolve(
    import.meta.dirname,
    "../../skills/todaimori-schedulers",
  );
  const exampleDir = path.join(skillDir, "examples");
  const names = (await readdir(exampleDir)).filter((n) => n.endsWith(".md"));
  const files: Record<string, string> = { "conversations/general.md": GENERAL };
  for (const name of names) {
    files[`schedulers/${name}`] = await readFile(
      path.join(exampleDir, name),
      "utf8",
    );
  }
  const skill = await readFile(path.join(skillDir, "SKILL.md"), "utf8");

  await withConfigDir(files, async (dir) => {
    const settings = await loadSettings(dir, "discord");
    const { definitions, general } = settings.schedulers;

    expect(settings.warnings.length).toBe(0);
    expect(general?.model).toBe("example-model");
    expect(definitions.size).toBe(3);

    const report = definitions.get("daily-weather");
    expect(report?.mode).toBe("ephemeral");
    expect(report?.once).toBe(false);
    expect(report?.channel).toBe("123456789012345678");
    expect(report?.model).toBe("example-model-large");
    expect(report?.effort).toBe("medium");

    const greeting = definitions.get("morning");
    expect(greeting?.mode).toBe("conversation");
    expect(greeting?.once).toBe(false);
    expect(greeting?.channel).toBe("123456789012345678");

    const reminder = definitions.get("reminder-20261205");
    expect(reminder?.mode).toBe("ephemeral");
    expect(reminder?.once).toBe(true);
    expect(reminder?.channel).toBe("123456789012345678");
  });

  expect(names.length).toBe(4);
  for (const name of names) {
    expect(
      skill.includes(`](examples/${name})`),
      `SKILL.md に examples/${name} へのリンクが無い`,
    ).toBe(true);
  }
});

test("task の skill の例をそのまま読み込める", async () => {
  const skillDir = path.resolve(
    import.meta.dirname,
    "../../skills/todaimori-tasks",
  );
  const exampleDir = path.join(skillDir, "examples");
  const names = (await readdir(exampleDir)).filter((n) => n.endsWith(".md"));
  const files: Record<string, string> = { "conversations/general.md": GENERAL };
  for (const name of names) {
    files[`tasks/${name}`] = await readFile(
      path.join(exampleDir, name),
      "utf8",
    );
  }
  const skill = await readFile(path.join(skillDir, "SKILL.md"), "utf8");

  await withConfigDir(files, async (dir) => {
    const settings = await loadSettings(dir, "discord");
    const { definitions, general } = settings.tasks;

    expect(settings.warnings.length).toBe(0);
    expect(general?.model).toBe("example-model");
    expect(definitions.size).toBe(2);
    expect(definitions.has("review-pr")).toBe(true);
    expect(definitions.has("summary-recent")).toBe(true);
  });

  expect(names.length).toBe(3);
  for (const name of names) {
    expect(
      skill.includes(`](examples/${name})`),
      `SKILL.md に examples/${name} へのリンクが無い`,
    ).toBe(true);
  }
});

test("loadSettings はリンク切れの conversations/*.md をそのパスつきで他の不備と一緒に報告する", async () => {
  await withConfigDir(
    { "conversations/general.md": GENERAL, "schedulers/a.job.md": "本文" },
    async (dir) => {
      const broken = path.join(dir, "conversations/1.md");
      await symlink(path.join(dir, "missing.md"), broken);

      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(error.message.includes(broken)).toBe(true);
      expect(error.message.includes("a.job.md")).toBe(true);
      expect(!error.message.includes("が読めない")).toBe(true);
    },
  );
});

test("loadSettings はリンク切れの schedulers/*.md をそのパスつきで他の不備と一緒に報告する", async () => {
  await withConfigDir(
    {
      "conversations/general.md": "---\nmodel: m\n---\n",
      "schedulers/a.job.md": "---\nschedule: s\n---\n本文",
    },
    async (dir) => {
      const broken = path.join(dir, "schedulers/b.job2.md");
      await symlink(path.join(dir, "missing.md"), broken);

      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(error.message.includes(broken)).toBe(true);
      expect(error.message.includes("effort")).toBe(true);
    },
  );
});

test("loadSettings は general.md の frontmatter が壊れていても必須のファイルが無いとは報告しない", async () => {
  for (const content of [
    "---\nmodel: [\n---\n",
    "---\nmodel: m\n本文",
    "---\nfoo: 1\n---\n",
  ]) {
    await withConfigDir(
      { "conversations/general.md": content },
      async (dir) => {
        const error = await loadSettings(dir, "discord").then(
          () => expect.unreachable(),
          (e: Error) => e,
        );

        expect(error.message.includes("general.md")).toBe(true);
        expect(!error.message.includes("必須のファイルが無い")).toBe(true);
      },
    );
  }
});

test("loadSettings は general.md を読めなければ model と effort の欠落を重ねて報告しない", async () => {
  await withConfigDir(
    { "conversations/general.md": "---\nmodel: [\n---\n" },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(!error.message.includes("必須である")).toBe(true);
    },
  );
});

test("loadSettings は conversations が通常ファイルならそのパスつきでエラーにする", async () => {
  await withConfigDir(
    { conversations: "file", "schedulers/a.job.md": "本文" },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(error.message.includes(path.join(dir, "conversations"))).toBe(
        true,
      );
      expect(error.message.includes("ENOTDIR")).toBe(true);
      // もう片方の不備も報告される。
      expect(error.message.includes("a.job.md")).toBe(true);
    },
  );
});

test("loadSettings は schedulers が通常ファイルならそのパスつきでエラーにする", async () => {
  await withConfigDir(
    { "conversations/general.md": "---\nmodel: m\n---\n", schedulers: "x" },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(error.message.includes(path.join(dir, "schedulers"))).toBe(true);
      expect(error.message.includes("ENOTDIR")).toBe(true);
      expect(error.message.includes("effort")).toBe(true);
    },
  );
});

test("loadSettings は mention の真偽値を読む", async () => {
  await withConfigDir(
    {
      "conversations/general.md":
        "---\nmodel: m\neffort: e\nmention: false\n---\n",
      "conversations/a.111.md": "---\nmention: true\n---\n",
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");

      expect(settings.conversations.general.mention).toBe(false);
      expect(settings.conversations.channels.get("111")?.mention).toBe(true);
    },
  );
});

test("loadSettings は mention が真偽値でもユーザ ID でもなければエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md":
        '---\nmodel: m\neffort: e\nmention: "yes"\n---\n',
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /mention は真偽値か、数字だけの文字列である必要がある/,
      );
    },
  );
});

test("loadSettings は mention の引用符付きのユーザ ID を文字列として読む", async () => {
  await withConfigDir(
    {
      "conversations/general.md":
        '---\nmodel: m\neffort: e\nmention: "123456789012345678"\n---\n',
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");

      expect(settings.conversations.general.mention).toBe("123456789012345678");
    },
  );
});

test("loadSettings は mention が引用符なしの数値ならエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md":
        "---\nmodel: m\neffort: e\nmention: 123456789012345678\n---\n",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /mention が数値になっている/,
      );
    },
  );
});

test("loadSettings は個別ファイルの general の真偽値を読む", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/a.111.md": "---\ngeneral: false\n---\n本文",
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");

      expect(settings.conversations.general.general).toBe(undefined);
      expect(settings.conversations.channels.get("111")?.general).toBe(false);
    },
  );
});

test("loadSettings は vc.md の general の真偽値を読む", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/vc.md": "---\ngeneral: false\n---\n音声",
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");

      expect(settings.conversations.vc?.general).toBe(false);
    },
  );
});

test("loadSettings は general が真偽値でなければエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/a.111.md": '---\ngeneral: "no"\n---\n',
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /general は真偽値である必要がある。/,
      );
    },
  );
});

test("loadSettings は general.md に general を書くとエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md":
        "---\nmodel: m\neffort: e\ngeneral: false\n---\n",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /general は general\.md には書けない。/,
      );
    },
  );
});

test("loadSettings は general.md の general が真偽値でなくても書けないエラーだけを出す", async () => {
  await withConfigDir(
    {
      "conversations/general.md":
        '---\nmodel: m\neffort: e\ngeneral: "no"\n---\n',
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(error.message).toMatch(/general は general\.md には書けない。/);
      expect(error.message).not.toMatch(/general は真偽値である/);
    },
  );
});

test("loadSettings は mode の不正な値のとき model・effort が決まらないエラーを足さない", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/a.job.md": "---\nschedule: s\nmode: other\n---\n本文",
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(error.message).toMatch(/mode は/);
      expect(error.message).not.toMatch(/が決まらない/);
    },
  );
});

test("loadSettings は mode: conversation の空の model には mode のエラーだけを出す", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/a.job.md":
        '---\nschedule: s\nmode: conversation\nchannel: "1"\nmodel: ""\n---\n本文',
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );

      expect(error.message).toMatch(/mode: conversation では model を書けない/);
      expect(error.message.match(/model/g)?.length).toBe(1);
    },
  );
});

test("loadSettings は permissionMode を会話と定期実行に載せ、書かなければ載せない", async () => {
  await withConfigDir(
    {
      "conversations/general.md":
        "---\nmodel: m\neffort: e\npermissionMode: acceptEdits\n---\n",
      "conversations/a.111.md": "---\npermissionMode: plan\n---\n",
      "conversations/b.222.md": "---\ntrigger: all\n---\n",
      "conversations/111.thread.md": "---\npermissionMode: dontAsk\n---\n",
      "schedulers/general.md":
        "---\nmodel: sm\neffort: se\npermissionMode: auto\n---\n",
      "schedulers/own.md":
        "---\nschedule: s\npermissionMode: default\n---\n本文",
      "schedulers/plain.md": "---\nschedule: s\n---\n本文",
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");
      const { general, channels, threads } = settings.conversations;

      expect(general.permissionMode).toBe("acceptEdits");
      expect(channels.get("111")?.permissionMode).toBe("plan");
      expect("permissionMode" in (channels.get("222") ?? {})).toBe(false);
      expect(threads.get("111")?.permissionMode).toBe("dontAsk");
      expect(settings.schedulers.general?.permissionMode).toBe("auto");
      const { definitions } = settings.schedulers;
      expect(definitions.get("own")?.permissionMode).toBe("default");
      expect("permissionMode" in (definitions.get("plain") ?? {})).toBe(false);
    },
  );
});

test("loadSettings は permissionMode をどこにも書かなくても読み込める", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.job.md": "---\nschedule: s\n---\n本文",
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");

      expect("permissionMode" in settings.conversations.general).toBe(false);
      expect("permissionMode" in (settings.schedulers.general ?? {})).toBe(
        false,
      );
    },
  );
});

test("loadSettings は permissionMode の 6 値をすべて受け付ける", async () => {
  for (const value of PERMISSION_MODES) {
    await withConfigDir(
      {
        "conversations/general.md": `---\nmodel: m\neffort: e\npermissionMode: ${value}\n---\n`,
        "schedulers/general.md": `---\nmodel: m\neffort: e\npermissionMode: ${value}\n---\n`,
        "schedulers/own.md": `---\nschedule: s\npermissionMode: ${value}\n---\n本文`,
      },
      async (dir) => {
        const settings = await loadSettings(dir, "discord");
        expect(settings.conversations.general.permissionMode).toBe(value);
        expect(settings.schedulers.general?.permissionMode).toBe(value);
        expect(settings.schedulers.definitions.get("own")?.permissionMode).toBe(
          value,
        );
      },
    );
  }
});

test("loadSettings は一覧に無い permissionMode をエラーにする", async () => {
  const value = "acceptedits";
  await withConfigDir(
    {
      "conversations/general.md": `---\nmodel: m\neffort: e\npermissionMode: ${value}\n---\n`,
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        MODE_ERROR,
      );
    },
  );
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": `---\nmodel: m\neffort: e\npermissionMode: ${value}\n---\n`,
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        MODE_ERROR,
      );
    },
  );
  await rejectsWith(`schedule: s\npermissionMode: ${value}`, MODE_ERROR);
});

const MODE_ERROR =
  /permissionMode は default・acceptEdits・bypassPermissions・plan・dontAsk・auto のいずれかである必要がある。/;

test("loadSettings は空文字と文字列でない permissionMode をエラーにする", async () => {
  for (const value of ['""', "1", "true"]) {
    await withConfigDir(
      {
        "conversations/general.md": `---\nmodel: m\neffort: e\npermissionMode: ${value}\n---\n`,
      },
      async (dir) => {
        await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
          MODE_ERROR,
        );
      },
    );
    await withConfigDir(
      {
        "conversations/general.md": GENERAL,
        "schedulers/general.md": `---\nmodel: m\neffort: e\npermissionMode: ${value}\n---\n`,
      },
      async (dir) => {
        await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
          MODE_ERROR,
        );
      },
    );
    await rejectsWith(`schedule: s\npermissionMode: ${value}`, MODE_ERROR);
  }
});

test("loadSettings は mode: conversation の permissionMode をエラーにする", async () => {
  await rejectsWith(
    'schedule: s\nmode: conversation\nchannel: "1"\npermissionMode: plan',
    /mode: conversation では permissionMode を書けない/,
  );
});

test("tasks の general.md は general になる", () => {
  expect(parseTaskFileName("general.md", "discord")).toStrictEqual({
    kind: "general",
  });
});

test("tasks のファイル名の最後の区切りを名前にする", () => {
  expect(parseTaskFileName("レビュー.review.md", "discord")).toStrictEqual({
    kind: "definition",
    name: "review",
  });
  expect(parseTaskFileName("a:b_c-d.md", "discord")).toStrictEqual({
    kind: "definition",
    name: "a:b_c-d",
  });
});

test("tasks の名前が general なら予約済みとしてエラーを投げる", () => {
  expect(() => parseTaskFileName("x.general.md", "discord")).toThrow(
    /general.*予約済み/,
  );
});

test("tasks の名前が不正ならエラーを投げる", () => {
  expect(() => parseTaskFileName("x.-a.md", "discord")).toThrow(/英数字/);
  expect(() => parseTaskFileName("x.a b.md", "discord")).toThrow(/英数字/);
});

test("tasks の ID は場所の ID を 20 桁と見て、ちょうど 128 文字なら通り、129 文字ならエラーを投げる", () => {
  // "discord:task:" は 13 文字、runId は 36 文字、場所の ID は 20 文字、その間と後ろの ":" は 2 文字。
  const ok = "a".repeat(128 - 13 - 36 - 20 - 2);
  expect(parseTaskFileName(`${ok}.md`, "discord")).toStrictEqual({
    kind: "definition",
    name: ok,
  });
  expect(() => parseTaskFileName(`${ok}a.md`, "discord")).toThrow(/128/);
});

const TASK_GENERAL = "---\nmodel: tm\neffort: te\n---\nタスクの指示";

test("loadSettings は tasks/ を読み込む", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "tasks/general.md": TASK_GENERAL,
      "tasks/レビュー.review.md":
        "---\nmodel: own-m\npermissionMode: plan\n---\n{{discord.channel.name}} を見ろ",
      "tasks/plain.md": "本文",
    },
    async (dir) => {
      const { tasks, schedulers } = await loadSettings(dir, "discord");

      expect(tasks.general?.model).toBe("tm");
      expect(tasks.general?.effort).toBe("te");
      expect(tasks.general?.body).toBe("タスクの指示");
      const review = tasks.definitions.get("review");
      expect(review?.model).toBe("own-m");
      expect(review?.permissionMode).toBe("plan");
      expect(review?.body).toBe("{{discord.channel.name}} を見ろ");
      expect(review?.path).toBe(path.join(dir, "tasks/レビュー.review.md"));
      const plain = tasks.definitions.get("plain");
      expect("model" in (plain ?? {})).toBe(false);
      expect("effort" in (plain ?? {})).toBe(false);
      // schedulers/ とは混ざらない。
      expect(schedulers.definitions.size).toBe(0);
    },
  );
});

test("loadSettings は label の無いファイル名の task を名前そのままで読む", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "tasks/general.md": TASK_GENERAL,
      "tasks/review-pr.md": "本文",
    },
    async (dir) => {
      const { tasks } = await loadSettings(dir, "discord");

      const review = tasks.definitions.get("review-pr");
      expect(review?.body).toBe("本文");
      expect(review?.path).toBe(path.join(dir, "tasks/review-pr.md"));
    },
  );
});

test("loadSettings は tasks/ が無くても読み込める", async () => {
  await withConfigDir({ "conversations/general.md": GENERAL }, async (dir) => {
    const { tasks } = await loadSettings(dir, "discord");

    expect(tasks.general).toBe(null);
    expect(tasks.definitions.size).toBe(0);
  });
});

test("loadSettings は task の未知のキーを許さない", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "tasks/general.md": TASK_GENERAL,
      "tasks/a.md": "---\nschedule: s\n---\n本文",
      "tasks/b.md": '---\nchannel: "1"\n---\n本文',
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );
      expect(error.message).toMatch(/tasks\/a\.md.*未知のキー schedule/);
      expect(error.message).toMatch(/tasks\/b\.md.*未知のキー channel/);
    },
  );
});

test("loadSettings は task の本文が空ならエラーを投げる", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "tasks/general.md": TASK_GENERAL,
      "tasks/a.md": "---\nmodel: m\n---\n",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /tasks\/a\.md.*本文が空/,
      );
    },
  );
});

test("loadSettings は tasks/general.md の本文が空でも通す", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "tasks/general.md": "---\nmodel: tm\neffort: te\n---\n",
      "tasks/a.md": "本文",
    },
    async (dir) => {
      const { tasks } = await loadSettings(dir, "discord");
      expect(tasks.general?.body).toBe("");
    },
  );
});

test("loadSettings は task の名前の誤りと重複をエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "tasks/general.md": TASK_GENERAL,
      "tasks/x.general.md": "本文",
      "tasks/x.-bad.md": "本文",
      "tasks/a.same.md": "本文",
      "tasks/b.same.md": "本文",
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );
      expect(error.message).toMatch(/x\.general\.md.*予約済み/);
      expect(error.message).toMatch(/x\.-bad\.md.*英数字/);
      expect(error.message).toMatch(/task same を指すファイルが重複している/);
    },
  );
});

test("loadSettings は task の model と effort が決まらなければエラーを投げる", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "tasks/a.md": "---\nmodel: m\n---\n本文",
      "tasks/b.md": "---\neffort: e\n---\n本文",
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );
      expect(error.message).toMatch(/tasks\/a\.md.*effort が決まらない/);
      expect(error.message).toMatch(/tasks\/b\.md.*model が決まらない/);
    },
  );
});

test("loadSettings は general.md が model と effort を持てば task は何も書かなくてよい", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "tasks/general.md": TASK_GENERAL,
      "tasks/a.md": "本文",
    },
    async (dir) => {
      const { tasks } = await loadSettings(dir, "discord");
      expect(tasks.definitions.size).toBe(1);
    },
  );
});

test("loadSettings は task の permissionMode の不正な値をエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "tasks/general.md": TASK_GENERAL,
      "tasks/a.md": "---\npermissionMode: nope\n---\n本文",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /tasks\/a\.md.*permissionMode/,
      );
    },
  );
});

test("loadSettings は task の description を読み込み、書かなければ項目を作らない", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "tasks/general.md": TASK_GENERAL,
      "tasks/a.md": "---\ndescription: 変更を読み直す\n---\n本文",
      "tasks/b.md": "本文",
    },
    async (dir) => {
      const { tasks } = await loadSettings(dir, "discord");

      expect(tasks.definitions.get("a")?.description).toBe("変更を読み直す");
      expect("description" in (tasks.definitions.get("b") ?? {})).toBe(false);
    },
  );
});

test("loadSettings は定期実行の description を ephemeral と conversation の両方で読み込む", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.md": "---\nschedule: s\ndescription: 朝の通知\n---\n本文",
      "schedulers/b.md":
        '---\nschedule: s\nmode: conversation\nchannel: "1"\ndescription: 会話への通知\n---\n本文',
      "schedulers/c.md": "---\nschedule: s\n---\n本文",
    },
    async (dir) => {
      const { schedulers } = await loadSettings(dir, "discord");

      expect(schedulers.definitions.get("a")?.description).toBe("朝の通知");
      expect(schedulers.definitions.get("b")?.description).toBe("会話への通知");
      expect("description" in (schedulers.definitions.get("c") ?? {})).toBe(
        false,
      );
    },
  );
});

test("loadSettings は文字列でない・空・複数行の description をエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "tasks/general.md": TASK_GENERAL,
      "tasks/a.md": "---\ndescription: 1\n---\n本文",
      "tasks/b.md": '---\ndescription: "  "\n---\n本文',
      "tasks/c.md": '---\ndescription: "一行目\\n二行目"\n---\n本文',
      "schedulers/d.md":
        "---\nschedule: s\ndescription: |\n  あ\n  い\n---\n本文",
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );
      expect(error.message).toMatch(
        /tasks\/a\.md.*description は空でない文字列/,
      );
      expect(error.message).toMatch(
        /tasks\/b\.md.*description は空でない文字列/,
      );
      expect(error.message).toMatch(
        /tasks\/c\.md.*description は 1 行である必要がある。/,
      );
      expect(error.message).toMatch(
        /schedulers\/d\.md.*description は 1 行である必要がある。/,
      );
    },
  );
});

test("loadSettings は行区切りの文字を含む description をエラーにし、tab は通す", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "tasks/general.md": TASK_GENERAL,
      "tasks/a.md": '---\ndescription: "a\\rb"\n---\n本文',
      "tasks/b.md": '---\ndescription: "a\\u2028b"\n---\n本文',
      "schedulers/c.md": '---\nschedule: s\ndescription: "a\\rb"\n---\n本文',
      "schedulers/d.md":
        '---\nschedule: s\ndescription: "a\\u2028b"\n---\n本文',
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );
      expect(error.message).toMatch(
        /tasks\/a\.md.*description は 1 行である必要がある。/,
      );
      expect(error.message).toMatch(
        /tasks\/b\.md.*description は 1 行である必要がある。/,
      );
      expect(error.message).toMatch(
        /schedulers\/c\.md.*description は 1 行である必要がある。/,
      );
      expect(error.message).toMatch(
        /schedulers\/d\.md.*description は 1 行である必要がある。/,
      );
    },
  );

  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "tasks/general.md": TASK_GENERAL,
      "tasks/a.md": '---\ndescription: "a\\tb"\n---\n本文',
    },
    async (dir) => {
      const { tasks } = await loadSettings(dir, "discord");

      expect(tasks.definitions.get("a")?.description).toBe("a\tb");
    },
  );
});

test("loadSettings は tasks/general.md の複数行の description を未知のキーの誤りだけにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "tasks/general.md": "---\ndescription: |\n  あ\n  い\n---\n共通",
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );
      expect(error.message).toMatch(
        /tasks\/general\.md.*未知のキー description/,
      );
      expect(error.message).not.toContain("1 行である必要がある");
    },
  );
});

test("loadSettings は general.md の description を未知のキーとしてエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": "---\ndescription: x\n---\n共通",
      "tasks/general.md": "---\ndescription: x\n---\n共通",
    },
    async (dir) => {
      const error = await loadSettings(dir, "discord").then(
        () => expect.unreachable(),
        (e: Error) => e,
      );
      expect(error.message).toMatch(
        /schedulers\/general\.md.*未知のキー description/,
      );
      expect(error.message).toMatch(
        /tasks\/general\.md.*未知のキー description/,
      );
    },
  );
});

test("definitionSummaries は名前の辞書順で返し、description が無い定義では項目を省く", () => {
  const summaries = definitionSummaries(
    new Map([
      ["b", { description: "説明" }],
      ["a1", {}],
      ["a", {}],
    ]),
  );

  expect(summaries).toStrictEqual([
    { name: "a" },
    { name: "a1" },
    { name: "b", description: "説明" },
  ]);
  expect("description" in summaries[0]).toBe(false);
});

test("loadSettings は vc.md と個別ファイルで音声のキーを書いた分だけ持つ", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/vc.md":
        "---\nautoJoin: true\nstt:\n  language: en\n  boilerplates:\n    - 次回もお楽しみに\nvoicevox:\n  speaker: 8\n  speedScale: 1.2\nchat:\n  response: false\n---\n",
      "conversations/room.123456789012345678.md":
        "---\nautoJoin: false\nstt:\n  segmentOverrunSec: 0.5\n---\n",
      "conversations/plain.123456789012345679.md": "本文",
    },
    async (dir) => {
      const { conversations } = await loadSettings(dir, "discord");
      expect(conversations.vc?.autoJoin).toStrictEqual(true);
      expect(conversations.vc?.stt).toStrictEqual({
        language: "en",
        boilerplates: ["次回もお楽しみに"],
      });
      expect(conversations.vc?.voicevox).toStrictEqual({
        speaker: 8,
        speedScale: 1.2,
      });
      expect(conversations.vc?.chat).toStrictEqual({ response: false });
      const own = conversations.channels.get("123456789012345678");
      expect(own?.autoJoin).toBe(false);
      expect(own?.stt).toStrictEqual({ segmentOverrunSec: 0.5 });
      expect(own?.voicevox).toBe(undefined);
      expect(own?.chat).toBe(undefined);
      const plain = conversations.channels.get("123456789012345679");
      for (const key of ["autoJoin", "stt", "voicevox", "chat"] as const) {
        expect(key in (plain ?? {})).toBe(false);
      }
    },
  );
});

test("loadSettings は general.md の音声のキーを未知のキーとしてエラーにする", async () => {
  for (const key of ["autoJoin: true", "stt:\n  language: en"]) {
    await withConfigDir(
      { "conversations/general.md": `---\nmodel: m\neffort: e\n${key}\n---\n` },
      async (dir) => {
        await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
          /general\.md.*未知のキー/,
        );
      },
    );
  }
});

test("loadSettings は thread のファイルの音声のキーを未知のキーとしてエラーにする", async () => {
  for (const key of ["autoJoin", "stt", "voicevox", "chat"]) {
    await withConfigDir(
      {
        "conversations/general.md": GENERAL,
        "conversations/room.123456789012345678.thread.md": `---\n${key}: true\n---\n`,
      },
      async (dir) => {
        await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
          new RegExp(`thread\\.md.*未知のキー ${key}`),
        );
      },
    );
  }
});

test("loadSettings は個別ファイルの音声のキーの誤りも、そのパスつきでエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/room.123456789012345678.md": "---\nautoJoin: 1\n---\n",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /room\.123456789012345678\.md.*autoJoin は真偽値/,
      );
    },
  );
});

test("loadSettings は autoJoin が真偽値でなければエラーを投げる", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/vc.md": "---\nautoJoin: yes please\n---\n",
    },
    async (dir) => {
      await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
        /vc\.md.*autoJoin は真偽値/,
      );
    },
  );
});

test("loadSettings は stt の項目を省けば、その項目を持たない", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/vc.md": "---\nstt:\n  language: en\n---\n",
    },
    async (dir) => {
      const { conversations } = await loadSettings(dir, "discord");
      expect(conversations.vc?.stt).toStrictEqual({ language: "en" });
    },
  );
});

test("loadSettings は voicevox の項目を省けば、その項目を持たない", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/vc.md": "---\nvoicevox:\n  speedScale: 1.5\n---\n",
    },
    async (dir) => {
      const { conversations } = await loadSettings(dir, "discord");
      expect(conversations.vc?.voicevox).toStrictEqual({ speedScale: 1.5 });
    },
  );
});

test("loadSettings は voicevox の 4 項目をすべて読む", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/vc.md":
        "---\nvoicevox:\n  speaker: 8\n  speedScale: 1.2\n  pitchScale: -0.05\n  intonationScale: 0.9\n---\n",
    },
    async (dir) => {
      const { conversations } = await loadSettings(dir, "discord");
      expect(conversations.vc?.voicevox).toStrictEqual({
        speaker: 8,
        speedScale: 1.2,
        pitchScale: -0.05,
        intonationScale: 0.9,
      });
    },
  );
});

test("loadSettings は chat の項目を省けば、その項目を持たない", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/vc.md": "---\nchat:\n  response: false\n---\n",
    },
    async (dir) => {
      const { conversations } = await loadSettings(dir, "discord");
      expect(conversations.vc?.chat).toStrictEqual({ response: false });
    },
  );
});

test("loadSettings は chat の transcript と response を読む", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/vc.md":
        "---\nchat:\n  transcript: false\n  response: true\n---\n",
    },
    async (dir) => {
      const { conversations } = await loadSettings(dir, "discord");
      expect(conversations.vc?.chat).toStrictEqual({
        transcript: false,
        response: true,
      });
    },
  );
});

test("loadSettings は voices/ が残っていたら、読まない旨の警告を 1 件出す", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "voices/general.md": "---\nautoJoin: true\n---\n",
      "voices/other.md": "本文",
    },
    async (dir) => {
      const { warnings, conversations } = await loadSettings(dir, "discord");
      expect(warnings.length).toBe(1);
      expect(warnings[0]).toMatch(/voices.*読まない/);
      expect(conversations.vc).toBe(null);
    },
  );
  await withConfigDir({ "conversations/general.md": GENERAL }, async (dir) => {
    const { warnings } = await loadSettings(dir, "discord");
    expect(warnings.length).toBe(0);
  });
});

for (const [name, frontmatter, pattern] of [
  ["voicevox が mapping でない", "voicevox: 3", /voicevox は mapping/],
  [
    "voicevox に未知のキーがある",
    "voicevox:\n  foo: 1",
    /voicevox に未知のキー foo/,
  ],
  [
    "voicevox.speaker が負の数",
    "voicevox:\n  speaker: -1",
    /voicevox\.speaker は 0 以上の整数/,
  ],
  [
    "voicevox.speaker が整数でない",
    "voicevox:\n  speaker: 1.5",
    /voicevox\.speaker は 0 以上の整数/,
  ],
  [
    "voicevox.speedScale が数値でない",
    "voicevox:\n  speedScale: fast",
    /voicevox\.speedScale は有限の数値/,
  ],
  [
    "voicevox.pitchScale が有限でない",
    "voicevox:\n  pitchScale: .inf",
    /voicevox\.pitchScale は有限の数値/,
  ],
] as const) {
  test(`loadSettings は ${name}とエラーを投げる`, async () => {
    await withConfigDir(
      {
        "conversations/general.md": GENERAL,
        "conversations/vc.md": `---\n${frontmatter}\n---\n`,
      },
      async (dir) => {
        await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
          new RegExp(`vc\\.md.*${pattern.source}`),
        );
      },
    );
  });
}

for (const [name, frontmatter, pattern] of [
  ["stt が mapping でない", "stt: ja", /stt は mapping/],
  ["stt に未知のキーがある", "stt:\n  foo: 1", /stt に未知のキー foo/],
  [
    "stt.language が文字列でない",
    "stt:\n  language: 1",
    /stt\.language は空でない文字列/,
  ],
  [
    "stt.segmentOverrunSec が負の数",
    "stt:\n  segmentOverrunSec: -1",
    /stt\.segmentOverrunSec は 0 以上の有限の数値/,
  ],
  [
    "stt.boilerplates が配列でない",
    "stt:\n  boilerplates: abc",
    /stt\.boilerplates は空でない文字列の配列/,
  ],
  [
    "stt.boilerplates に空の文字列がある",
    'stt:\n  boilerplates:\n    - ""',
    /stt\.boilerplates は空でない文字列の配列/,
  ],
] as const) {
  test(`loadSettings は ${name}とエラーを投げる`, async () => {
    await withConfigDir(
      {
        "conversations/general.md": GENERAL,
        "conversations/vc.md": `---\n${frontmatter}\n---\n`,
      },
      async (dir) => {
        await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
          new RegExp(`vc\\.md.*${pattern.source}`),
        );
      },
    );
  });
}

for (const [name, frontmatter, pattern] of [
  ["chat が mapping でない", "chat: true", /chat は mapping/],
  ["chat に未知のキーがある", "chat:\n  foo: 1", /chat に未知のキー foo/],
  [
    "chat.transcript が真偽値でない",
    'chat:\n  transcript: "no"',
    /chat\.transcript は真偽値/,
  ],
  [
    "chat.response が真偽値でない",
    "chat:\n  response: 1",
    /chat\.response は真偽値/,
  ],
] as const) {
  test(`loadSettings は ${name}とエラーを投げる`, async () => {
    await withConfigDir(
      {
        "conversations/general.md": GENERAL,
        "conversations/vc.md": `---\n${frontmatter}\n---\n`,
      },
      async (dir) => {
        await expect(() => loadSettings(dir, "discord")).rejects.toThrow(
          new RegExp(`vc\\.md.*${pattern.source}`),
        );
      },
    );
  });
}
