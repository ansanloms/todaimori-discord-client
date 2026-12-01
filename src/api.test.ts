import assert from "node:assert/strict";
import { test } from "node:test";
import type { InferResponseType } from "hono/client";
import { createApi } from "./api.ts";
import type { Api } from "./api.ts";

// T が any のときだけ true になる。
type IsAny<T> = 0 extends 1 & T ? true : false;

// この検査は実行時には何も確かめない。応答の型が any に落ちると、ここが型エラーになり npm run check が落ちる。
// 未使用の変数として lint に弾かれないよう export する。
type ApprovalsResponse = InferResponseType<Api["approvals"]["$get"], 200>;
export const approvalsResponseIsNotAny: IsAny<ApprovalsResponse> = false;

test("events の URL がサーバの /events を指す", () => {
  const api = createApi("http://127.0.0.1:3000");

  assert.equal(api.events.$url().pathname, "/events");
});
