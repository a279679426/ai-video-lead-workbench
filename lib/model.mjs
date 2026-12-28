export class ModelError extends Error {
  constructor(message, status = 503) {
    super(message);
    this.status = status;
  }
}

function parseModelJson(content) {
  if (!content) return null;
  const cleaned = String(content)
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function createModelClient(env, meter) {
  const config = {
    apiKey: env.MODEL_API_KEY,
    baseUrl: (env.MODEL_BASE_URL || "https://api.deepseek.com").replace(/\/$/, ""),
    model: env.MODEL_NAME || "deepseek-v4-pro",
  };

  async function generateJson({ system, input, maxTokens = 6000, thinking = true, signal }) {
    if (!config.apiKey) {
      throw new ModelError("没有检测到模型 API Key。请配置 .env.local 后再试。");
    }

    const ticket = meter?.start(config.model);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 240_000);
    try {
      const response = await fetch(`${config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          stream: false,
          max_tokens: maxTokens,
          response_format: { type: "json_object" },
          thinking: { type: thinking ? "enabled" : "disabled" },
          ...(thinking ? { reasoning_effort: "high" } : {}),
          messages: [
            {
              role: "system",
              content: `${system}\n只输出合法JSON，不输出Markdown、代码围栏或思维过程。`,
            },
            { role: "user", content: JSON.stringify(input) },
          ],
        }),
        signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
      });

      if (!response.ok) {
        const reason =
          response.status === 401 || response.status === 403
            ? "模型密钥无效或没有权限"
            : response.status === 402 || response.status === 429
              ? "模型额度不足或请求频率过高"
              : response.status === 404
                ? "模型名称或接口地址不可用"
                : `模型接口返回 ${response.status}`;
        throw new ModelError(reason, response.status);
      }

      const body = await response.json();
      meter?.finish(ticket, body.usage);
      const parsed = parseModelJson(body?.choices?.[0]?.message?.content);
      if (!parsed) throw new ModelError("模型返回的内容不是有效JSON，请重试。");
      return parsed;
    } catch (error) {
      meter?.fail(ticket);
      if (error?.name === "AbortError") {
        throw new ModelError("模型响应超时，请稍后重试。");
      }
      if (error instanceof ModelError) throw error;
      throw new ModelError("模型网络调用失败，请检查接口配置。");
    } finally {
      clearTimeout(timeout);
    }
  }

  async function generateMultimodalJson({ system, content, maxTokens = 6000, thinking = true }) {
    if (!config.apiKey) {
      throw new ModelError("没有检测到模型 API Key。请配置 .env.local 后再试。");
    }

    const ticket = meter?.start(config.model);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 300_000);
    try {
      const response = await fetch(`${config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          stream: false,
          max_tokens: maxTokens,
          response_format: { type: "json_object" },
          thinking: { type: thinking ? "enabled" : "disabled" },
          ...(thinking ? { reasoning_effort: "high" } : {}),
          messages: [
            {
              role: "system",
              content: `${system}\n只输出合法JSON，不输出Markdown、代码围栏或思维过程。`,
            },
            { role: "user", content },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const reason =
          response.status === 401 || response.status === 403
            ? "模型密钥无效或没有权限"
            : response.status === 402 || response.status === 429
              ? "模型额度不足或请求频率过高"
              : response.status === 404
                ? "模型名称或接口地址不可用"
                : `模型接口返回 ${response.status}`;
        throw new ModelError(reason, response.status);
      }

      const body = await response.json();
      meter?.finish(ticket, body.usage);
      const parsed = parseModelJson(body?.choices?.[0]?.message?.content);
      if (!parsed) throw new ModelError("模型返回的内容不是有效JSON，请重试。");
      return parsed;
    } catch (error) {
      meter?.fail(ticket);
      if (error?.name === "AbortError") {
        throw new ModelError("模型响应超时，请稍后重试。");
      }
      if (error instanceof ModelError) throw error;
      throw new ModelError("模型网络调用失败，请检查接口配置。");
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    config: {
      baseUrl: config.baseUrl,
      model: config.model,
      configured: Boolean(config.apiKey),
    },
    generateJson,
    generateMultimodalJson,
  };
}
