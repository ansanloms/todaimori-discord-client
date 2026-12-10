import assert from "node:assert/strict";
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
import { test } from "node:test";
import {
  definitionSummaries,
  loadSettings,
  PERMISSION_MODES,
  parseConversationFileName,
  parseSchedulerFileName,
  parseTaskFileName,
} from "./load.ts";

test("conversations の general.md は general になる", () => {
  assert.deepEqual(parseConversationFileName("general.md"), {
    kind: "general",
  });
});

test("conversations の vc.md は vc になる", () => {
  assert.deepEqual(parseConversationFileName("vc.md"), { kind: "vc" });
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

test("conversations の external.md と <label>.external.md は external になる", () => {
  assert.deepEqual(parseConversationFileName("external.md"), {
    kind: "external",
  });
  assert.deepEqual(parseConversationFileName("notes.external.md"), {
    kind: "external",
  });
  assert.equal(parseConversationFileName("myexternal.md").kind, "skip");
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
  // "discord:sched:" は 14 文字、runId は 36 文字、その後ろの ":" は channel が空でも 2 文字。
  const ok = "a".repeat(128 - 14 - 36 - 2);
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

test("loadSettings は vc.md を読み、無ければ null にする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/vc.md": "---\neffort: low\n---\n音声\n",
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");

      assert.equal(settings.warnings.length, 0);
      assert.equal(settings.conversations.vc?.effort, "low");
      assert.equal(settings.conversations.vc?.model, undefined);
      assert.equal(settings.conversations.vc?.body, "音声");
    },
  );
  await withConfigDir({ "conversations/general.md": GENERAL }, async (dir) => {
    const settings = await loadSettings(dir, "discord");

    assert.equal(settings.conversations.vc, null);
  });
});

test("loadSettings は vc.md の未知のキーをエラーにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/vc.md": "---\nfoo: true\n---\n",
    },
    async (dir) => {
      await assert.rejects(
        () => loadSettings(dir, "discord"),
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
      assert.equal(definitions.get(fits)?.channel, "555");
    },
  );
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": SCHED_GENERAL,
      [`schedulers/${over}.md`]: "---\nschedule: s\nchannel: '555'\n---\n本文",
    },
    async (dir) => {
      await assert.rejects(() => loadSettings(dir, "discord"), /128/);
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
      assert.equal(definitions.get(over)?.mode, "conversation");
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

test("loadSettings は external の会話を id で持つ", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/external.md": "---\nid: a\n---\n本文A",
      "conversations/n.external.md":
        "---\nid: b\nmodel: bm\npermissionMode: plan\n---\n",
    },
    async (dir) => {
      const { conversations, warnings } = await loadSettings(dir, "discord");

      assert.equal(warnings.length, 0);
      assert.equal(conversations.externals.size, 2);
      assert.equal(conversations.externals.get("a")?.body, "本文A");
      assert.equal(conversations.externals.get("a")?.id, "a");
      assert.equal(conversations.externals.get("b")?.model, "bm");
      assert.equal(conversations.externals.get("b")?.permissionMode, "plan");
      assert.equal(conversations.channels.size, 0);
    },
  );
});

test("loadSettings は external の general を読む", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/a.external.md": "---\nid: a\ngeneral: false\n---\n",
      "conversations/b.external.md": "---\nid: b\n---\n",
    },
    async (dir) => {
      const { conversations } = await loadSettings(dir, "discord");

      assert.equal(conversations.externals.get("a")?.general, false);
      assert.equal(conversations.externals.get("b")?.general, undefined);
    },
  );
});

test("loadSettings は external の general が真偽値でなければ誤りにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/external.md": '---\nid: a\ngeneral: "no"\n---\n',
    },
    async (dir) => {
      await assert.rejects(loadSettings(dir, "discord"), /general/);
    },
  );
});

test("loadSettings は external の不備を誤りにする", async () => {
  const cases: [string, string, RegExp][] = [
    ["", "本文", /id は必須である/],
    ["id: discord:1", "", /"discord:" で始められない/],
    [`id: ${"x".repeat(129)}`, "", /128 文字以内/],
    ["id: a\ntrigger: all", "", /未知のキー trigger/],
    ["id: a\nmention: false", "", /未知のキー mention/],
  ];
  for (const [frontmatter, body, pattern] of cases) {
    await withConfigDir(
      {
        "conversations/general.md": GENERAL,
        "conversations/external.md": `---\n${frontmatter}\n---\n${body}`,
      },
      async (dir) => {
        await assert.rejects(() => loadSettings(dir, "discord"), pattern);
      },
    );
  }
});

test("loadSettings は external の id に使えない文字を誤りにする", async () => {
  for (const id of ["a/b", "notes#v2", "a b", "-a"]) {
    await withConfigDir(
      {
        "conversations/general.md": GENERAL,
        "conversations/external.md": `---\nid: "${id}"\n---\n`,
      },
      async (dir) => {
        await assert.rejects(
          () => loadSettings(dir, "discord"),
          /英数字で始まり、英数字と _ : \. - だけ/,
        );
      },
    );
  }
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/external.md": "---\nid: a.b:c_d-1\n---\n",
    },
    async (dir) => {
      const { conversations } = await loadSettings(dir, "discord");
      assert.ok(conversations.externals.has("a.b:c_d-1"));
    },
  );
});

test("loadSettings は external の id の重複を誤りにする", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/a.external.md": "---\nid: same\n---\n",
      "conversations/b.external.md": "---\nid: same\n---\n",
    },
    async (dir) => {
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        /会話 ID same を指すファイルが重複している: .*a\.external\.md, .*b\.external\.md/,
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
  assert.equal(settings.conversations.vc?.effort, "low");
  assert.equal(
    settings.schedulers.definitions.get("morning")?.mode,
    "conversation",
  );
  const report = settings.schedulers.definitions.get("daily-weather");
  assert.equal(report?.mode, "ephemeral");
  assert.equal(report?.channel, "123456789012345678");
  assert.ok(settings.tasks.definitions.has("review-pr"));
  assert.equal(settings.conversations.vc?.autoJoin, true);
  assert.equal(settings.conversations.vc?.stt?.language, "ja");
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

    assert.equal(settings.warnings.length, 0);
    assert.equal(settings.conversations.general.model, "example-model");
    const channel = settings.conversations.channels.get("123456789012345678");
    assert.equal(channel?.trigger, "all");
    assert.equal(channel?.mention, false);
    const thread = settings.conversations.threads.get("123456789012345679");
    assert.equal(thread?.model, "example-model-large");
    assert.equal(thread?.effort, "high");
    assert.equal(settings.conversations.vc?.effort, "low");
    assert.equal(settings.conversations.vc?.mention, false);
    assert.equal(settings.conversations.vc?.autoJoin, true);
    assert.equal(settings.conversations.vc?.stt?.language, "ja");
    assert.equal(settings.conversations.vc?.stt?.boilerplates?.length, 9);
    assert.equal(settings.conversations.vc?.voicevox?.speaker, 3);
    assert.equal(settings.conversations.vc?.chat?.response, true);
    const room = settings.conversations.channels.get("123456789012345680");
    assert.equal(room?.autoJoin, true);
    assert.equal(room?.stt, undefined);
    const external = settings.conversations.externals.get("notes-agent");
    assert.equal(external?.model, "example-model-large");
  });

  const skillText = await readFile(path.join(skillDir, "SKILL.md"), "utf8");
  assert.equal(exampleNames.length, 6);
  for (const name of exampleNames) {
    assert.ok(
      skillText.includes(`](examples/${name})`),
      `SKILL.md に examples/${name} へのリンクが無い`,
    );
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

    assert.equal(settings.warnings.length, 0);
    assert.equal(general?.model, "example-model");
    assert.equal(definitions.size, 3);

    const report = definitions.get("daily-weather");
    assert.equal(report?.mode, "ephemeral");
    assert.equal(report?.once, false);
    assert.equal(report?.channel, "123456789012345678");
    assert.equal(report?.model, "example-model-large");
    assert.equal(report?.effort, "medium");

    const greeting = definitions.get("morning");
    assert.equal(greeting?.mode, "conversation");
    assert.equal(greeting?.once, false);
    assert.equal(greeting?.channel, "123456789012345678");

    const reminder = definitions.get("reminder-20261205");
    assert.equal(reminder?.mode, "ephemeral");
    assert.equal(reminder?.once, true);
    assert.equal(reminder?.channel, "123456789012345678");
  });

  assert.equal(names.length, 4);
  for (const name of names) {
    assert.ok(
      skill.includes(`](examples/${name})`),
      `SKILL.md に examples/${name} へのリンクが無い`,
    );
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

    assert.equal(settings.warnings.length, 0);
    assert.equal(general?.model, "example-model");
    assert.equal(definitions.size, 2);
    assert.ok(definitions.has("review-pr"));
    assert.ok(definitions.has("summary-recent"));
  });

  assert.equal(names.length, 3);
  for (const name of names) {
    assert.ok(
      skill.includes(`](examples/${name})`),
      `SKILL.md に examples/${name} へのリンクが無い`,
    );
  }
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

test("loadSettings は個別ファイルの general の真偽値を読む", async () => {
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "conversations/a.111.md": "---\ngeneral: false\n---\n本文",
    },
    async (dir) => {
      const settings = await loadSettings(dir, "discord");

      assert.equal(settings.conversations.general.general, undefined);
      assert.equal(settings.conversations.channels.get("111")?.general, false);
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

      assert.equal(settings.conversations.vc?.general, false);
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) => {
          assert.match(error.message, /general は general\.md には書けない。/);
          assert.doesNotMatch(error.message, /general は真偽値である/);
          return true;
        },
      );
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

      assert.equal(general.permissionMode, "acceptEdits");
      assert.equal(channels.get("111")?.permissionMode, "plan");
      assert.equal("permissionMode" in (channels.get("222") ?? {}), false);
      assert.equal(threads.get("111")?.permissionMode, "dontAsk");
      assert.equal(settings.schedulers.general?.permissionMode, "auto");
      const { definitions } = settings.schedulers;
      assert.equal(definitions.get("own")?.permissionMode, "default");
      assert.equal("permissionMode" in (definitions.get("plain") ?? {}), false);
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

      assert.equal("permissionMode" in settings.conversations.general, false);
      assert.equal(
        "permissionMode" in (settings.schedulers.general ?? {}),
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
        assert.equal(settings.conversations.general.permissionMode, value);
        assert.equal(settings.schedulers.general?.permissionMode, value);
        assert.equal(
          settings.schedulers.definitions.get("own")?.permissionMode,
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
      await assert.rejects(() => loadSettings(dir, "discord"), MODE_ERROR);
    },
  );
  await withConfigDir(
    {
      "conversations/general.md": GENERAL,
      "schedulers/general.md": `---\nmodel: m\neffort: e\npermissionMode: ${value}\n---\n`,
    },
    async (dir) => {
      await assert.rejects(() => loadSettings(dir, "discord"), MODE_ERROR);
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
        await assert.rejects(() => loadSettings(dir, "discord"), MODE_ERROR);
      },
    );
    await withConfigDir(
      {
        "conversations/general.md": GENERAL,
        "schedulers/general.md": `---\nmodel: m\neffort: e\npermissionMode: ${value}\n---\n`,
      },
      async (dir) => {
        await assert.rejects(() => loadSettings(dir, "discord"), MODE_ERROR);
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
  assert.deepEqual(parseTaskFileName("general.md", "discord"), {
    kind: "general",
  });
});

test("tasks のファイル名の最後の区切りを名前にする", () => {
  assert.deepEqual(parseTaskFileName("レビュー.review.md", "discord"), {
    kind: "definition",
    name: "review",
  });
  assert.deepEqual(parseTaskFileName("a:b_c-d.md", "discord"), {
    kind: "definition",
    name: "a:b_c-d",
  });
});

test("tasks の名前が general なら予約済みとしてエラーを投げる", () => {
  assert.throws(
    () => parseTaskFileName("x.general.md", "discord"),
    /general.*予約済み/,
  );
});

test("tasks の名前が不正ならエラーを投げる", () => {
  assert.throws(() => parseTaskFileName("x.-a.md", "discord"), /英数字/);
  assert.throws(() => parseTaskFileName("x.a b.md", "discord"), /英数字/);
});

test("tasks の ID は場所の ID を 20 桁と見て、ちょうど 128 文字なら通り、129 文字ならエラーを投げる", () => {
  // "discord:task:" は 13 文字、runId は 36 文字、場所の ID は 20 文字、その間と後ろの ":" は 2 文字。
  const ok = "a".repeat(128 - 13 - 36 - 20 - 2);
  assert.deepEqual(parseTaskFileName(`${ok}.md`, "discord"), {
    kind: "definition",
    name: ok,
  });
  assert.throws(() => parseTaskFileName(`${ok}a.md`, "discord"), /128/);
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

      assert.equal(tasks.general?.model, "tm");
      assert.equal(tasks.general?.effort, "te");
      assert.equal(tasks.general?.body, "タスクの指示");
      const review = tasks.definitions.get("review");
      assert.equal(review?.model, "own-m");
      assert.equal(review?.permissionMode, "plan");
      assert.equal(review?.body, "{{discord.channel.name}} を見ろ");
      assert.equal(review?.path, path.join(dir, "tasks/レビュー.review.md"));
      const plain = tasks.definitions.get("plain");
      assert.equal("model" in (plain ?? {}), false);
      assert.equal("effort" in (plain ?? {}), false);
      // schedulers/ とは混ざらない。
      assert.equal(schedulers.definitions.size, 0);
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
      assert.equal(review?.body, "本文");
      assert.equal(review?.path, path.join(dir, "tasks/review-pr.md"));
    },
  );
});

test("loadSettings は tasks/ が無くても読み込める", async () => {
  await withConfigDir({ "conversations/general.md": GENERAL }, async (dir) => {
    const { tasks } = await loadSettings(dir, "discord");

    assert.equal(tasks.general, null);
    assert.equal(tasks.definitions.size, 0);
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) =>
          /tasks\/a\.md.*未知のキー schedule/.test(error.message) &&
          /tasks\/b\.md.*未知のキー channel/.test(error.message),
      );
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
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
      assert.equal(tasks.general?.body, "");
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) =>
          /x\.general\.md.*予約済み/.test(error.message) &&
          /x\.-bad\.md.*英数字/.test(error.message) &&
          /task same を指すファイルが重複している/.test(error.message),
      );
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) =>
          /tasks\/a\.md.*effort が決まらない/.test(error.message) &&
          /tasks\/b\.md.*model が決まらない/.test(error.message),
      );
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
      assert.equal(tasks.definitions.size, 1);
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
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

      assert.equal(tasks.definitions.get("a")?.description, "変更を読み直す");
      assert.equal("description" in (tasks.definitions.get("b") ?? {}), false);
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

      assert.equal(schedulers.definitions.get("a")?.description, "朝の通知");
      assert.equal(
        schedulers.definitions.get("b")?.description,
        "会話への通知",
      );
      assert.equal(
        "description" in (schedulers.definitions.get("c") ?? {}),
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) =>
          /tasks\/a\.md.*description は空でない文字列/.test(error.message) &&
          /tasks\/b\.md.*description は空でない文字列/.test(error.message) &&
          /tasks\/c\.md.*description は 1 行である必要がある。/.test(
            error.message,
          ) &&
          /schedulers\/d\.md.*description は 1 行である必要がある。/.test(
            error.message,
          ),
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) =>
          /tasks\/a\.md.*description は 1 行である必要がある。/.test(
            error.message,
          ) &&
          /tasks\/b\.md.*description は 1 行である必要がある。/.test(
            error.message,
          ) &&
          /schedulers\/c\.md.*description は 1 行である必要がある。/.test(
            error.message,
          ) &&
          /schedulers\/d\.md.*description は 1 行である必要がある。/.test(
            error.message,
          ),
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

      assert.equal(tasks.definitions.get("a")?.description, "a\tb");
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) =>
          /tasks\/general\.md.*未知のキー description/.test(error.message) &&
          !error.message.includes("1 行である必要がある"),
      );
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
        (error: Error) =>
          /schedulers\/general\.md.*未知のキー description/.test(
            error.message,
          ) && /tasks\/general\.md.*未知のキー description/.test(error.message),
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

  assert.deepEqual(summaries, [
    { name: "a" },
    { name: "a1" },
    { name: "b", description: "説明" },
  ]);
  assert.equal("description" in summaries[0], false);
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
      assert.deepEqual(conversations.vc?.autoJoin, true);
      assert.deepEqual(conversations.vc?.stt, {
        language: "en",
        boilerplates: ["次回もお楽しみに"],
      });
      assert.deepEqual(conversations.vc?.voicevox, {
        speaker: 8,
        speedScale: 1.2,
      });
      assert.deepEqual(conversations.vc?.chat, { response: false });
      const own = conversations.channels.get("123456789012345678");
      assert.equal(own?.autoJoin, false);
      assert.deepEqual(own?.stt, { segmentOverrunSec: 0.5 });
      assert.equal(own?.voicevox, undefined);
      assert.equal(own?.chat, undefined);
      const plain = conversations.channels.get("123456789012345679");
      for (const key of ["autoJoin", "stt", "voicevox", "chat"] as const) {
        assert.equal(key in (plain ?? {}), false);
      }
    },
  );
});

test("loadSettings は general.md の音声のキーを未知のキーとしてエラーにする", async () => {
  for (const key of ["autoJoin: true", "stt:\n  language: en"]) {
    await withConfigDir(
      { "conversations/general.md": `---\nmodel: m\neffort: e\n${key}\n---\n` },
      async (dir) => {
        await assert.rejects(
          () => loadSettings(dir, "discord"),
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
        await assert.rejects(
          () => loadSettings(dir, "discord"),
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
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
      await assert.rejects(
        () => loadSettings(dir, "discord"),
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
      assert.deepEqual(conversations.vc?.stt, { language: "en" });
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
      assert.deepEqual(conversations.vc?.voicevox, { speedScale: 1.5 });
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
      assert.deepEqual(conversations.vc?.voicevox, {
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
      assert.deepEqual(conversations.vc?.chat, { response: false });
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
      assert.deepEqual(conversations.vc?.chat, {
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
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /voices.*読まない/);
      assert.equal(conversations.vc, null);
    },
  );
  await withConfigDir({ "conversations/general.md": GENERAL }, async (dir) => {
    const { warnings } = await loadSettings(dir, "discord");
    assert.equal(warnings.length, 0);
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
        await assert.rejects(
          () => loadSettings(dir, "discord"),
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
        await assert.rejects(
          () => loadSettings(dir, "discord"),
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
        await assert.rejects(
          () => loadSettings(dir, "discord"),
          new RegExp(`vc\\.md.*${pattern.source}`),
        );
      },
    );
  });
}
