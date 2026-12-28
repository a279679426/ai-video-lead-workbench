import test from "node:test";
import assert from "node:assert/strict";

import { deliveryClaimViolations } from "../lib/delivery.mjs";

test("delivery safety rejects fabricated first-person results", () => {
  const violations = deliveryClaimViolations({
    scripts: [
      {
        title: "测试",
        script: "一个月之前我决定做一个实验，这一个月下来开始有客户来私信我了。",
      },
    ],
    sevenDayPlan: [],
  });

  assert.ok(violations.some((item) => item.includes("个人实验经历")));
  assert.ok(violations.some((item) => item.includes("未经确认的结果")));
});

test("delivery safety allows teaching, simulation and product facts", () => {
  const violations = deliveryClaimViolations({
    scripts: [
      {
        title: "为什么专业内容吸引不到客户",
        script:
          "假设你是一名健康管理师，今天现场演示如何把一个专业知识改成客户听得懂的问题。我的服务包含每周三条口播初稿和一次复盘。",
      },
    ],
    sevenDayPlan: [
      {
        topic: "模拟演示",
        hook: "今天用一个假设场景给你看",
        outline: ["明确说明这是模拟", "演示改写过程"],
        cta: "带着你的真实产品来做一次诊断",
      },
    ],
  });

  assert.deepEqual(violations, []);
});

test("delivery safety rejects guaranteed results and false scarcity", () => {
  const violations = deliveryClaimViolations({
    scripts: [
      {
        title: "专治内容获客问题",
        script: "吸引来的都是真正客户。名额有限，相当于一次咨询的零头。",
      },
    ],
  });

  assert.ok(violations.some((item) => item.includes("稀缺性")));
  assert.ok(violations.some((item) => item.includes("效果保证或价格锚点")));
});

test("delivery safety rejects unverified first-person experience", () => {
  const violations = deliveryClaimViolations({
    scripts: [
      {
        title: "方法",
        script: "我试过让AI生成十条稿子，我平时也遇到很多这样的人。",
      },
    ],
  });

  assert.ok(violations.some((item) => item.includes("第一人称经验")));
});

test("delivery safety rejects unverified speed and price urgency", () => {
  const violations = deliveryClaimViolations({
    scripts: [
      {
        title: "演示",
        script: "现场演示5分钟产出，当前299元，后续会调整。",
      },
    ],
  });

  assert.ok(violations.some((item) => item.includes("效率或耗时")));
  assert.ok(violations.some((item) => item.includes("价格稀缺暗示")));
});
