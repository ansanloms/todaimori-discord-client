// Bun の install は peer の版の不一致で失敗しないので、型だけの依存である server の peerDependencies をここで検査する。
import { expect, test } from "bun:test";
import { join } from "node:path";

const nodeModules = join(import.meta.dir, "..", "node_modules");

function readPackage(name: string): Promise<{
  version: string;
  peerDependencies?: Record<string, string>;
}> {
  return Bun.file(join(nodeModules, name, "package.json")).json();
}

test("入っている package の版が todaimori-server の peerDependencies を満たす", async () => {
  const { peerDependencies = {} } = await readPackage(
    "@ansanloms/todaimori-server",
  );
  // server が peer を外したときに、下の検査が黙って空振りしないようにする。
  expect(Object.keys(peerDependencies)).toContain("hono");

  for (const [name, range] of Object.entries(peerDependencies)) {
    // Bun.semver.satisfies は解釈できない範囲 (workspace:* や URL) に true を返すので、両端の版を満たす範囲は落とす。
    expect(
      Bun.semver.satisfies("0.0.0", range) &&
        Bun.semver.satisfies("999999.0.0", range),
      `${name} の peerDependencies の範囲 ${range} は版を検査できない。`,
    ).toBe(false);
    const { version } = await readPackage(name);
    expect(
      Bun.semver.satisfies(version, range),
      `${name} ${version} は todaimori-server の peerDependencies ${range} を満たさない。`,
    ).toBe(true);
  }
});
