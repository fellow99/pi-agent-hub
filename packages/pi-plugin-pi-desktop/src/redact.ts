/** 日志脱敏：daemon 透传行/插件自身日志不得携带 hubToken 明文（FR-507-012） */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length < 4) continue;
    result = result.split(secret).join("***");
  }
  result = result.replace(/(\b(?:Authorization|authorization)\s*[:=]\s*)(Bearer|Basic)\s+\S+/g, "$1$2 ***");
  return result;
}
