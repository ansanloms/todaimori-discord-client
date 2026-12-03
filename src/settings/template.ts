// テンプレート変数の置換。`{{discord.channel.id}}` のような `{{キー}}` を vars の値に置き換える。
// vars に無いキーは `{{...}}` のまま残す。継承キー (`{{constructor}}` 等) は置換しない。
export function replaceTemplateVariables(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(/\{\{([\w.]+)\}\}/g, (match, key: string) =>
    Object.hasOwn(vars, key) ? vars[key] : match,
  );
}
