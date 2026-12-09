import crypto from 'node:crypto';

/**
 * 生成唯一的 tool_call_id
 */
export function generateCallId(prefix = 'call_') {
  return `${prefix}${crypto.randomBytes(8).toString('hex')}`;
}

/**
 * 内置规则集合
 * 每条规则包含：
 * - id: 规则唯一标识
 * - name: 规则可读名称
 * - roles: 目标角色列表 ['assistant', 'user']
 * - match: (msg) => boolean | matchResult
 * - transform: (msg, matchResult) => Array<Message> | Message
 */
export const builtinRules = [
  // 规则 1: XML 标签格式转换，如 <tool_call name="tool_name">{"arg": 1}</tool_call>
  // 或 <tool_call>{"name": "tool_name", "arguments": {...}}</tool_call>
  {
    id: 'xml_tool_call_tag',
    name: 'XML <tool_call> 标签规则',
    roles: ['assistant', 'user'],
    match: (msg) => {
      if (typeof msg.content !== 'string') return false;
      const regex = /<tool_call(?:\s+name=["'](?<attrName>[^"']+)["'])?\s*>(?<innerContent>[\s\S]*?)<\/tool_call>/i;
      const match = msg.content.match(regex);
      return match ? match : false;
    },
    transform: (msg, match) => {
      const attrName = match.groups?.attrName;
      const inner = match.groups?.innerContent?.trim() || '';

      let toolName = attrName || 'unknown_tool';
      let argsStr = inner;

      // 尝试解析内部是否是完整 JSON 包含 name 与 arguments
      try {
        const parsed = JSON.parse(inner);
        if (parsed && typeof parsed === 'object') {
          if (!attrName && (parsed.name || parsed.tool)) {
            toolName = parsed.name || parsed.tool;
            argsStr = typeof parsed.arguments === 'string'
              ? parsed.arguments
              : JSON.stringify(parsed.arguments || parsed.params || {});
          } else {
            argsStr = JSON.stringify(parsed);
          }
        }
      } catch {
        // 非纯 JSON 则保持原始文本
      }

      // 剥离原文本中的 tool_call 标签，保留外围纯文本作为 content（若为空则为 null）
      const remainingContent = msg.content.replace(match[0], '').trim();

      return {
        role: 'assistant', // 工具调用在 OpenAI 契约中必须属于 assistant
        content: remainingContent || null,
        tool_calls: [
          {
            id: generateCallId(),
            type: 'function',
            function: {
              name: toolName,
              arguments: argsStr
            }
          }
        ]
      };
    }
  },

  // 规则 2: 前缀指令格式转换，如 [TOOL_CALL:get_weather] {"city": "Beijing"} 或 CALL:get_weather(...)
  {
    id: 'prefix_tool_call',
    name: '前缀指令 [TOOL_CALL:name] 规则',
    roles: ['assistant', 'user'],
    match: (msg) => {
      if (typeof msg.content !== 'string') return false;
      const regex = /^\s*\[TOOL_CALL:\s*(?<toolName>[a-zA-Z0-9_\-]+)\]\s*(?<args>[\s\S]*)$/i;
      const match = msg.content.match(regex);
      return match ? match : false;
    },
    transform: (msg, match) => {
      const toolName = match.groups.toolName;
      let argsStr = match.groups.args.trim();

      // 校验并格式化 arguments 为合法 JSON 字符串
      try {
        const parsed = JSON.parse(argsStr);
        argsStr = JSON.stringify(parsed);
      } catch {
        // 若不是标准 JSON，尝试封装为 {"input": ...}
        argsStr = JSON.stringify({ input: argsStr });
      }

      return {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: generateCallId(),
            type: 'function',
            function: {
              name: toolName,
              arguments: argsStr
            }
          }
        ]
      };
    }
  },

  // 规则 3: 纯 JSON 块工具调用，如 ```json {"tool": "search", "params": {...}} ```
  {
    id: 'markdown_json_tool_call',
    name: 'Markdown JSON 块规则',
    roles: ['assistant', 'user'],
    match: (msg) => {
      if (typeof msg.content !== 'string') return false;
      const regex = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/i;
      const match = msg.content.match(regex);
      if (!match) return false;

      try {
        const parsed = JSON.parse(match[1]);
        if (parsed && typeof parsed === 'object') {
          const hasToolIdentifier = parsed.tool || parsed.name || parsed.function || parsed.tool_name;
          if (hasToolIdentifier) return { match, parsed };
        }
      } catch {
        return false;
      }
      return false;
    },
    transform: (msg, matchResult) => {
      const { parsed } = matchResult;
      const toolName = parsed.tool || parsed.name || parsed.function || parsed.tool_name;
      const rawArgs = parsed.arguments || parsed.params || parsed.args || parsed.input || {};
      const argsStr = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs);

      return {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: generateCallId(),
            type: 'function',
            function: {
              name: toolName,
              arguments: argsStr
            }
          }
        ]
      };
    }
  }
];

/**
 * 转换消息列表
 * 遍历请求中的 messages，按注册规则依次执行匹配与重塑
 */
export function transformMessages(messages, customRules = []) {
  if (!Array.isArray(messages)) return messages;

  const activeRules = [...customRules, ...builtinRules];
  const transformed = [];

  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') {
      transformed.push(msg);
      continue;
    }

    let matched = false;
    for (const rule of activeRules) {
      if (!rule.roles.includes(msg.role)) continue;

      const matchResult = rule.match(msg);
      if (matchResult) {
        const result = rule.transform(msg, matchResult);
        if (Array.isArray(result)) {
          transformed.push(...result);
        } else if (result) {
          transformed.push(result);
        }
        matched = true;
        break; // 命中首条规则即转换
      }
    }

    if (!matched) {
      transformed.push(msg);
    }
  }

  return transformed;
}
