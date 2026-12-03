import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  loadSettings,
  parseConversationFileName,
  parseSchedulerFileName,
} from "./load.ts";

test("conversations の general.md は general になる", () => {
  assert.deepEqual(parseConversationFileName("general.md"), {
    kind: "general",
  });
});

test("conversations のファイル名が ID だけなら channel になる", () => {
  assert.deepEqual(parseConversationFileName("123.md"), {
    kind: "channel",
    channelId: "123",
  });
});

test("conversations のファイル名の label は読み捨てる", () => {
  assert.deepEqual(parseConversationFileName("雑談.123.md"), {
    kind: "channel",
    channelId: "123",
  });
});

test("conversations の label が複数の区切りを持っても最後を ID にする", () => {
  assert.deepEqual(parseConversationFileName("a.b.c.123.md"), {
    kind: "channel",
    channelId: "123",
  });
});

test("conversations の .thread.md は thread になる", () => {
  assert.deepEqual(parseConversationFileName("123.thread.md"), {
    kind: "thread",
    channelId: "123",
  });
  assert.deepEqual(parseConversationFileName("雑談.123.thread.md"), {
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

    assert.equal(result.kind, "skip", fileName);
    if (result.kind === "skip") {
      assert.ok(result.reason.includes(fileName), fileName);
    }
  }
});

test("schedulers の general.md は general になる", () => {
  assert.deepEqual(parseSchedulerFileName("general.md", "discord"), {
    kind: "general",
  });
});

test("schedulers のファイル名の最後の区切りを名前にする", () => {
  assert.deepEqual(parseSchedulerFileName("朝.morning.md", "discord"), {
    kind: "definition",
    name: "morning",
  });
  assert.deepEqual(parseSchedulerFileName("daily.md", "discord"), {
    kind: "definition",
    name: "daily",
  });
});

test("schedulers の .thread.md は特別扱いしない", () => {
  assert.deepEqual(parseSchedulerFileName("a.thread.md", "discord"), {
    kind: "definition",
    name: "thread",
  });
});

test("schedulers の名前が general なら予約済みとしてエラーを投げる", () => {
  assert.throws(
    () => parseSchedulerFileName("foo.general.md", "discord"),
    /general/,
  );
});

test("schedulers の名前が不正ならエラーを投げる", () => {
  for (const fileName of ["foo..md", "a.-x.md", "a.b c.md", "a.日本.md"]) {
    assert.throws(
      () => parseSchedulerFileName(fileName, "discord"),
      /名前/,
      fileName,
    );
  }
});

test("schedulers の名前に : と _ と - は使える", () => {
  assert.deepEqual(parseSchedulerFileName("a:b_c-d.md", "discord"), {
    kind: "definition",
    name: "a:b_c-d",
  });
});

test("schedulers の ID がちょうど 128 文字なら通り、129 文字ならエラーを投げる", () => {
  // "discord:sched:" は 14 文字、runId は 36 文字、その後ろの ":" は 1 文字。
  const ok = "a".repeat(128 - 14 - 36 - 1);
  assert.deepEqual(parseSchedulerFileName(`${ok}.md`, "discord"), {
    kind: "definition",
    name: ok,
  });
  assert.throws(() => parseSchedulerFileName(`${ok}a.md`, "discord"), /128/);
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

      assert.equal(settings.conversations.general.model, "m");
      assert.equal(settings.conversations.general.body, "共通");
      assert.equal(settings.conversations.channels.get("111")?.trigger, "all");
      assert.equal(settings.conversations.channels.get("111")?.body, "本文A");
      assert.equal(settings.conversations.threads.get("111")?.model, "tm");
      assert.equal(settings.conversations.threads.get("111")?.body, "");
      assert.equal(settings.schedulers.general?.effort, "se");

      const morning = settings.schedulers.definitions.get("morning");
      assert.equal(morning?.schedule, "0 9 * * *");
      assert.equal(morning?.once, true);
      assert.equal(morning?.mode, "conversation");
      assert.equal(morning?.channel, "222");
      assert.equal(morning?.path, path.join(dir, "schedulers/朝.morning.md"));

      const daily = settings.schedulers.definitions.get("daily");
      assert.equal(daily?.once, false);
      assert.equal(daily?.mode, "ephemeral");
      assert.equal(daily?.channel, undefined);

      assert.equal(settings.warnings.length, 1);
      assert.ok(settings.warnings[0]?.includes("memo.md"));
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

      assert.equal(definitions.get("own")?.model, "own-m");
      assert.equal(definitions.get("own")?.effort, "own-e");
      assert.equal("model" in (definitions.get("plain") ?? {}), false);
      assert.equal("effort" in (definitions.get("plain") ?? {}), false);
    },
  );
});

test("loadSettings は schedulers/ が無くても読み込める", async () => {
  await withConfigDir({ "conversations/general.md": GENERAL }, async (dir) => {
    const settings = await loadSettings(dir, "discord");

    assert.equal(settings.schedulers.general, null);
    assert.equal(settings.schedulers.definitions.size, 0);
  });
});

test("loadSettings は conversations/ が無ければエラーを投げる", async () => {
  await withConfigDir(
    { "schedulers/general.md": SCHED_GENERAL },
    async (dir) => {
      await assert.rejects(() => loadSettings(dir, "discord"), /conversations/);
    },
  );
});

test("loadSettings は general.md が無ければエラーを投げる", async () => {
  await withConfigDir({ "conversations/1.md": "本文" }, async (dir) => {
    await assert.rejects(
      () => loadSettings(dir, "discord"),
      /general\.md.*必須/,
    );
  });
});

test("loadSettings は general.md に model か effort が無ければエラーを投げる", async () => {
  await withConfigDir(
    { "conversations/general.md": "---\nmodel: m\n---\n" },
    async (dir) => {
      await assert.rejects(() => loadSettings(dir, "discord"), /effort/);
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.ok(error.message.includes("a.111.md"));
          assert.ok(error.message.includes("b.111.md"));
          assert.ok(!error.message.includes("111.thread.md"));
          return true;
        },
      );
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
      await assert.rejects(() => loadSettings(dir, "discord"), /重複/);
    },
  );
});

test("loadSettings は未知のキーをエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": "---\nmodel: m\neffort: e\nfoo: 1\n---\n",
    },
    async (dir) => {
      await assert.rejects(
        () => loadSettings(dir, "discord"),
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
      await assert.rejects(() => loadSettings(dir, "discord"), /trigger/);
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.match(error.message, /model/);
          assert.match(error.message, /trigger/);
          assert.match(error.message, /schedule/);
          assert.match(error.message, /once/);
          return true;
        },
      );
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
      await assert.rejects(() => loadSettings(dir, "discord"), /schedule/);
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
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
      await assert.rejects(() => loadSettings(dir, "discord"), /channel/);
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.match(error.message, /model/);
          assert.match(error.message, /effort/);
          return true;
        },
      );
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

      assert.equal(settings.schedulers.definitions.size, 1);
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
      await assert.rejects(() => loadSettings(dir, "discord"), pattern);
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

      assert.equal(definition?.mode, "ephemeral");
      assert.equal(definition?.channel, "5");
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.match(error.message, /mode: conversation と channel/);
          assert.doesNotMatch(error.message, /未知のキー/);
          return true;
        },
      );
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

test("loadSettings は ephemeral の定期実行でも数字だけでない channel をエラーにする", async () => {
  await rejectsWith("schedule: s\nchannel: abc", /channel は数字/);
});

test("loadSettings は定期実行の本文が空ならエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.job.md": "---\nschedule: s\n---\n  \n",
    },
    async (dir) => {
      await assert.rejects(() => loadSettings(dir, "discord"), /本文/);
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.match(error.message, /general\.md/);
          assert.match(error.message, /1\.md/);
          return true;
        },
      );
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          const lines = error.message.split("\n");
          assert.ok(lines.some((l) => l.includes("effort")));
          assert.ok(lines.some((l) => l.includes("1.md") && l.includes("foo")));
          assert.ok(lines.some((l) => l.includes("foo.general.md")));
          assert.ok(lines.some((l) => l.includes("a.job.md")));
          return true;
        },
      );
    },
  );
});

test("examples/config をそのまま読み込める", async () => {
  const dir = path.resolve(import.meta.dirname, "../../examples/config");

  const settings = await loadSettings(dir, "discord");

  assert.equal(settings.warnings.length, 0);
  assert.ok(settings.conversations.channels.has("123456789012345678"));
  assert.ok(settings.conversations.threads.has("123456789012345678"));
  assert.equal(
    settings.schedulers.definitions.get("morning")?.mode,
    "conversation",
  );
  const report = settings.schedulers.definitions.get("daily-weather");
  assert.equal(report?.mode, "ephemeral");
  assert.equal(report?.channel, "123456789012345678");
});

test("loadSettings はリンク切れの conversations/*.md をそのパスつきで他の不備と一緒に報告する", async () => {
  await withConfigDir(
    { "conversations/general.md": GENERAL, "schedulers/a.job.md": "本文" },
    async (dir) => {
      const broken = path.join(dir, "conversations/1.md");
      await symlink(path.join(dir, "missing.md"), broken);

      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.ok(error.message.includes(broken));
          assert.ok(error.message.includes("a.job.md"));
          assert.ok(!error.message.includes("が読めない"));
          return true;
        },
      );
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

      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.ok(error.message.includes(broken));
          assert.ok(error.message.includes("effort"));
          return true;
        },
      );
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
        await assert.rejects(
          () => loadSettings(dir, "discord"),
          (error: Error) => {
            assert.ok(error.message.includes("general.md"));
            assert.ok(!error.message.includes("必須のファイルが無い"));
            return true;
          },
        );
      },
    );
  }
});

test("loadSettings は general.md を読めなければ model と effort の欠落を重ねて報告しない", async () => {
  await withConfigDir(
    { "conversations/general.md": "---\nmodel: [\n---\n" },
    async (dir) => {
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.ok(!error.message.includes("必須である"));
          return true;
        },
      );
    },
  );
});

test("loadSettings は conversations が通常ファイルならそのパスつきでエラーにする", async () => {
  await withConfigDir(
    { conversations: "file", "schedulers/a.job.md": "本文" },
    async (dir) => {
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.ok(error.message.includes(path.join(dir, "conversations")));
          assert.ok(error.message.includes("ENOTDIR"));
          // もう片方の不備も報告される。
          assert.ok(error.message.includes("a.job.md"));
          return true;
        },
      );
    },
  );
});

test("loadSettings は schedulers が通常ファイルならそのパスつきでエラーにする", async () => {
  await withConfigDir(
    { "conversations/general.md": "---\nmodel: m\n---\n", schedulers: "x" },
    async (dir) => {
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.ok(error.message.includes(path.join(dir, "schedulers")));
          assert.ok(error.message.includes("ENOTDIR"));
          assert.ok(error.message.includes("effort"));
          return true;
        },
      );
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

      assert.equal(settings.conversations.general.mention, false);
      assert.equal(settings.conversations.channels.get("111")?.mention, true);
    },
  );
});

test("loadSettings は mention が真偽値でなければエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md":
        '---\nmodel: m\neffort: e\nmention: "yes"\n---\n',
    },
    async (dir) => {
      await assert.rejects(() => loadSettings(dir, "discord"), /mention/);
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.match(error.message, /mode は/);
          assert.doesNotMatch(error.message, /が決まらない/);
          return true;
        },
      );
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.match(
            error.message,
            /mode: conversation では model を書けない/,
          );
          assert.equal(error.message.match(/model/g)?.length, 1);
          return true;
        },
      );
    },
  );
});

test("loadSettings は mode: command を受け付け、general.md が無くてもエラーにしない", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/a.job.md": "---\nschedule: s\nmode: command\n---\ndate",
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");

      assert.equal(settings.schedulers.definitions.size, 1);
      assert.equal(settings.schedulers.definitions.get("job")?.mode, "command");
    },
  );
});

test("loadSettings は mode: command の channel と timeout を読む", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/a.disk.md":
        '---\nschedule: s\nmode: command\nchannel: "1"\ntimeout: 10\n---\ndf -h /',
      "schedulers/a.plain.md": "---\nschedule: s\nmode: command\n---\ndate",
    },
    async (dir) => {
      const { definitions } = (await loadSettings(dir, "discord")).schedulers;

      assert.equal(definitions.get("disk")?.channel, "1");
      assert.equal(definitions.get("disk")?.timeout, 10);
      assert.equal(definitions.get("disk")?.body, "df -h /");
      assert.equal(definitions.get("plain")?.channel, undefined);
      assert.equal(definitions.get("plain")?.timeout, undefined);
    },
  );
});

test("loadSettings は mode: command の model・effort をエラーにする", async () => {
  await rejectsWith(
    "schedule: s\nmode: command\nmodel: x",
    /mode: command では model を書けない/,
  );
  await rejectsWith(
    "schedule: s\nmode: command\neffort: x",
    /mode: command では effort を書けない/,
  );
});

test("loadSettings は timeout の不正値をエラーにする", async () => {
  for (const value of ["0", "-1", "1.5", '"10m"', "true"]) {
    await rejectsWith(
      `schedule: s\nmode: command\ntimeout: ${value}`,
      /timeout は 1 以上/,
    );
  }
  // setTimeout の上限を超える秒数。
  await rejectsWith(
    "schedule: s\nmode: command\ntimeout: 2147484",
    /timeout は 1 以上 2147483 以下/,
  );
});

test("loadSettings は timeout の上限ちょうどを受け付ける", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/a.job.md":
        "---\nschedule: s\nmode: command\ntimeout: 2147483\n---\ndate",
    },
    async (dir) => {
      const { definitions } = (await loadSettings(dir, "discord")).schedulers;
      assert.equal(definitions.get("job")?.timeout, 2147483);
    },
  );
});

test("loadSettings は mode が不正なとき、timeout の mode の報告を足さない", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      "schedulers/a.job.md":
        "---\nschedule: s\nmode: comand\ntimeout: 10\n---\n本文",
    },
    async (dir) => {
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.match(error.message, /mode は/);
          assert.doesNotMatch(error.message, /mode: command でだけ/);
          return true;
        },
      );
    },
  );
});

test("loadSettings は mode: command 以外の timeout をエラーにする", async () => {
  await rejectsWith(
    "schedule: s\ntimeout: 10",
    /timeout は mode: command でだけ/,
  );
  await rejectsWith(
    'schedule: s\nmode: conversation\nchannel: "1"\ntimeout: 10',
    /timeout は mode: command でだけ/,
  );
});

test("loadSettings は mode: command の本文が空ならエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/a.job.md": "---\nschedule: s\nmode: command\n---\n  \n",
    },
    async (dir) => {
      await assert.rejects(() => loadSettings(dir, "discord"), /本文/);
    },
  );
});
