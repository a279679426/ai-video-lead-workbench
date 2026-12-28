export function spokenCharacters(value) {
  return [...String(value || "").replace(/[\s\p{P}\p{S}]/gu, "")].length;
}

export function findStudioScriptIssues(value) {
  const script = String(value || "").trim();
  const issues = [];
  if (/^(?:你是不是|你是否|你有没有|你以为)/u.test(script)) {
    issues.push("开头使用了‘你是不是/你有没有/你以为’式套话，改为直接陈述冲突或具体场景");
  }
  const reversalCount = (script.match(/不是[^\n。！？]{0,32}(?:而是|是)/gu) || []).length;
  if (reversalCount > 1) {
    issues.push("‘不是X而是Y’翻转过多，整条最多保留一次");
  }
  const stalePhrases = ["值得注意的是", "基于以上", "综上所述", "归根结底", "本质上"];
  const found = stalePhrases.filter((phrase) => script.includes(phrase));
  if (found.length) {
    issues.push(`删除书面或AI高频表达：${found.join("、")}`);
  }
  return issues;
}
