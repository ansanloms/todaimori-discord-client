import type { PermissionMode } from "./types.ts";

type ModelOptions = {
  model?: string;
  effort?: string;
  permissionMode?: PermissionMode;
};

// 定義されている model・effort・permissionMode だけを写す。
export function copyModelOptions(
  target: ModelOptions,
  source: ModelOptions,
): void {
  if (source.model !== undefined) {
    target.model = source.model;
  }
  if (source.effort !== undefined) {
    target.effort = source.effort;
  }
  if (source.permissionMode !== undefined) {
    target.permissionMode = source.permissionMode;
  }
}

// 自身にも general にも model・effort が無ければ errors に積む。
export function checkModelEffortResolved(
  errors: string[],
  filePath: string,
  own: ModelOptions,
  general: ModelOptions | null,
  generalPath: string,
): void {
  if (own.model === undefined && general?.model === undefined) {
    errors.push(
      `${filePath}: model が決まらない。自身か ${generalPath} に書く。`,
    );
  }
  if (own.effort === undefined && general?.effort === undefined) {
    errors.push(
      `${filePath}: effort が決まらない。自身か ${generalPath} に書く。`,
    );
  }
}
