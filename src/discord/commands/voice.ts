import type { Commands } from "../slash.ts";
import type { Env } from "./env.ts";

export const voice = {
  "voice join": {
    description: "実行者のいる VC に入る。",
    handler: async (c) => {
      const result = await c.env.joinVoice(c.userId);
      switch (result) {
        case "joined":
          return c.text("VC に入った。");
        case "not_in_voice":
          return c.text("実行者が VC にいない。");
        case "failed":
          return c.text("VC に入れなかった。");
      }
    },
  },
  "voice leave": {
    description: "VC から出る。",
    handler: async (c) => {
      const result = await c.env.leaveVoice();
      switch (result) {
        case "left":
          return c.text("VC から出た。");
        case "not_joined":
          return c.text("VC に入っていない。");
      }
    },
  },
} satisfies Commands<Env>;
