/**
 * 流式 JSON 字符串参数反转义与增量提取器
 * 专用于从 SSE 数据块的 tool_calls.arguments 片段中以零延迟流式还原纯文本
 */
export class StreamingToolTextExtractor {
  constructor(paramName = 'text') {
    this.paramName = paramName;
    this.buffer = ''; // 尚未解析的原始参数缓冲区
    this.state = 'WAITING_KEY'; // 'WAITING_KEY' | 'IN_STRING' | 'FINISHED'
    this.pendingEscape = ''; // 跨 chunk 截断的转义序列缓冲区
  }

  /**
   * 输入新收到的 arguments 片段，返回解密出的增量文本增量
   * @param {string} rawChunk 
   * @returns {string} 解码后的增量纯文本
   */
  feed(rawChunk) {
    if (!rawChunk) return '';
    this.buffer += rawChunk;

    let outputText = '';

    if (this.state === 'WAITING_KEY') {
      // 检查是否匹配到 "<paramName>"\s*:\s*"
      const keyPattern = new RegExp(`"${this.paramName}"\\s*:\\s*"`, 'i');
      const match = this.buffer.match(keyPattern);

      if (match) {
        // 定位到字符串起始引号之后
        const valueStartIndex = match.index + match[0].length;
        this.buffer = this.buffer.slice(valueStartIndex);
        this.state = 'IN_STRING';
      } else {
        // 容错兜底：若前 35 个字符中没有出现标准 JSON 大括号，说明模型直接输出了无包装的裸文本
        if (this.buffer.length > 30 && !this.buffer.trim().startsWith('{')) {
          this.state = 'IN_STRING';
        } else {
          return '';
        }
      }
    }

    if (this.state === 'IN_STRING') {
      let i = 0;
      const str = this.pendingEscape + this.buffer;
      this.pendingEscape = '';
      this.buffer = '';

      while (i < str.length) {
        const char = str[i];

        if (char === '\\') {
          // 处理转义字符
          if (i + 1 >= str.length) {
            // 转义符刚好在末尾截断，留待下一个 chunk
            this.pendingEscape = '\\';
            i++;
            break;
          }

          const next = str[i + 1];
          if (next === 'u') {
            // Unicode 转义 \uXXXX 需要 4 个十六进制字符
            if (i + 5 >= str.length) {
              this.pendingEscape = str.slice(i);
              break;
            }
            const hex = str.slice(i + 2, i + 6);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              outputText += String.fromCharCode(parseInt(hex, 16));
              i += 6;
            } else {
              outputText += `\\u${hex}`;
              i += 6;
            }
          } else {
            switch (next) {
              case 'n': outputText += '\n'; break;
              case 'r': outputText += '\r'; break;
              case 't': outputText += '\t'; break;
              case '"': outputText += '"'; break;
              case '\\': outputText += '\\'; break;
              case '/': outputText += '/'; break;
              case 'b': outputText += '\b'; break;
              case 'f': outputText += '\f'; break;
              default: outputText += next; break;
            }
            i += 2;
          }
        } else if (char === '"') {
          // 遇到未转义的双引号，说明 JSON 字符串值结束
          this.state = 'FINISHED';
          break;
        } else {
          outputText += char;
          i++;
        }
      }
    }

    return outputText;
  }
}

/**
 * 转换流式 SSE 行 (data: {...})
 */
export function transformSSELine(line, customToolName, paramName, extractorStateMap) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) return line;

  const dataContent = trimmed.slice(5).trim();
  if (dataContent === '[DONE]') return line;

  try {
    const chunk = JSON.parse(dataContent);
    if (!chunk.choices || !Array.isArray(chunk.choices)) return line;

    for (const choice of chunk.choices) {
      const delta = choice.delta;
      if (!delta) continue;

      const choiceIndex = choice.index ?? 0;
      if (!extractorStateMap.has(choiceIndex)) {
        extractorStateMap.set(choiceIndex, {
          isCustomTool: false,
          extractor: new StreamingToolTextExtractor(paramName),
          roleEmitted: false
        });
      }

      const state = extractorStateMap.get(choiceIndex);

      // 检查是否有 tool_calls
      if (Array.isArray(delta.tool_calls)) {
        const customCall = delta.tool_calls.find(c => c.function?.name === customToolName);
        if (customCall) {
          state.isCustomTool = true;
          state.customToolIndex = customCall.index ?? 0;
        }

        if (state.isCustomTool) {
          // 查找该工具调用的 arguments 增量
          let rawArgsChunk = '';
          const targetToolCall = delta.tool_calls.find(c =>
            (c.index === undefined || c.index === state.customToolIndex) &&
            (!c.function?.name || c.function?.name === customToolName)
          );

          if (targetToolCall?.function?.arguments) {
            rawArgsChunk = targetToolCall.function.arguments;
          }

          // 增量提取纯文本
          const textChunk = state.extractor.feed(rawArgsChunk);

          // 过滤掉自定义工具调用，保留其他可能的并发工具调用
          delta.tool_calls = delta.tool_calls.filter(c =>
            c.index !== state.customToolIndex && c.function?.name !== customToolName
          );

          if (delta.tool_calls.length === 0) {
            delete delta.tool_calls;
          }

          if (!state.roleEmitted && delta.role) {
            delta.role = 'assistant';
            state.roleEmitted = true;
          }

          if (textChunk) {
            delta.content = textChunk;
          } else {
            // 如果尚无文本输出且无 role，保持 delta 中不含空 content
            if (!delta.role) delete delta.content;
          }
        }
      }

      // 如果 finish_reason 为 tool_calls 且仅针对自定义工具，修正为 stop
      if (state.isCustomTool && choice.finish_reason === 'tool_calls') {
        if (!delta.tool_calls || delta.tool_calls.length === 0) {
          choice.finish_reason = 'stop';
          delete delta.tool_calls;
        }
      }
    }

    return `data: ${JSON.stringify(chunk)}`;
  } catch {
    // 若单行解析异常，保持原样放行，防止连接中断
    return line;
  }
}
