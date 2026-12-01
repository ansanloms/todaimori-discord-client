import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { Events } from "discord.js";
import type { Client } from "discord.js";
import { loginAndWaitReady, onceReady } from "./bot.ts";

class FakeClient extends EventEmitter {
  loginImpl: (token: string) => Promise<string> = async () => "ok";
  login(token: string) {
    return this.loginImpl(token);
  }
}

async function flush() {
  for (let i = 0; i < 5; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

test("loginAndWaitReady: login の解決後、ClientReady が出るまで解決しない", async () => {
  const client = new FakeClient();
  let done = false;
  const promise = loginAndWaitReady(client, "token").then(() => {
    done = true;
  });
  await flush();
  assert.equal(done, false);

  client.emit(Events.ClientReady);
  await promise;
  assert.equal(done, true);
});

test("loginAndWaitReady: login より前に出た ClientReady も取りこぼさない", async () => {
  const client = new FakeClient();
  client.loginImpl = async () => {
    client.emit(Events.ClientReady);
    return "ok";
  };
  await loginAndWaitReady(client, "token");
});

test("loginAndWaitReady: login が reject したら同じ例外で reject し、listener を残さない", async () => {
  const client = new FakeClient();
  const failure = new Error("boom");
  client.loginImpl = async () => {
    throw failure;
  };
  await assert.rejects(loginAndWaitReady(client, "token"), (error) => {
    assert.equal(error, failure);
    return true;
  });
  assert.equal(client.listenerCount(Events.ClientReady), 0);
});

test("loginAndWaitReady: login の最中に error が出ても reject せず、ClientReady で解決する", async () => {
  const client = new FakeClient();
  client.on(Events.Error, () => {});
  let finishLogin!: () => void;
  client.loginImpl = () =>
    new Promise<string>((resolve) => {
      finishLogin = () => resolve("ok");
    });
  let done = false;
  const promise = loginAndWaitReady(client, "token").then(() => {
    done = true;
  });
  client.emit(Events.Error, new Error("boom"));
  await flush();
  finishLogin();
  await flush();
  assert.equal(done, false);
  client.emit(Events.ClientReady);
  await promise;
  assert.equal(done, true);
});

test("loginAndWaitReady: login の解決後、ClientReady の前に error が出ても reject しない", async () => {
  const client = new FakeClient();
  client.on(Events.Error, () => {});
  let done = false;
  const promise = loginAndWaitReady(client, "token").then(() => {
    done = true;
  });
  await flush();
  client.emit(Events.Error, new Error("boom"));
  await flush();
  assert.equal(done, false);
  client.emit(Events.ClientReady);
  await promise;
  assert.equal(done, true);
});

test("onceReady: ClientReady で listener を 1 回だけ呼ぶ", () => {
  const client = new FakeClient();
  const received: unknown[] = [];
  onceReady(client as unknown as Client, (readyClient) => {
    received.push(readyClient);
  });
  const ready = { user: { tag: "bot#0" } };
  client.emit(Events.ClientReady, ready);
  client.emit(Events.ClientReady, ready);
  assert.deepEqual(received, [ready]);
});
