export function deliveryClaimViolations(content) {
  const sources = [
    ...(content?.scripts || []).map((item, index) => ({
      location: `口播${index + 1}`,
      text: [item.title, item.hook, item.script, item.cta].filter(Boolean).join("\n"),
    })),
    ...(content?.sevenDayPlan || []).map((item, index) => ({
      location: `第${index + 1}天计划`,
      text: [item.topic, item.hook, ...(item.outline || []), item.cta].filter(Boolean).join("\n"),
    })),
  ];
  const checks = [
    { pattern: /我的学员|我的客户|我朋友|身边的朋友|有些和我聊过的人/, reason: "未经确认的人物或案例" },
    { pattern: /一个月之前|这一个月下来|我决定做(?:一个|了)实验|我亲自测试|我自己测试/, reason: "未经确认的个人实验经历" },
    { pattern: /我(?:试过|平时|遇到|见过|发现过?|帮过|接触过|用过|做过|发过)/, reason: "未经确认的第一人称经验" },
    { pattern: /开始有.{0,12}(?:客户|咨询|私信|成交)|收到.{0,12}(?:咨询|私信|成交)|涨粉|成交了|收入(?:达到|增加|翻)/, reason: "未经确认的结果" },
    { pattern: /我(?:观察|拆解|研究|看了)\s*\d+\s*(?:个|条|位|家)/, reason: "未经确认的样本数量" },
    { pattern: /限量|名额有限|仅剩|最后\d+个|每天只(?:看|接|收)\d+个|先到先得/, reason: "未经确认的稀缺性" },
    { pattern: /专治|保证.{0,8}(?:结果|流量|咨询|成交)|一定(?:会|能)|吸引来的都是真正|相当于.{0,12}(?:咨询|服务)的零头/, reason: "不当效果保证或价格锚点" },
    { pattern: /\d+\s*分钟|(?:不到|只要|仅需|前后不到)\s*\d+\s*(?:小时|天)|\d+\s*(?:小时|天)(?:就能|即可)/, reason: "未经确认的效率或耗时" },
    { pattern: /后续会(?:涨价|调价|调整)|马上(?:涨价|调价)|即将(?:涨价|调价)/, reason: "未经确认的价格稀缺暗示" },
  ];
  const violations = [];
  for (const source of sources) {
    for (const check of checks) {
      const match = source.text.match(check.pattern);
      if (match) violations.push(`${source.location}：${check.reason}“${match[0]}”`);
    }
  }
  return [...new Set(violations)];
}
